import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { COOKIE_NAME } from "@shared/const";
import { ALL_S57_LAYER_CODES } from "@shared/nautical";
import { TRPCError } from "@trpc/server";
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import {
  apiKeys,
  auditLogs,
  chartDatasets,
  chartFeatures,
  gisServices,
  serviceMetrics,
  tileJobs,
  type ChartDataset,
  type User,
} from "../drizzle/schema";
import { getSessionCookieOptions } from "./_core/cookies";
import { systemRouter } from "./_core/systemRouter";
import { adminProcedure, publicProcedure, router } from "./_core/trpc";
import { checkDbReady, getDb } from "./db";
import { LOCAL_UPLOAD_DIR } from "./gis/expressRoutes";
import { evictMbtilesCache } from "./gis/parsers";
import { enumerateTilesForBbox } from "./gis/projections";
import { ensureSeedData } from "./gis/seedData";
import {
  cancelServiceJobs,
  cancelTileJob,
  clearMemoryTileCacheForService,
  getServiceZoomBreakdown,
  invalidateFeatureCache,
  isServiceJobActive,
  launchTileSeedingJob,
  purgeServiceTileCache,
} from "./gis/tileEngine";

const VALID_LAYER_SET = new Set<string>(ALL_S57_LAYER_CODES);

function sanitizeDataset<T extends ChartDataset>(ds: T) {
  const { localFilePath: _lp, storageKey: _sk, ...safe } = ds;
  return safe;
}

function safeUnlinkLocalUpload(filePath: string | null | undefined) {
  if (!filePath) return;
  try {
    const resolved = path.resolve(filePath);
    const root = path.resolve(LOCAL_UPLOAD_DIR) + path.sep;
    if (resolved.startsWith(root) && fs.existsSync(resolved)) {
      evictMbtilesCache(filePath);
      fs.unlinkSync(resolved);
    }
  } catch {
    // ignore cleanup error
  }
}

function formatActor(user: User | null | undefined): string {
  if (!user) return "system";
  const display = (user.name || user.email || "Admin").trim();
  return `${display} (${user.openId.slice(0, 12)})`;
}

async function requireDb() {
  await ensureSeedData();
  const db = await getDb();
  if (!db) {
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "数据库连接不可用" });
  }
  return db;
}

async function writeAudit(
  action: string,
  targetType: string,
  targetName: string,
  details: string,
  actor: string
) {
  const db = await getDb();
  if (!db) return;
  await db.insert(auditLogs).values({
    actor,
    action,
    targetType,
    targetName,
    details,
  });
}

