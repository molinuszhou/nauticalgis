import crypto from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import {
  chartDatasets,
  chartFeatures,
  gisServices,
  tileCache,
  tileJobs,
  type ChartDataset,
  type ChartFeature,
  type GisService,
} from "../../drizzle/schema";
import type { S52RenderOptions } from "../../shared/nautical";
import { getDb } from "../db";
import { readMbtilesTile } from "./parsers";
import {
  bboxesIntersect,
  enumerateTilesForBbox,
  tile4326ToBbox,
  tileXYZToBbox4326,
  type BBox,
} from "./projections";
import { renderChartPng } from "./s52Renderer";

// In-memory LRU tile buffer cache for ultra-low-latency tile serving
const MAX_MEM_TILES = 600;
const memTileCache = new Map<string, { buffer: Buffer; contentType: string }>();
const statsRefreshTimestamps = new Map<number, number>();

function scheduleCacheStatsRefresh(serviceId: number) {
  const now = Date.now();
  const last = statsRefreshTimestamps.get(serviceId) ?? 0;
  if (now - last < 5000) return;
  statsRefreshTimestamps.set(serviceId, now);
  void refreshServiceCacheStats(serviceId).catch(() => {});
}

// In-memory dataset features cache (invalidated when dataset updated/deleted)
const featureCache = new Map<number, { features: ChartFeature[]; cachedAt: number }>();
const FEATURE_TTL_MS = 60_000;

export function invalidateFeatureCache(datasetId?: number) {
  if (datasetId === undefined) featureCache.clear();
  else featureCache.delete(datasetId);
}

export function clearMemoryTileCacheForService(serviceId?: number) {
  if (serviceId === undefined) {
    memTileCache.clear();
    return;
  }
  const prefix = `${serviceId}:`;
  for (const key of Array.from(memTileCache.keys())) {
    if (key.startsWith(prefix)) memTileCache.delete(key);
  }
}

export async function loadDatasetFeatures(datasetId: number): Promise<ChartFeature[]> {
  const existing = featureCache.get(datasetId);
  if (existing && Date.now() - existing.cachedAt < FEATURE_TTL_MS) {
    return existing.features;
  }
  const db = await getDb();
  if (!db) return [];
  const rows = await db
    .select()
    .from(chartFeatures)
    .where(eq(chartFeatures.datasetId, datasetId));
  featureCache.set(datasetId, { features: rows, cachedAt: Date.now() });
  return rows;
}

export function buildRenderOptions(
  service: GisService,
  override?: Partial<S52RenderOptions>
): S52RenderOptions {
  return {
    palette: override?.palette ?? service.s52Palette,
    safetyContour: override?.safetyContour ?? service.safetyContour,
    shallowContour: override?.shallowContour ?? service.shallowContour,
    deepContour: override?.deepContour ?? service.deepContour,
    showSoundings: override?.showSoundings ?? service.showSoundings,
    showLabels: override?.showLabels ?? service.showLabels,
    showGrid: override?.showGrid ?? service.showGrid,
    enabledLayers: override?.enabledLayers ?? service.enabledLayers,
  };
}

export function computeStyleHash(options: S52RenderOptions): string {
  const payload = JSON.stringify({
    p: options.palette,
    sc: options.safetyContour,
    sh: options.shallowContour,
    dc: options.deepContour,
    ss: options.showSoundings,
    sl: options.showLabels,
    sg: options.showGrid,
    l: [...options.enabledLayers].sort(),
  });
  return crypto.createHash("md5").update(payload).digest("hex").slice(0, 16);
}

function setMemTile(key: string, buffer: Buffer, contentType: string) {
  if (memTileCache.size >= MAX_MEM_TILES) {
    const oldest = memTileCache.keys().next().value;
    if (oldest) memTileCache.delete(oldest);
  }
  memTileCache.set(key, { buffer, contentType });
}

