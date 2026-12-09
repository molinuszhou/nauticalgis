import crypto from "node:crypto";
import { COOKIE_NAME } from "@shared/const";
import { ALL_S57_LAYER_CODES } from "@shared/nautical";
import { TRPCError } from "@trpc/server";
import { desc, eq, gte, sql } from "drizzle-orm";
import { z } from "zod";
import {
  apiKeys,
  auditLogs,
  chartDatasets,
  chartFeatures,
  gisServices,
  serviceMetrics,
  tileCache,
  tileJobs,
} from "../drizzle/schema";
import { getSessionCookieOptions } from "./_core/cookies";
import { systemRouter } from "./_core/systemRouter";
import { publicProcedure, router } from "./_core/trpc";
import { getDb } from "./db";
import { enumerateTilesForBbox } from "./gis/projections";
import { ensureSeedData } from "./gis/seedData";
import {
  cancelTileJob,
  clearMemoryTileCacheForService,
  getServiceZoomBreakdown,
  invalidateFeatureCache,
  launchTileSeedingJob,
  purgeServiceTileCache,
} from "./gis/tileEngine";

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
  actor = "海图数据管理员"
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
  // 1. Dashboard Overview & Telemetry
  // =========================================================================
  dashboard: router({
    overview: publicProcedure.query(async () => {
      const db = await requireDb();

      const [datasets, services, jobs, keys, recentAudits] = await Promise.all([
        db.select().from(chartDatasets).orderBy(desc(chartDatasets.updatedAt)),
        db.select().from(gisServices).orderBy(desc(gisServices.updatedAt)),
        db.select().from(tileJobs).orderBy(desc(tileJobs.createdAt)).limit(8),
        db.select().from(apiKeys).orderBy(desc(apiKeys.createdAt)),
        db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(12),
      ]);

      const since24h = new Date(Date.now() - 24 * 3600_000);
      const metrics = await db
        .select()
        .from(serviceMetrics)
        .where(gte(serviceMetrics.createdAt, since24h))
        .orderBy(desc(serviceMetrics.createdAt))
        .limit(2000);

      const protocolCounts: Record<string, { requests: number; hits: number; avgLatency: number; totalLatency: number }> = {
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

        // Assign to 2-hour bucket
        const ageHours = (Date.now() - new Date(m.createdAt).getTime()) / 3600_000;
        const bucketIdx = Math.max(0, Math.min(11, 11 - Math.floor(ageHours / 2)));
        const b = hourBuckets[bucketIdx];
        if (b && (m.protocol === "WMS" || m.protocol === "WMTS" || m.protocol === "XYZ" || m.protocol === "TMS" || m.protocol === "WFS")) {
          b[m.protocol] += 1;
        }
      }

      latencies.sort((a, b) => a - b);
      const p50Latency = latencies.length ? latencies[Math.floor(latencies.length * 0.5)] : 14;
      const p95Latency = latencies.length ? latencies[Math.floor(latencies.length * 0.95)] : 42;
      const cacheHitRate = totalTileReq > 0 ? Math.round((totalTileHits / totalTileReq) * 1000) / 10 : 0;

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

      const serviceNameMap = new Map(services.map(s => [s.id, s.serviceCode]));

      return {
        kpis: {
          datasetCount: datasets.length,
          runningServiceCount: services.filter(s => s.status === "running").length,
          totalServiceCount: services.length,
          cachedTileCount: totalCachedTiles,
          requests24h: metrics.length,
          totalRequestsAll,
          cacheHitRate,
          p50LatencyMs: p50Latency,
          p95LatencyMs: p95Latency,
          totalDatasetBytes,
          totalCacheBytes,
          activeApiKeyCount: keys.filter(k => k.status === "active").length,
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
            search: z.string().optional(),
            format: z.string().optional(),
            scaleBand: z.string().optional(),
          })
          .optional()
      )
      .query(async ({ input }) => {
        const db = await requireDb();
        const rows = await db
          .select()
          .from(chartDatasets)
          .orderBy(desc(chartDatasets.updatedAt));
        const services = await db.select().from(gisServices);

        const svcByDataset = new Map<number, typeof services>();
        for (const s of services) {
          const arr = svcByDataset.get(s.datasetId) ?? [];
          arr.push(s);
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
        if (input?.format && input.format !== "all") {
          if (input.format === "S-100-ALL") {
            filtered = filtered.filter(d => d.format.startsWith("S-1"));
          } else {
            filtered = filtered.filter(d => d.format === input.format);
          }
        }
        if (input?.scaleBand && input.scaleBand !== "all") {
          filtered = filtered.filter(d => d.scaleBand === input.scaleBand);
        }

        return filtered.map(d => ({
          ...d,
          publishedServices: (svcByDataset.get(d.id) ?? []).map(s => ({
            id: s.id,
            serviceCode: s.serviceCode,
            status: s.status,
          })),
        }));
      }),

    getById: publicProcedure
      .input(z.object({ id: z.number().int() }))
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
        const features = await db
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
          .limit(80);
        const services = await db
          .select()
          .from(gisServices)
          .where(eq(gisServices.datasetId, input.id));

        return { dataset: rows[0], sampleFeatures: features, services };
      }),

    updateMetadata: publicProcedure
      .input(
        z.object({
          id: z.number().int(),
          name: z.string().min(1).max(255),
          description: z.string().optional(),
          scaleBand: z.enum([
            "overview",
            "general",
            "coastal",
            "approach",
            "harbour",
            "berthing",
          ]),
          compilationScale: z.number().int().min(500).max(50000000),
          agency: z.string().min(1).max(128),
          minZoom: z.number().int().min(0).max(18),
          maxZoom: z.number().int().min(0).max(18),
        })
      )
      .mutation(async ({ input, ctx }) => {
        const db = await requireDb();
        await db
          .update(chartDatasets)
          .set({
            name: input.name,
            description: input.description ?? "",
            scaleBand: input.scaleBand,
            compilationScale: input.compilationScale,
            agency: input.agency,
            minZoom: input.minZoom,
            maxZoom: Math.max(input.minZoom, input.maxZoom),
          })
          .where(eq(chartDatasets.id, input.id));

        await writeAudit(
          "DATASET_UPDATE",
          "dataset",
          input.name,
          `更新海图元数据：比例尺 1:${input.compilationScale.toLocaleString()}，缩放层级 Z${input.minZoom}–Z${input.maxZoom}`,
          ctx.user?.name ?? "海图数据管理员"
        );
        return { success: true };
      }),

    bumpVersion: publicProcedure
      .input(
        z.object({
          id: z.number().int(),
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
        const ds = rows[0];
        const nextUpdate = ds.updateNumber + 1;
        const nextVersion = `${ds.edition}.${nextUpdate}.0`;
        await db
          .update(chartDatasets)
          .set({ updateNumber: nextUpdate, version: nextVersion })
          .where(eq(chartDatasets.id, input.id));

        await writeAudit(
          "DATASET_VERSION_BUMP",
          "dataset",
          `${ds.code} · ${ds.name}`,
          `发布航海通告增量版本 v${nextVersion}${input.note ? `（${input.note}）` : ""}`,
          ctx.user?.name ?? "海图数据管理员"
        );
        return { version: nextVersion, updateNumber: nextUpdate };
      }),

    delete: publicProcedure
      .input(z.object({ id: z.number().int() }))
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

        // Remove linked services & caches first
        const linkedServices = await db
          .select()
          .from(gisServices)
          .where(eq(gisServices.datasetId, input.id));
        for (const s of linkedServices) {
          await purgeServiceTileCache(s.id);
          await db.delete(tileJobs).where(eq(tileJobs.serviceId, s.id));
          await db.delete(gisServices).where(eq(gisServices.id, s.id));
        }

        await db.delete(chartFeatures).where(eq(chartFeatures.datasetId, input.id));
        await db.delete(chartDatasets).where(eq(chartDatasets.id, input.id));
        invalidateFeatureCache(input.id);

        await writeAudit(
          "DATASET_DELETE",
          "dataset",
          `${ds.code} · ${ds.name}`,
          `删除海图数据集及 ${linkedServices.length} 个关联发布服务`,
          ctx.user?.name ?? "海图数据管理员"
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
      const dsMap = new Map(datasets.map(d => [d.id, d]));
      return services.map(s => ({
        ...s,
        dataset: dsMap.get(s.datasetId) ?? null,
      }));
    }),

    publish: publicProcedure
      .input(
        z.object({
          datasetId: z.number().int(),
          serviceCode: z
            .string()
            .min(2)
            .max(64)
            .regex(/^[a-z0-9][a-z0-9-_]*$/, "服务标识仅允许小写字母、数字、连字符和下划线"),
          title: z.string().min(2).max(255),
          abstract: z.string().optional(),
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
      )
      .mutation(async ({ input, ctx }) => {
        const db = await requireDb();
        const existing = await db
          .select()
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
          maxZoom: Math.max(input.minZoom, input.maxZoom),
          tileSize: 256,
          tileFormat: "png",
          s52Palette: input.s52Palette,
          safetyContour: input.safetyContour,
          shallowContour: Math.max(2, Math.round(input.safetyContour / 2)),
          deepContour: Math.min(40, input.safetyContour * 2),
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
          ctx.user?.name ?? "海图数据管理员"
        );

        return { id: Number(res.insertId), serviceCode: input.serviceCode };
      }),

    updateConfig: publicProcedure
      .input(
        z.object({
          id: z.number().int(),
          title: z.string().min(2).max(255).optional(),
          abstract: z.string().optional(),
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
      )
      .mutation(async ({ input, ctx }) => {
        const db = await requireDb();
        const { id, ...fields } = input;
        const rows = await db.select().from(gisServices).where(eq(gisServices.id, id)).limit(1);
        if (rows.length === 0) {
          throw new TRPCError({ code: "NOT_FOUND", message: "服务不存在" });
        }
        await db.update(gisServices).set(fields).where(eq(gisServices.id, id));

        await writeAudit(
          "SERVICE_CONFIG_UPDATE",
          "service",
          rows[0].serviceCode,
          `更新服务配置：状态=${fields.status ?? rows[0].status}，访问策略=${fields.accessMode ?? rows[0].accessMode}`,
          ctx.user?.name ?? "海图数据管理员"
        );
        return { success: true };
      }),

    updateStyle: publicProcedure
      .input(
        z.object({
          id: z.number().int(),
          s52Palette: z.enum(["day", "dusk", "night"]),
          safetyContour: z.number().min(2).max(40),
          shallowContour: z.number().min(1).max(30),
          deepContour: z.number().min(5).max(60),
          showSoundings: z.boolean(),
          showLabels: z.boolean(),
          showGrid: z.boolean(),
          enabledLayers: z.array(z.string()).min(1),
        })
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
          `更新 S-52 样式：配色=${style.s52Palette}，安全等深线=${style.safetyContour}m，启用图层=${style.enabledLayers.length}项`,
          ctx.user?.name ?? "海图数据管理员"
        );
        return { success: true };
      }),

    delete: publicProcedure
      .input(z.object({ id: z.number().int() }))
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
        await purgeServiceTileCache(input.id);
        await db.delete(tileJobs).where(eq(tileJobs.serviceId, input.id));
        await db.delete(gisServices).where(eq(gisServices.id, input.id));

        await writeAudit(
          "SERVICE_DELETE",
          "service",
          rows[0].serviceCode,
          `下线并删除海图发布服务「${rows[0].title}」`,
          ctx.user?.name ?? "海图数据管理员"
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
        db.select().from(gisServices),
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
        z.object({
          serviceId: z.number().int(),
          scheme: z.enum(["EPSG:3857", "EPSG:4326"]),
          minZoom: z.number().int().min(0).max(18),
          maxZoom: z.number().int().min(0).max(18),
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
          Math.max(input.minZoom, input.maxZoom),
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

    startJob: publicProcedure
      .input(
        z.object({
          serviceId: z.number().int(),
          jobType: z.enum(["full", "incremental"]).default("full"),
          scheme: z.enum(["EPSG:3857", "EPSG:4326"]).default("EPSG:3857"),
          minZoom: z.number().int().min(0).max(18),
          maxZoom: z.number().int().min(0).max(18),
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
        const maxZ = Math.max(input.minZoom, input.maxZoom);
        const [res] = await db.insert(tileJobs).values({
          serviceId: input.serviceId,
          jobType: input.jobType,
          scheme: input.scheme,
          minZoom: input.minZoom,
          maxZoom: maxZ,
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
          `${svcRows[0].serviceCode} (${input.scheme} Z${input.minZoom}–Z${maxZ})`,
          `启动${input.jobType === "full" ? "全量" : "增量"}瓦片金字塔切片任务 #${jobId}`,
          ctx.user?.name ?? "海图数据管理员"
        );

        return { jobId };
      }),

    cancelJob: publicProcedure
      .input(z.object({ jobId: z.number().int() }))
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
          ctx.user?.name ?? "海图数据管理员"
        );
        return { success: true };
      }),

    purgeCache: publicProcedure
      .input(z.object({ serviceId: z.number().int() }))
      .mutation(async ({ input, ctx }) => {
        const db = await requireDb();
        const svcRows = await db
          .select()
          .from(gisServices)
          .where(eq(gisServices.id, input.serviceId))
          .limit(1);
        const removed = await purgeServiceTileCache(input.serviceId);
        await writeAudit(
          "TILE_CACHE_PURGE",
          "service",
          svcRows[0]?.serviceCode ?? `#${input.serviceId}`,
          `清理服务端瓦片金字塔缓存，共释放 ${removed} 张缓存瓦片`,
          ctx.user?.name ?? "海图数据管理员"
        );
        return { removed };
      }),

    zoomBreakdown: publicProcedure
      .input(z.object({ serviceId: z.number().int() }))
      .query(async ({ input }) => {
        await ensureSeedData();
        return getServiceZoomBreakdown(input.serviceId);
      }),
  }),

  // =========================================================================
  // 5. Security, API Keys & Audit Logs
  // =========================================================================
  security: router({
    listKeys: publicProcedure.query(async () => {
      const db = await requireDb();
      return db.select().from(apiKeys).orderBy(desc(apiKeys.createdAt));
    }),

    createKey: publicProcedure
      .input(
        z.object({
          name: z.string().min(2).max(128),
          serviceIds: z.array(z.number().int()).default([]),
          allowedDomains: z.array(z.string()).default([]),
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
          .map(d => d.trim())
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
          ctx.user?.name ?? "安全合规审计员"
        );

        return {
          id: Number(res.insertId),
          rawKey: rawSecret,
          keyMasked,
        };
      }),

    revokeKey: publicProcedure
      .input(z.object({ id: z.number().int() }))
      .mutation(async ({ input, ctx }) => {
        const db = await requireDb();
        const rows = await db.select().from(apiKeys).where(eq(apiKeys.id, input.id)).limit(1);
        if (rows.length === 0) {
          throw new TRPCError({ code: "NOT_FOUND", message: "密钥不存在" });
        }
        await db.update(apiKeys).set({ status: "revoked" }).where(eq(apiKeys.id, input.id));
        await writeAudit(
          "API_KEY_REVOKE",
          "api_key",
          rows[0].name,
          `吊销 API 密钥 ${rows[0].keyMasked}`,
          ctx.user?.name ?? "安全合规审计员"
        );
        return { success: true };
      }),

    deleteKey: publicProcedure
      .input(z.object({ id: z.number().int() }))
      .mutation(async ({ input, ctx }) => {
        const db = await requireDb();
        const rows = await db.select().from(apiKeys).where(eq(apiKeys.id, input.id)).limit(1);
        if (rows.length === 0) {
          throw new TRPCError({ code: "NOT_FOUND", message: "密钥不存在" });
        }
        await db.delete(apiKeys).where(eq(apiKeys.id, input.id));
        await writeAudit(
          "API_KEY_DELETE",
          "api_key",
          rows[0].name,
          `彻底移除 API 密钥记录 ${rows[0].keyMasked}`,
          ctx.user?.name ?? "安全合规审计员"
        );
        return { success: true };
      }),

    listAuditLogs: publicProcedure
      .input(
        z
          .object({
            action: z.string().optional(),
            limit: z.number().int().min(10).max(200).default(60),
          })
          .optional()
      )
      .query(async ({ input }) => {
        const db = await requireDb();
        const rows = await db
          .select()
          .from(auditLogs)
          .orderBy(desc(auditLogs.createdAt))
          .limit(input?.limit ?? 60);
        if (input?.action && input.action !== "all") {
          return rows.filter(r => r.action === input.action);
        }
        return rows;
      }),

    listRecentRequests: publicProcedure
      .input(z.object({ limit: z.number().int().min(10).max(100).default(40) }).optional())
      .query(async ({ input }) => {
        const db = await requireDb();
        const [rows, services] = await Promise.all([
          db
            .select()
            .from(serviceMetrics)
            .orderBy(desc(serviceMetrics.createdAt))
            .limit(input?.limit ?? 40),
          db.select().from(gisServices),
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