export const appRouter = router({
  system: systemRouter,
  auth: router({
    me: publicProcedure.query(opts => opts.ctx.user),
    logout: publicProcedure.mutation(({ ctx }) => {
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      return { success: true } as const;
    }),
  }),

  // =========================================================================
  // 1. Dashboard Overview & Lightweight Status
  // =========================================================================
  dashboard: router({
    status: publicProcedure.query(async () => {
      const dbReady = await checkDbReady();
      if (!dbReady) {
        return {
          dbReady: false,
          runningServiceCount: 0,
          activeJobCount: 0,
        };
      }
      const db = await getDb();
      if (!db) {
        return { dbReady: false, runningServiceCount: 0, activeJobCount: 0 };
      }
      const [runningRes, activeJobRes] = await Promise.all([
        db
          .select({ c: sql<number>`COUNT(*)` })
          .from(gisServices)
          .where(eq(gisServices.status, "running")),
        db
          .select({ c: sql<number>`COUNT(*)` })
          .from(tileJobs)
          .where(inArray(tileJobs.status, ["queued", "running"])),
      ]);
      return {
        dbReady: true,
        runningServiceCount: Number(runningRes[0]?.c ?? 0),
        activeJobCount: Number(activeJobRes[0]?.c ?? 0),
      };
    }),

    overview: publicProcedure.query(async ({ ctx }) => {
      const db = await requireDb();
      const isAdmin = ctx.user?.role === "admin";
      const since24h = new Date(Date.now() - 24 * 3600_000);

      const [datasets, services, jobs, activeKeyCountRes, recentAudits, count24hRes, metrics] =
        await Promise.all([
          db.select().from(chartDatasets).orderBy(desc(chartDatasets.updatedAt)),
          db.select().from(gisServices).orderBy(desc(gisServices.updatedAt)),
          db.select().from(tileJobs).orderBy(desc(tileJobs.createdAt)).limit(8),
          db
            .select({ c: sql<number>`COUNT(*)` })
            .from(apiKeys)
            .where(eq(apiKeys.status, "active")),
          isAdmin
            ? db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(12)
            : Promise.resolve([]),
          db
            .select({ c: sql<number>`COUNT(*)` })
            .from(serviceMetrics)
            .where(gte(serviceMetrics.createdAt, since24h)),
          db
            .select()
            .from(serviceMetrics)
            .where(gte(serviceMetrics.createdAt, since24h))
            .orderBy(desc(serviceMetrics.createdAt))
            .limit(4000),
        ]);

      const protocolCounts: Record<
        string,
        { requests: number; hits: number; avgLatency: number; totalLatency: number }
      > = {
        WMS: { requests: 0, hits: 0, avgLatency: 0, totalLatency: 0 },
        WMTS: { requests: 0, hits: 0, avgLatency: 0, totalLatency: 0 },
        XYZ: { requests: 0, hits: 0, avgLatency: 0, totalLatency: 0 },
        TMS: { requests: 0, hits: 0, avgLatency: 0, totalLatency: 0 },
        WFS: { requests: 0, hits: 0, avgLatency: 0, totalLatency: 0 },
        TileJSON: { requests: 0, hits: 0, avgLatency: 0, totalLatency: 0 },
      };

      const hourlyMap = new Map<
        string,
        { hour: string; WMS: number; WMTS: number; XYZ: number; TMS: number; WFS: number }
      >();
      const now = new Date();
      for (let i = 11; i >= 0; i--) {
        const d = new Date(now.getTime() - i * 2 * 3600_000);
        const label = `${String(d.getHours()).padStart(2, "0")}:00`;
        hourlyMap.set(label, { hour: label, WMS: 0, WMTS: 0, XYZ: 0, TMS: 0, WFS: 0 });
      }
      const hourBuckets = Array.from(hourlyMap.values());

      let totalTileReq = 0;
      let totalTileHits = 0;
      const latencies: number[] = [];

      for (const m of metrics) {
        const p = protocolCounts[m.protocol];
        if (p) {
          p.requests += 1;
          if (m.cacheHit) p.hits += 1;
          p.totalLatency += m.latencyMs;
        }
        if (m.protocol === "WMTS" || m.protocol === "XYZ" || m.protocol === "TMS") {
          totalTileReq += 1;
          if (m.cacheHit) totalTileHits += 1;
        }
        latencies.push(m.latencyMs);

        const ageHours = (Date.now() - new Date(m.createdAt).getTime()) / 3600_000;
        const bucketIdx = Math.max(0, Math.min(11, 11 - Math.floor(ageHours / 2)));
        const b = hourBuckets[bucketIdx];
        if (
          b &&
          (m.protocol === "WMS" ||
            m.protocol === "WMTS" ||
            m.protocol === "XYZ" ||
            m.protocol === "TMS" ||
            m.protocol === "WFS")
        ) {
          b[m.protocol] += 1;
        }
      }

      latencies.sort((a, b) => a - b);
      // Never fabricate fake latency numbers when no traffic has been recorded
      const p50Latency: number | null = latencies.length
        ? latencies[Math.floor(latencies.length * 0.5)]
        : null;
      const p95Latency: number | null = latencies.length
        ? latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))]
        : null;
      const cacheHitRate =
        totalTileReq > 0 ? Math.round((totalTileHits / totalTileReq) * 1000) / 10 : 0;

      const protocolStats = Object.entries(protocolCounts).map(([protocol, s]) => ({
        protocol,
        requests: s.requests,
        cacheHitRate: s.requests > 0 ? Math.round((s.hits / s.requests) * 100) : 0,
        avgLatencyMs: s.requests > 0 ? Math.round(s.totalLatency / s.requests) : 0,
      }));

      const totalDatasetBytes = datasets.reduce((sum, d) => sum + Number(d.fileSizeBytes || 0), 0);
      const totalCacheBytes = services.reduce((sum, s) => sum + Number(s.cacheSizeBytes || 0), 0);
      const totalCachedTiles = services.reduce((sum, s) => sum + Number(s.cachedTileCount || 0), 0);
      const totalRequestsAll = services.reduce((sum, s) => sum + Number(s.totalRequests || 0), 0);
      const requests24h = Number(count24hRes[0]?.c ?? metrics.length);

      const serviceNameMap = new Map(services.map(s => [s.id, s.serviceCode]));

      return {
        isAdmin,
        kpis: {
          datasetCount: datasets.length,
          runningServiceCount: services.filter(s => s.status === "running").length,
          totalServiceCount: services.length,
          cachedTileCount: totalCachedTiles,
          requests24h,
          totalRequestsAll,
          cacheHitRate,
          p50LatencyMs: p50Latency,
          p95LatencyMs: p95Latency,
          totalDatasetBytes,
          totalCacheBytes,
          activeApiKeyCount: Number(activeKeyCountRes[0]?.c ?? 0),
        },
        protocolStats,
        hourlyTrend: hourBuckets,
        recentJobs: jobs.map(j => ({
          ...j,
          serviceCode: serviceNameMap.get(j.serviceId) ?? `#${j.serviceId}`,
        })),
        recentAudits,
      };
    }),
  }),

  // =========================================================================
  // 2. Chart Dataset Management
  // =========================================================================
  datasets: router({
    list: publicProcedure
      .input(
        z
          .object({
            search: z.string().max(120).optional(),
            format: z.string().max(32).optional(),
            scaleBand: z.string().max(32).optional(),
          })
          .optional()
      )
      .query(async ({ input }) => {
        const db = await requireDb();
        const conditions = [];
        if (input?.format && input.format !== "all") {
          if (input.format === "S-100-ALL") {
            conditions.push(
              inArray(chartDatasets.format, [
                "S-100",
                "S-101",
                "S-102",
                "S-104",
                "S-111",
                "S-122",
                "S-124",
              ])
            );
          } else {
            conditions.push(eq(chartDatasets.format, input.format as ChartDataset["format"]));
          }
        }
        if (input?.scaleBand && input.scaleBand !== "all") {
          conditions.push(eq(chartDatasets.scaleBand, input.scaleBand as ChartDataset["scaleBand"]));
        }

        const [rows, services] = await Promise.all([
          conditions.length > 0
            ? db
                .select()
                .from(chartDatasets)
                .where(and(...conditions))
                .orderBy(desc(chartDatasets.updatedAt))
            : db.select().from(chartDatasets).orderBy(desc(chartDatasets.updatedAt)),
          db
            .select({
              id: gisServices.id,
              datasetId: gisServices.datasetId,
              serviceCode: gisServices.serviceCode,
              status: gisServices.status,
            })
            .from(gisServices),
        ]);

        const svcByDataset = new Map<
          number,
          Array<{ id: number; serviceCode: string; status: string }>
        >();
        for (const s of services) {
          const arr = svcByDataset.get(s.datasetId) ?? [];
          arr.push({ id: s.id, serviceCode: s.serviceCode, status: s.status });
          svcByDataset.set(s.datasetId, arr);
        }

        let filtered = rows;
        if (input?.search?.trim()) {
          const q = input.search.trim().toLowerCase();
          filtered = filtered.filter(
            d =>
              d.code.toLowerCase().includes(q) ||
              d.name.toLowerCase().includes(q) ||
              (d.description ?? "").toLowerCase().includes(q)
          );
        }

        return filtered.map(d => ({
          ...sanitizeDataset(d),
          publishedServices: svcByDataset.get(d.id) ?? [],
        }));
      }),

    getById: publicProcedure
      .input(z.object({ id: z.number().int().positive() }))
      .query(async ({ input }) => {
        const db = await requireDb();
        const rows = await db
          .select()
          .from(chartDatasets)
          .where(eq(chartDatasets.id, input.id))
          .limit(1);
        if (rows.length === 0) {
          throw new TRPCError({ code: "NOT_FOUND", message: "数据集不存在" });
        }
        const [features, services] = await Promise.all([
          db
            .select({
              id: chartFeatures.id,
              layerCode: chartFeatures.layerCode,
              featureUid: chartFeatures.featureUid,
              name: chartFeatures.name,
              geometryType: chartFeatures.geometryType,
              properties: chartFeatures.properties,
            })
            .from(chartFeatures)
            .where(eq(chartFeatures.datasetId, input.id))
            .limit(80),
          db.select().from(gisServices).where(eq(gisServices.datasetId, input.id)),
        ]);

        return { dataset: sanitizeDataset(rows[0]), sampleFeatures: features, services };
      }),

    updateMetadata: adminProcedure
      .input(
        z
          .object({
            id: z.number().int().positive(),
            name: z.string().trim().min(1).max(255),
            description: z.string().max(2000).optional(),
            scaleBand: z.enum([
              "overview",
              "general",
              "coastal",
              "approach",
              "harbour",
              "berthing",
            ]),
            compilationScale: z.number().int().min(500).max(50000000),
            agency: z.string().trim().min(1).max(128),
            minZoom: z.number().int().min(0).max(18),
            maxZoom: z.number().int().min(0).max(18),
          })
          .refine(v => v.minZoom <= v.maxZoom, {
            message: "最小缩放级别不能大于最大缩放级别",
            path: ["maxZoom"],
          })
      )
      .mutation(async ({ input, ctx }) => {
        const db = await requireDb();
        const existing = await db
          .select({ id: chartDatasets.id })
          .from(chartDatasets)
          .where(eq(chartDatasets.id, input.id))
          .limit(1);
        if (existing.length === 0) {
          throw new TRPCError({ code: "NOT_FOUND", message: "数据集不存在" });
        }

        await db
          .update(chartDatasets)
          .set({
            name: input.name,
            description: input.description ?? "",
            scaleBand: input.scaleBand,
            compilationScale: input.compilationScale,
            agency: input.agency,
            minZoom: input.minZoom,
            maxZoom: input.maxZoom,
          })
          .where(eq(chartDatasets.id, input.id));

        await writeAudit(
          "DATASET_UPDATE",
          "dataset",
          input.name,
          `更新海图元数据：比例尺 1:${input.compilationScale.toLocaleString()}，缩放层级 Z${input.minZoom}–Z${input.maxZoom}`,
          formatActor(ctx.user)
        );
        return { success: true };
      }),

    bumpVersion: adminProcedure
      .input(
        z.object({
          id: z.number().int().positive(),
          note: z.string().max(300).optional(),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const db = await requireDb();
        const rows = await db
          .select()
          .from(chartDatasets)
          .where(eq(chartDatasets.id, input.id))
          .limit(1);
        if (rows.length === 0) {
          throw new TRPCError({ code: "NOT_FOUND", message: "数据集不存在" });
        }

        // Atomic SQL increment prevents lost updates under concurrent bumps
        await db
          .update(chartDatasets)
          .set({
            updateNumber: sql`${chartDatasets.updateNumber} + 1`,
            version: sql`CONCAT(${chartDatasets.edition}, '.', ${chartDatasets.updateNumber} + 1, '.0')`,
          })
          .where(eq(chartDatasets.id, input.id));

        const [updated] = await db
          .select()
          .from(chartDatasets)
          .where(eq(chartDatasets.id, input.id))
          .limit(1);

        // Invalidate caches on all linked services so tiles reflect the new dataset revision
        const linkedServices = await db
          .select({ id: gisServices.id })
          .from(gisServices)
          .where(eq(gisServices.datasetId, input.id));
        for (const s of linkedServices) {
          cancelServiceJobs(s.id);
          await purgeServiceTileCache(s.id);
        }
        invalidateFeatureCache(input.id);

        await writeAudit(
          "DATASET_VERSION_BUMP",
          "dataset",
          `${updated.code} · ${updated.name}`,
          `发布航海通告增量版本 v${updated.version}${input.note ? `（${input.note}）` : ""}，并刷新 ${linkedServices.length} 个关联服务缓存`,
          formatActor(ctx.user)
        );
        return { version: updated.version, updateNumber: updated.updateNumber };
      }),

    delete: adminProcedure
      .input(z.object({ id: z.number().int().positive() }))
      .mutation(async ({ input, ctx }) => {
        const db = await requireDb();
        const rows = await db
          .select()
          .from(chartDatasets)
          .where(eq(chartDatasets.id, input.id))
          .limit(1);
        if (rows.length === 0) {
          throw new TRPCError({ code: "NOT_FOUND", message: "数据集不存在" });
        }
        const ds = rows[0];

        const linkedServices = await db
          .select()
          .from(gisServices)
          .where(eq(gisServices.datasetId, input.id));
        for (const s of linkedServices) {
          cancelServiceJobs(s.id);
          await purgeServiceTileCache(s.id);
          await db.delete(tileJobs).where(eq(tileJobs.serviceId, s.id));
          await db.delete(gisServices).where(eq(gisServices.id, s.id));
        }

        await db.delete(chartFeatures).where(eq(chartFeatures.datasetId, input.id));
        await db.delete(chartDatasets).where(eq(chartDatasets.id, input.id));
        invalidateFeatureCache(input.id);
        safeUnlinkLocalUpload(ds.localFilePath);

        await writeAudit(
          "DATASET_DELETE",
          "dataset",
          `${ds.code} · ${ds.name}`,
          `删除海图数据集及 ${linkedServices.length} 个关联发布服务`,
          formatActor(ctx.user)
        );
        return { success: true };
      }),
  }),

  // =========================================================================
  // 3. OGC WebGIS Service Publishing & S-52 Styling
  // =========================================================================
  services: router({
    list: publicProcedure.query(async () => {
      const db = await requireDb();
      const [services, datasets] = await Promise.all([
        db.select().from(gisServices).orderBy(desc(gisServices.updatedAt)),
        db.select().from(chartDatasets),
      ]);
      const dsMap = new Map(datasets.map(d => [d.id, sanitizeDataset(d)]));
      return services.map(s => ({
        ...s,
        dataset: dsMap.get(s.datasetId) ?? null,
      }));
    }),

    publish: adminProcedure
      .input(
        z
          .object({
            datasetId: z.number().int().positive(),
            serviceCode: z
              .string()
              .min(2)
              .max(64)
              .regex(/^[a-z0-9][a-z0-9-_]*$/, "服务标识仅允许小写字母、数字、连字符和下划线"),
            title: z.string().trim().min(2).max(255),
            abstract: z.string().max(2000).optional(),
            accessMode: z.enum(["public", "private"]).default("public"),
            enableWms: z.boolean().default(true),
            enableWmts: z.boolean().default(true),
            enableXyz: z.boolean().default(true),
            enableTms: z.boolean().default(true),
            enableWfs: z.boolean().default(true),
            enableTileJson: z.boolean().default(true),
            minZoom: z.number().int().min(0).max(18).default(5),
            maxZoom: z.number().int().min(0).max(18).default(16),
            s52Palette: z.enum(["day", "dusk", "night"]).default("day"),
            safetyContour: z.number().min(2).max(40).default(10),
          })
          .refine(v => v.minZoom <= v.maxZoom, {
            message: "最小缩放级别不能大于最大缩放级别",
            path: ["maxZoom"],
          })
      )
      .mutation(async ({ input, ctx }) => {
        const db = await requireDb();
        const existing = await db
          .select({ id: gisServices.id })
          .from(gisServices)
          .where(eq(gisServices.serviceCode, input.serviceCode))
          .limit(1);
        if (existing.length > 0) {
          throw new TRPCError({
            code: "CONFLICT",
            message: `服务标识 '${input.serviceCode}' 已存在，请更换`,
          });
        }

        const dsRows = await db
          .select()
          .from(chartDatasets)
          .where(eq(chartDatasets.id, input.datasetId))
          .limit(1);
        if (dsRows.length === 0) {
          throw new TRPCError({ code: "NOT_FOUND", message: "关联数据集不存在" });
        }

        const shallowContour = Math.max(1, Math.min(input.safetyContour - 1, Math.round(input.safetyContour / 2)));
        const deepContour = Math.max(input.safetyContour + 1, Math.min(60, input.safetyContour * 2));

        const [res] = await db.insert(gisServices).values({
          datasetId: input.datasetId,
          serviceCode: input.serviceCode,
          title: input.title,
          abstract: input.abstract ?? dsRows[0].description ?? "",
          status: "running",
          accessMode: input.accessMode,
          enableWms: input.enableWms,
          enableWmts: input.enableWmts,
          enableXyz: input.enableXyz,
          enableTms: input.enableTms,
          enableWfs: input.enableWfs,
          enableTileJson: input.enableTileJson,
          supportedCrs: ["EPSG:3857", "EPSG:4326"],
          minZoom: input.minZoom,
          maxZoom: input.maxZoom,
          tileSize: 256,
          tileFormat: "png",
          s52Palette: input.s52Palette,
          safetyContour: input.safetyContour,
          shallowContour,
          deepContour,
          showSoundings: true,
          showLabels: true,
          showGrid: false,
          enabledLayers: ALL_S57_LAYER_CODES,
        });

        await writeAudit(
          "SERVICE_PUBLISH",
          "service",
          input.serviceCode,
          `发布新海图服务「${input.title}」(${input.accessMode})，关联图幅 ${dsRows[0].code}`,
          formatActor(ctx.user)
        );

        return { id: Number(res.insertId), serviceCode: input.serviceCode };
      }),

    updateConfig: adminProcedure
      .input(
        z
          .object({
            id: z.number().int().positive(),
            title: z.string().trim().min(2).max(255).optional(),
            abstract: z.string().max(2000).optional(),
            status: z.enum(["running", "stopped", "maintenance"]).optional(),
            accessMode: z.enum(["public", "private"]).optional(),
            enableWms: z.boolean().optional(),
            enableWmts: z.boolean().optional(),
            enableXyz: z.boolean().optional(),
            enableTms: z.boolean().optional(),
            enableWfs: z.boolean().optional(),
            enableTileJson: z.boolean().optional(),
            minZoom: z.number().int().min(0).max(18).optional(),
            maxZoom: z.number().int().min(0).max(18).optional(),
          })
          .refine(
            v =>
              v.minZoom === undefined ||
              v.maxZoom === undefined ||
              v.minZoom <= v.maxZoom,
            {
              message: "最小缩放级别不能大于最大缩放级别",
              path: ["maxZoom"],
            }
          )
      )
      .mutation(async ({ input, ctx }) => {
        const db = await requireDb();
        const { id, ...fields } = input;
        const rows = await db.select().from(gisServices).where(eq(gisServices.id, id)).limit(1);
        if (rows.length === 0) {
          throw new TRPCError({ code: "NOT_FOUND", message: "服务不存在" });
        }
        const effectiveMin = fields.minZoom ?? rows[0].minZoom;
        const effectiveMax = fields.maxZoom ?? rows[0].maxZoom;
        if (effectiveMin > effectiveMax) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "最小缩放级别不能大于最大缩放级别",
          });
        }

        await db.update(gisServices).set(fields).where(eq(gisServices.id, id));
        if (fields.status && fields.status !== "running") {
          cancelServiceJobs(id);
        }

        await writeAudit(
          "SERVICE_CONFIG_UPDATE",
          "service",
          rows[0].serviceCode,
          `更新服务配置：状态=${fields.status ?? rows[0].status}，访问策略=${fields.accessMode ?? rows[0].accessMode}`,
          formatActor(ctx.user)
        );
        return { success: true };
      }),

    updateStyle: adminProcedure
      .input(
        z
          .object({
            id: z.number().int().positive(),
            s52Palette: z.enum(["day", "dusk", "night"]),
            safetyContour: z.number().min(2).max(40),
            shallowContour: z.number().min(0.5).max(30),
            deepContour: z.number().min(5).max(60),
            showSoundings: z.boolean(),
            showLabels: z.boolean(),
            showGrid: z.boolean(),
            enabledLayers: z
              .array(z.string().refine(code => VALID_LAYER_SET.has(code), "包含未知的 S-57/S-100 图层代码"))
              .min(1),
          })
          .refine(
            v => v.shallowContour < v.safetyContour && v.safetyContour < v.deepContour,
            {
              message: "等深线须满足：浅水等深线 < 安全等深线 < 深水等深线",
              path: ["safetyContour"],
            }
          )
      )
      .mutation(async ({ input, ctx }) => {
        const db = await requireDb();
        const { id, ...style } = input;
        const rows = await db.select().from(gisServices).where(eq(gisServices.id, id)).limit(1);
        if (rows.length === 0) {
          throw new TRPCError({ code: "NOT_FOUND", message: "服务不存在" });
        }

        await db.update(gisServices).set(style).where(eq(gisServices.id, id));
        clearMemoryTileCacheForService(id);

        await writeAudit(
          "STYLE_UPDATE",
          "service",
          rows[0].serviceCode,
          `更新 S-52 样式：配色=${style.s52Palette}，浅/安/深等深线=${style.shallowContour}/${style.safetyContour}/${style.deepContour}m，启用图层=${style.enabledLayers.length}项`,
          formatActor(ctx.user)
        );
        return { success: true };
      }),

    delete: adminProcedure
      .input(z.object({ id: z.number().int().positive() }))
      .mutation(async ({ input, ctx }) => {
        const db = await requireDb();
        const rows = await db
          .select()
          .from(gisServices)
          .where(eq(gisServices.id, input.id))
          .limit(1);
        if (rows.length === 0) {
          throw new TRPCError({ code: "NOT_FOUND", message: "服务不存在" });
        }
        cancelServiceJobs(input.id);
        await purgeServiceTileCache(input.id);
        await db.delete(tileJobs).where(eq(tileJobs.serviceId, input.id));
        await db.delete(gisServices).where(eq(gisServices.id, input.id));

        await writeAudit(
          "SERVICE_DELETE",
          "service",
          rows[0].serviceCode,
          `下线并删除海图发布服务「${rows[0].title}」`,
          formatActor(ctx.user)
        );
        return { success: true };
      }),
  }),

  // =========================================================================
  // 4. Tile Pyramid & Async Seeding Engine
  // =========================================================================
  tiles: router({
    listJobs: publicProcedure.query(async () => {
      const db = await requireDb();
      const [jobs, services] = await Promise.all([
        db.select().from(tileJobs).orderBy(desc(tileJobs.createdAt)).limit(40),
        db
          .select({
            id: gisServices.id,
            serviceCode: gisServices.serviceCode,
            title: gisServices.title,
          })
          .from(gisServices),
      ]);
      const svcMap = new Map(services.map(s => [s.id, s]));
      return jobs.map(j => ({
        ...j,
        serviceCode: svcMap.get(j.serviceId)?.serviceCode ?? `#${j.serviceId}`,
        serviceTitle: svcMap.get(j.serviceId)?.title ?? "未知服务",
      }));
    }),

    estimateTiles: publicProcedure
      .input(
        z
          .object({
            serviceId: z.number().int().positive(),
            scheme: z.enum(["EPSG:3857", "EPSG:4326"]),
            minZoom: z.number().int().min(0).max(18),
            maxZoom: z.number().int().min(0).max(18),
          })
          .refine(v => v.minZoom <= v.maxZoom, {
            message: "最小缩放级别不能大于最大缩放级别",
            path: ["maxZoom"],
          })
      )
      .query(async ({ input }) => {
        const db = await requireDb();
        const svcRows = await db
          .select()
          .from(gisServices)
          .where(eq(gisServices.id, input.serviceId))
          .limit(1);
        if (svcRows.length === 0) {
          throw new TRPCError({ code: "NOT_FOUND", message: "服务不存在" });
        }
        const dsRows = await db
          .select()
          .from(chartDatasets)
          .where(eq(chartDatasets.id, svcRows[0].datasetId))
          .limit(1);
        if (dsRows.length === 0) {
          throw new TRPCError({ code: "NOT_FOUND", message: "数据集不存在" });
        }
        const ds = dsRows[0];
        const est = enumerateTilesForBbox(
          [ds.bboxMinLon, ds.bboxMinLat, ds.bboxMaxLon, ds.bboxMaxLat],
          input.minZoom,
          input.maxZoom,
          input.scheme,
          600
        );
        return {
          totalEstimated: est.totalEstimated,
          willProcess: est.tiles.length,
          capped: est.capped,
          estimatedSizeBytes: est.tiles.length * 10500,
        };
      }),

    startJob: adminProcedure
      .input(
        z
          .object({
            serviceId: z.number().int().positive(),
            jobType: z.enum(["full", "incremental"]).default("full"),
            scheme: z.enum(["EPSG:3857", "EPSG:4326"]).default("EPSG:3857"),
            minZoom: z.number().int().min(0).max(18),
            maxZoom: z.number().int().min(0).max(18),
          })
          .refine(v => v.minZoom <= v.maxZoom, {
            message: "最小缩放级别不能大于最大缩放级别",
            path: ["maxZoom"],
          })
      )
      .mutation(async ({ input, ctx }) => {
        const db = await requireDb();
        const svcRows = await db
          .select()
          .from(gisServices)
          .where(eq(gisServices.id, input.serviceId))
          .limit(1);
        if (svcRows.length === 0) {
          throw new TRPCError({ code: "NOT_FOUND", message: "服务不存在" });
        }

        if (isServiceJobActive(input.serviceId)) {
          throw new TRPCError({
            code: "CONFLICT",
            message: `服务 '${svcRows[0].serviceCode}' 已有运行中的切片任务，请等待完成或先取消`,
          });
        }

        // Also guard against DB-level queued/running job
        const activeDbJobs = await db
          .select({ id: tileJobs.id })
          .from(tileJobs)
          .where(
            and(
              eq(tileJobs.serviceId, input.serviceId),
              inArray(tileJobs.status, ["queued", "running"])
            )
          )
          .limit(1);
        if (activeDbJobs.length > 0) {
          throw new TRPCError({
            code: "CONFLICT",
            message: `服务 '${svcRows[0].serviceCode}' 存在未结束的切片任务 #${activeDbJobs[0].id}`,
          });
        }

        const [res] = await db.insert(tileJobs).values({
          serviceId: input.serviceId,
          jobType: input.jobType,
          scheme: input.scheme,
          minZoom: input.minZoom,
          maxZoom: input.maxZoom,
          status: "queued",
          totalTiles: 0,
          processedTiles: 0,
          generatedBytes: 0,
        });
        const jobId = Number(res.insertId);
        launchTileSeedingJob(jobId);

        await writeAudit(
          "TILE_SEED_START",
          "tile_job",
          `${svcRows[0].serviceCode} (${input.scheme} Z${input.minZoom}–Z${input.maxZoom})`,
          `启动${input.jobType === "full" ? "全量" : "增量"}瓦片金字塔切片任务 #${jobId}`,
          formatActor(ctx.user)
        );

        return { jobId };
      }),

    cancelJob: adminProcedure
      .input(z.object({ jobId: z.number().int().positive() }))
      .mutation(async ({ input, ctx }) => {
        cancelTileJob(input.jobId);
        const db = await requireDb();
        await db
          .update(tileJobs)
          .set({ status: "cancelled", completedAt: new Date() })
          .where(eq(tileJobs.id, input.jobId));
        await writeAudit(
          "CANCEL_TILE_JOB",
          "tile_job",
          String(input.jobId),
          `手动取消瓦片金字塔切片任务 #${input.jobId}`,
          formatActor(ctx.user)
        );
        return { success: true };
      }),

    purgeCache: adminProcedure
      .input(z.object({ serviceId: z.number().int().positive() }))
      .mutation(async ({ input, ctx }) => {
        const db = await requireDb();
        const svcRows = await db
          .select()
          .from(gisServices)
          .where(eq(gisServices.id, input.serviceId))
          .limit(1);
        if (svcRows.length === 0) {
          throw new TRPCError({ code: "NOT_FOUND", message: "服务不存在" });
        }
        cancelServiceJobs(input.serviceId);
        const removed = await purgeServiceTileCache(input.serviceId);
        await writeAudit(
          "TILE_CACHE_PURGE",
          "service",
          svcRows[0].serviceCode,
          `清理服务端瓦片金字塔缓存，共释放 ${removed} 张缓存瓦片`,
          formatActor(ctx.user)
        );
        return { removed };
      }),

    zoomBreakdown: publicProcedure
      .input(z.object({ serviceId: z.number().int().positive() }))
      .query(async ({ input }) => {
        await ensureSeedData();
        return getServiceZoomBreakdown(input.serviceId);
      }),
  }),

  // =========================================================================
  // 5. Security, API Keys & Audit Logs (Admin-Only)
  // =========================================================================
  security: router({
    listKeys: adminProcedure.query(async () => {
      const db = await requireDb();
      // Explicitly project columns to NEVER expose keyHash
      return db
        .select({
          id: apiKeys.id,
          name: apiKeys.name,
          keyPrefix: apiKeys.keyPrefix,
          keyMasked: apiKeys.keyMasked,
          status: apiKeys.status,
          serviceIds: apiKeys.serviceIds,
          allowedDomains: apiKeys.allowedDomains,
          rateLimitPerMin: apiKeys.rateLimitPerMin,
          requestCount: apiKeys.requestCount,
          lastUsedAt: apiKeys.lastUsedAt,
          expiresAt: apiKeys.expiresAt,
          createdAt: apiKeys.createdAt,
        })
        .from(apiKeys)
        .orderBy(desc(apiKeys.createdAt));
    }),

    createKey: adminProcedure
      .input(
        z.object({
          name: z.string().trim().min(2).max(128),
          serviceIds: z.array(z.number().int().positive()).default([]),
          allowedDomains: z.array(z.string().max(128)).max(50).default([]),
          rateLimitPerMin: z.number().int().min(10).max(10000).default(120),
          expiresInDays: z.number().int().min(0).max(3650).default(365),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const db = await requireDb();
        const rawSecret = `cp_live_${crypto.randomBytes(18).toString("hex")}`;
        const keyHash = crypto.createHash("sha256").update(rawSecret).digest("hex");
        const keyPrefix = rawSecret.slice(0, 14);
        const keyMasked = `${keyPrefix}••••••••${rawSecret.slice(-4)}`;
        const expiresAt =
          input.expiresInDays > 0
            ? new Date(Date.now() + input.expiresInDays * 86400_000)
            : null;

        const cleanDomains = input.allowedDomains
          .map(d => d.trim().toLowerCase())
          .filter(Boolean);

        const [res] = await db.insert(apiKeys).values({
          name: input.name,
          keyPrefix,
          keyHash,
          keyMasked,
          status: "active",
          serviceIds: input.serviceIds,
          allowedDomains: cleanDomains,
          rateLimitPerMin: input.rateLimitPerMin,
          expiresAt,
        });

        await writeAudit(
          "API_KEY_CREATE",
          "api_key",
          input.name,
          `签发 API 密钥 (${keyMasked})，限流 ${input.rateLimitPerMin} req/min，白名单域名 ${cleanDomains.length ? cleanDomains.join(",") : "不限"}`,
          formatActor(ctx.user)
        );

        return {
          id: Number(res.insertId),
          rawKey: rawSecret,
          keyMasked,
        };
      }),

    revokeKey: adminProcedure
      .input(z.object({ id: z.number().int().positive() }))
      .mutation(async ({ input, ctx }) => {
        const db = await requireDb();
        const rows = await db
          .select({ id: apiKeys.id, name: apiKeys.name, keyMasked: apiKeys.keyMasked })
          .from(apiKeys)
          .where(eq(apiKeys.id, input.id))
          .limit(1);
        if (rows.length === 0) {
          throw new TRPCError({ code: "NOT_FOUND", message: "密钥不存在" });
        }
        await db.update(apiKeys).set({ status: "revoked" }).where(eq(apiKeys.id, input.id));
        await writeAudit(
          "API_KEY_REVOKE",
          "api_key",
          rows[0].name,
          `吊销 API 密钥 ${rows[0].keyMasked}`,
          formatActor(ctx.user)
        );
        return { success: true };
      }),

    deleteKey: adminProcedure
      .input(z.object({ id: z.number().int().positive() }))
      .mutation(async ({ input, ctx }) => {
        const db = await requireDb();
        const rows = await db
          .select({ id: apiKeys.id, name: apiKeys.name, keyMasked: apiKeys.keyMasked })
          .from(apiKeys)
          .where(eq(apiKeys.id, input.id))
          .limit(1);
        if (rows.length === 0) {
          throw new TRPCError({ code: "NOT_FOUND", message: "密钥不存在" });
        }
        await db.delete(apiKeys).where(eq(apiKeys.id, input.id));
        await writeAudit(
          "API_KEY_DELETE",
          "api_key",
          rows[0].name,
          `彻底移除 API 密钥记录 ${rows[0].keyMasked}`,
          formatActor(ctx.user)
        );
        return { success: true };
      }),

    listAuditLogs: adminProcedure
      .input(
        z
          .object({
            action: z.string().max(64).optional(),
            limit: z.number().int().min(10).max(200).default(60),
            offset: z.number().int().min(0).default(0),
          })
          .optional()
      )
      .query(async ({ input }) => {
        const db = await requireDb();
        const limit = input?.limit ?? 60;
        const offset = input?.offset ?? 0;
        if (input?.action && input.action !== "all") {
          return db
            .select()
            .from(auditLogs)
            .where(eq(auditLogs.action, input.action))
            .orderBy(desc(auditLogs.createdAt))
            .limit(limit)
            .offset(offset);
        }
        return db
          .select()
          .from(auditLogs)
          .orderBy(desc(auditLogs.createdAt))
          .limit(limit)
          .offset(offset);
      }),

    listRecentRequests: adminProcedure
      .input(
        z
          .object({
            limit: z.number().int().min(10).max(100).default(40),
            offset: z.number().int().min(0).default(0),
          })
          .optional()
      )
      .query(async ({ input }) => {
        const db = await requireDb();
        const limit = input?.limit ?? 40;
        const offset = input?.offset ?? 0;
        const [rows, services] = await Promise.all([
          db
            .select()
            .from(serviceMetrics)
            .orderBy(desc(serviceMetrics.createdAt))
            .limit(limit)
            .offset(offset),
          db
            .select({ id: gisServices.id, serviceCode: gisServices.serviceCode })
            .from(gisServices),
        ]);
        const svcMap = new Map(services.map(s => [s.id, s.serviceCode]));
        return rows.map(r => ({
          ...r,
          serviceCode: svcMap.get(r.serviceId) ?? `#${r.serviceId}`,
        }));
      }),
  }),
});

export type AppRouter = typeof appRouter;