export async function getOrRenderTile(params: {
  service: GisService;
  dataset: ChartDataset;
  scheme: "EPSG:3857" | "EPSG:4326";
  z: number;
  x: number;
  y: number;
  styleOverride?: Partial<S52RenderOptions>;
  persistToDb?: boolean;
}): Promise<{ buffer: Buffer; contentType: string; cacheHit: boolean; renderMs: number }> {
  const start = Date.now();
  const { service, dataset, scheme, z, x, y, styleOverride, persistToDb = true } = params;
  const options = buildRenderOptions(service, styleOverride);
  const styleHash = computeStyleHash(options);
  const memKey = `${service.id}:${scheme}:${styleHash}:${z}:${x}:${y}`;

  // 1. Check in-memory LRU cache
  const memHit = memTileCache.get(memKey);
  if (memHit) {
    return {
      buffer: memHit.buffer,
      contentType: memHit.contentType,
      cacheHit: true,
      renderMs: Math.max(1, Date.now() - start),
    };
  }

  // 2. Check MySQL persistent tile_cache
  const db = await getDb();
  if (db) {
    const dbRows = await db
      .select()
      .from(tileCache)
      .where(
        and(
          eq(tileCache.serviceId, service.id),
          eq(tileCache.scheme, scheme),
          eq(tileCache.styleHash, styleHash),
          eq(tileCache.z, z),
          eq(tileCache.x, x),
          eq(tileCache.y, y)
        )
      )
      .limit(1);
    if (dbRows.length > 0) {
      const row = dbRows[0];
      const buffer = Buffer.from(row.dataBase64, "base64");
      setMemTile(memKey, buffer, row.contentType);
      // Fire-and-forget hit counter increment
      void db
        .update(tileCache)
        .set({ hitCount: sql`${tileCache.hitCount} + 1` })
        .where(eq(tileCache.id, row.id))
        .catch(() => {});
      return {
        buffer,
        contentType: row.contentType,
        cacheHit: true,
        renderMs: Math.max(1, Date.now() - start),
      };
    }
  }

  // 3. If dataset is uploaded MBTiles with a local SQLite file, try reading native tile directly
  if (dataset.format === "MBTiles" && dataset.localFilePath && scheme === "EPSG:3857") {
    const nativeTile = await readMbtilesTile(dataset.localFilePath, z, x, y);
    if (nativeTile) {
      setMemTile(memKey, nativeTile, "image/png");
      return {
        buffer: nativeTile,
        contentType: "image/png",
        cacheHit: false,
        renderMs: Math.max(1, Date.now() - start),
      };
    }
  }

  // 4. Render tile dynamically via S-52 Engine
  const tileBbox =
    scheme === "EPSG:3857" ? tileXYZToBbox4326(z, x, y) : tile4326ToBbox(z, x, y);
  const dsBbox: BBox = [
    dataset.bboxMinLon,
    dataset.bboxMinLat,
    dataset.bboxMaxLon,
    dataset.bboxMaxLat,
  ];

  let featuresToDraw: ChartFeature[] = [];
  if (bboxesIntersect(tileBbox, dsBbox)) {
    const allFeatures = await loadDatasetFeatures(dataset.id);
    // Filter with slight buffer for labels/symbols near tile edges
    const padLon = (tileBbox[2] - tileBbox[0]) * 0.25;
    const padLat = (tileBbox[3] - tileBbox[1]) * 0.25;
    const padded: BBox = [
      tileBbox[0] - padLon,
      tileBbox[1] - padLat,
      tileBbox[2] + padLon,
      tileBbox[3] + padLat,
    ];
    featuresToDraw = allFeatures.filter(f =>
      bboxesIntersect([f.minLon, f.minLat, f.maxLon, f.maxLat], padded)
    );
  }

  const buffer = renderChartPng({
    bbox4326: tileBbox,
    width: service.tileSize || 256,
    height: service.tileSize || 256,
    crs: scheme,
    transparent: true,
    features: featuresToDraw,
    datasetBbox: dsBbox,
    options,
    zoomHint: z,
  });

  setMemTile(memKey, buffer, "image/png");

  // Persist tiles intersecting the chart footprint into MySQL tile_cache
  if (persistToDb && db && bboxesIntersect(tileBbox, dsBbox)) {
    const dataBase64 = buffer.toString("base64");
    await db
      .insert(tileCache)
      .values({
        serviceId: service.id,
        scheme,
        styleHash,
        z,
        x,
        y,
        contentType: "image/png",
        sizeBytes: buffer.length,
        dataBase64,
        hitCount: 0,
      })
      .onDuplicateKeyUpdate({
        set: {
          sizeBytes: buffer.length,
          dataBase64,
        },
      })
      .catch(() => {});
    scheduleCacheStatsRefresh(service.id);
  }

  return {
    buffer,
    contentType: "image/png",
    cacheHit: false,
    renderMs: Math.max(1, Date.now() - start),
  };
}

export async function refreshServiceCacheStats(serviceId: number) {
  const db = await getDb();
  if (!db) return;
  const rows = await db
    .select({
      cnt: sql<number>`COUNT(*)`,
      bytes: sql<number>`COALESCE(SUM(${tileCache.sizeBytes}), 0)`,
    })
    .from(tileCache)
    .where(eq(tileCache.serviceId, serviceId));

  const cnt = Number(rows[0]?.cnt ?? 0);
  const bytes = Number(rows[0]?.bytes ?? 0);
  await db
    .update(gisServices)
    .set({ cachedTileCount: cnt, cacheSizeBytes: bytes })
    .where(eq(gisServices.id, serviceId));
}

export async function purgeServiceTileCache(serviceId: number): Promise<number> {
  clearMemoryTileCacheForService(serviceId);
  const db = await getDb();
  if (!db) return 0;
  const before = await db
    .select({ cnt: sql<number>`COUNT(*)` })
    .from(tileCache)
    .where(eq(tileCache.serviceId, serviceId));
  const count = Number(before[0]?.cnt ?? 0);
  await db.delete(tileCache).where(eq(tileCache.serviceId, serviceId));
  await db
    .update(gisServices)
    .set({ cachedTileCount: 0, cacheSizeBytes: 0 })
    .where(eq(gisServices.id, serviceId));
  return count;
}

export async function getServiceZoomBreakdown(serviceId: number) {
  const db = await getDb();
  if (!db) return [];
  const rows = await db
    .select({
      z: tileCache.z,
      tileCount: sql<number>`COUNT(*)`,
      sizeBytes: sql<number>`COALESCE(SUM(${tileCache.sizeBytes}), 0)`,
      hits: sql<number>`COALESCE(SUM(${tileCache.hitCount}), 0)`,
    })
    .from(tileCache)
    .where(eq(tileCache.serviceId, serviceId))
    .groupBy(tileCache.z)
    .orderBy(tileCache.z);
  return rows.map(r => ({
    z: Number(r.z),
    tileCount: Number(r.tileCount),
    sizeBytes: Number(r.sizeBytes),
    hits: Number(r.hits),
  }));
}

// Track cancelled job IDs in memory
const cancelledJobs = new Set<number>();

export function cancelTileJob(jobId: number) {
  cancelledJobs.add(jobId);
}

/**
 * Run tile pyramid seeding asynchronously in non-blocking batches
 */
export function launchTileSeedingJob(jobId: number) {
  setImmediate(async () => {
    const db = await getDb();
    if (!db) return;
    try {
      const jobRows = await db.select().from(tileJobs).where(eq(tileJobs.id, jobId)).limit(1);
      if (jobRows.length === 0) return;
      const job = jobRows[0];

      const svcRows = await db
        .select()
        .from(gisServices)
        .where(eq(gisServices.id, job.serviceId))
        .limit(1);
      if (svcRows.length === 0) {
        await db
          .update(tileJobs)
          .set({ status: "failed", errorMessage: "关联服务不存在", completedAt: new Date() })
          .where(eq(tileJobs.id, jobId));
        return;
      }
      const service = svcRows[0];

      const dsRows = await db
        .select()
        .from(chartDatasets)
        .where(eq(chartDatasets.id, service.datasetId))
        .limit(1);
      if (dsRows.length === 0) {
        await db
          .update(tileJobs)
          .set({ status: "failed", errorMessage: "关联海图数据集不存在", completedAt: new Date() })
          .where(eq(tileJobs.id, jobId));
        return;
      }
      const dataset = dsRows[0];

      const bbox: BBox = job.bbox ?? [
        dataset.bboxMinLon,
        dataset.bboxMinLat,
        dataset.bboxMaxLon,
        dataset.bboxMaxLat,
      ];

      // Full rebuild clears existing cached tiles for this service first
      if (job.jobType === "full") {
        await purgeServiceTileCache(service.id);
      }

      const { tiles } = enumerateTilesForBbox(
        bbox,
        job.minZoom,
        job.maxZoom,
        job.scheme,
        600
      );

      await db
        .update(tileJobs)
        .set({
          status: "running",
          totalTiles: tiles.length,
          processedTiles: 0,
          startedAt: new Date(),
        })
        .where(eq(tileJobs.id, jobId));

      let processed = 0;
      let totalBytes = 0;

      for (const coord of tiles) {
        if (cancelledJobs.has(jobId)) {
          cancelledJobs.delete(jobId);
          await db
            .update(tileJobs)
            .set({
              status: "cancelled",
              processedTiles: processed,
              generatedBytes: totalBytes,
              completedAt: new Date(),
            })
            .where(eq(tileJobs.id, jobId));
          await refreshServiceCacheStats(service.id);
          return;
        }

        const res = await getOrRenderTile({
          service,
          dataset,
          scheme: job.scheme,
          z: coord.z,
          x: coord.x,
          y: coord.y,
          persistToDb: true,
        });

        processed += 1;
        totalBytes += res.buffer.length;

        // Flush progress periodically and yield event loop
        if (processed % 6 === 0 || processed === tiles.length) {
          await db
            .update(tileJobs)
            .set({
              processedTiles: processed,
              generatedBytes: totalBytes,
            })
            .where(eq(tileJobs.id, jobId));
          await new Promise(resolve => setImmediate(resolve));
        }
      }

      await db
        .update(tileJobs)
        .set({
          status: "completed",
          processedTiles: processed,
          generatedBytes: totalBytes,
          completedAt: new Date(),
        })
        .where(eq(tileJobs.id, jobId));

      await refreshServiceCacheStats(service.id);
    } catch (err) {
      await db
        .update(tileJobs)
        .set({
          status: "failed",
          errorMessage: err instanceof Error ? err.message : String(err),
          completedAt: new Date(),
        })
        .where(eq(tileJobs.id, jobId))
        .catch(() => {});
    }
  });
}
