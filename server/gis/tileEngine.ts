import crypto from "node:crypto";
import { and, eq, gte, inArray, lte, sql } from "drizzle-orm";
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
import { renderGeoTiffFileToPng } from "./geotiffRenderer";
import {
  bboxesIntersect,
  enumerateTilesForBbox,
  tile4326ToBbox,
  tileXYZToBbox4326,
  type BBox,
} from "./projections";
import { RENDERER_VERSION, renderChartPngAsync } from "./s52Renderer";

// Byte-bounded true LRU tile buffer cache for low-latency tile serving
const MAX_MEM_TILES = 600;
const MAX_MEM_BYTES = 48 * 1024 * 1024; // 48 MiB ceiling
let currentMemBytes = 0;
const memTileCache = new Map<string, { buffer: Buffer; contentType: string }>();
const inFlightTiles = new Map<string, Promise<{ buffer: Buffer; contentType: string; cacheHit: boolean; renderMs: number }>>();
const serviceCacheGeneration = new Map<number, number>();
const statsRefreshTimestamps = new Map<number, number>();

function getServiceGeneration(serviceId: number): number {
  return serviceCacheGeneration.get(serviceId) ?? 0;
}

function scheduleCacheStatsRefresh(serviceId: number) {
  const now = Date.now();
  const last = statsRefreshTimestamps.get(serviceId) ?? 0;
  if (now - last < 5000) return;
  statsRefreshTimestamps.set(serviceId, now);
  void refreshServiceCacheStats(serviceId).catch(() => {});
}

// In-memory dataset features cache (invalidated when dataset updated/deleted)
const MAX_CACHED_DATASETS = 12;
const featureCache = new Map<number, { features: ChartFeature[]; cachedAt: number }>();
const inFlightFeatureLoads = new Map<number, Promise<ChartFeature[]>>();
const FEATURE_TTL_MS = 60_000;

export function invalidateFeatureCache(datasetId?: number) {
  if (datasetId === undefined) featureCache.clear();
  else featureCache.delete(datasetId);
}

export function clearMemoryTileCacheForService(serviceId?: number) {
  if (serviceId === undefined) {
    memTileCache.clear();
    currentMemBytes = 0;
    return;
  }
  serviceCacheGeneration.set(serviceId, getServiceGeneration(serviceId) + 1);
  const prefix = `${serviceId}:`;
  for (const key of Array.from(memTileCache.keys())) {
    if (key.startsWith(prefix)) {
      const entry = memTileCache.get(key);
      if (entry) currentMemBytes = Math.max(0, currentMemBytes - entry.buffer.length);
      memTileCache.delete(key);
    }
  }
}

export async function loadDatasetFeatures(datasetId: number): Promise<ChartFeature[]> {
  const existing = featureCache.get(datasetId);
  if (existing && Date.now() - existing.cachedAt < FEATURE_TTL_MS) {
    featureCache.delete(datasetId);
    featureCache.set(datasetId, existing);
    return existing.features;
  }
  const inflight = inFlightFeatureLoads.get(datasetId);
  if (inflight) return inflight;

  const promise = (async () => {
    const db = await getDb();
    if (!db) return [];
    const rows = await db
      .select()
      .from(chartFeatures)
      .where(eq(chartFeatures.datasetId, datasetId));
    if (featureCache.size >= MAX_CACHED_DATASETS) {
      const oldestKey = featureCache.keys().next().value;
      if (oldestKey !== undefined) featureCache.delete(oldestKey);
    }
    featureCache.set(datasetId, { features: rows, cachedAt: Date.now() });
    return rows;
  })();
  inFlightFeatureLoads.set(datasetId, promise);
  try {
    return await promise;
  } finally {
    inFlightFeatureLoads.delete(datasetId);
  }
}

/**
 * Spatial SQL viewport query pushing BBOX and optional layer filtering to MySQL indexes.
 */
export async function queryDatasetFeaturesInBbox(
  datasetId: number,
  bbox: BBox,
  layerCodes?: string[],
  limit?: number
): Promise<ChartFeature[]> {
  const db = await getDb();
  if (!db) return [];
  const conditions = [
    eq(chartFeatures.datasetId, datasetId),
    lte(chartFeatures.minLon, bbox[2]),
    gte(chartFeatures.maxLon, bbox[0]),
    lte(chartFeatures.minLat, bbox[3]),
    gte(chartFeatures.maxLat, bbox[1]),
  ];
  if (layerCodes && layerCodes.length > 0) {
    conditions.push(inArray(chartFeatures.layerCode, layerCodes));
  }
  const baseQuery = db
    .select()
    .from(chartFeatures)
    .where(and(...conditions));
  return typeof limit === "number" ? baseQuery.limit(limit) : baseQuery;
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

export function computeStyleHash(
  options: S52RenderOptions,
  meta?: { datasetRevision?: string; tileSize?: number }
): string {
  const payload = JSON.stringify({
    p: options.palette,
    sc: options.safetyContour,
    sh: options.shallowContour,
    dc: options.deepContour,
    ss: options.showSoundings,
    sl: options.showLabels,
    sg: options.showGrid,
    l: [...options.enabledLayers].sort(),
    r: RENDERER_VERSION,
    dr: meta?.datasetRevision ?? "1.0",
    ts: meta?.tileSize ?? 256,
  });
  return crypto.createHash("md5").update(payload).digest("hex").slice(0, 16);
}

function setMemTile(key: string, buffer: Buffer, contentType: string) {
  const existing = memTileCache.get(key);
  if (existing) {
    currentMemBytes = Math.max(0, currentMemBytes - existing.buffer.length);
    memTileCache.delete(key);
  }
  while (
    memTileCache.size >= MAX_MEM_TILES ||
    (currentMemBytes + buffer.length > MAX_MEM_BYTES && memTileCache.size > 0)
  ) {
    const oldest = memTileCache.keys().next().value;
    if (!oldest) break;
    const oldEntry = memTileCache.get(oldest);
    if (oldEntry) currentMemBytes = Math.max(0, currentMemBytes - oldEntry.buffer.length);
    memTileCache.delete(oldest);
  }
  memTileCache.set(key, { buffer, contentType });
  currentMemBytes += buffer.length;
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
  const datasetRevision = `${dataset.id}:${dataset.edition}.${dataset.updateNumber}`;
  const styleHash = computeStyleHash(options, {
    datasetRevision,
    tileSize: service.tileSize || 256,
  });
  const memKey = `${service.id}:${scheme}:${styleHash}:${z}:${x}:${y}`;
  const generationAtStart = getServiceGeneration(service.id);

  // 1. Check in-memory true LRU cache (refresh recency on hit)
  const memHit = memTileCache.get(memKey);
  if (memHit) {
    memTileCache.delete(memKey);
    memTileCache.set(memKey, memHit);
    return {
      buffer: memHit.buffer,
      contentType: memHit.contentType,
      cacheHit: true,
      renderMs: Math.max(1, Date.now() - start),
    };
  }

  // Single-flight deduplication for concurrent misses on the exact same tile
  const pending = inFlightTiles.get(memKey);
  if (pending) {
    const shared = await pending;
    return { ...shared, cacheHit: true, renderMs: Math.max(1, Date.now() - start) };
  }

  const work = (async () => {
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
      setMemTile(memKey, nativeTile.buffer, nativeTile.contentType);
      return {
        buffer: nativeTile.buffer,
        contentType: nativeTile.contentType,
        cacheHit: false,
        renderMs: Math.max(1, Date.now() - start),
      };
    }
  }

  // 3b. If dataset is uploaded GeoTIFF with a local raster file, decode & render real pixels
  if (dataset.format === "GeoTIFF" && dataset.localFilePath) {
    const tileBboxForTiff =
      scheme === "EPSG:3857" ? tileXYZToBbox4326(z, x, y) : tile4326ToBbox(z, x, y);
    const tiffPng = renderGeoTiffFileToPng(dataset.localFilePath, {
      bbox4326: tileBboxForTiff,
      width: service.tileSize || 256,
      height: service.tileSize || 256,
      crs: scheme,
      transparent: true,
      options,
    });
    if (tiffPng) {
      setMemTile(memKey, tiffPng, "image/png");
      return {
        buffer: tiffPng,
        contentType: "image/png",
        cacheHit: false,
        renderMs: Math.max(1, Date.now() - start),
      };
    }
  }

  // 4. Render tile dynamically via S-52 Engine (non-blocking worker thread)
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
    // Filter with slight buffer for labels/symbols near tile edges
    const padLon = (tileBbox[2] - tileBbox[0]) * 0.25;
    const padLat = (tileBbox[3] - tileBbox[1]) * 0.25;
    const padded: BBox = [
      tileBbox[0] - padLon,
      tileBbox[1] - padLat,
      tileBbox[2] + padLon,
      tileBbox[3] + padLat,
    ];
    if (dataset.featureCount > 2500) {
      featuresToDraw = await queryDatasetFeaturesInBbox(
        dataset.id,
        padded,
        options.enabledLayers
      );
    } else {
      const allFeatures = await loadDatasetFeatures(dataset.id);
      featuresToDraw = allFeatures.filter(f =>
        bboxesIntersect([f.minLon, f.minLat, f.maxLon, f.maxLat], padded)
      );
    }
  }

  const buffer = await renderChartPngAsync({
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

  const stillCurrent = getServiceGeneration(service.id) === generationAtStart;
  if (stillCurrent) {
    setMemTile(memKey, buffer, "image/png");
  }

  // Persist tiles intersecting the chart footprint into MySQL tile_cache (only if no purge intervened)
  if (persistToDb && stillCurrent && db && bboxesIntersect(tileBbox, dsBbox)) {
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
  })();

  inFlightTiles.set(memKey, work);
  try {
    return await work;
  } finally {
    inFlightTiles.delete(memKey);
  }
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
// Track active and cancelled jobs; also poll DB status across replicas
const cancelledJobs = new Set<number>();
const activeServiceJobs = new Map<number, number>(); // serviceId -> jobId

export function cancelTileJob(jobId: number) {
  cancelledJobs.add(jobId);
}

export function cancelServiceJobs(serviceId: number) {
  const activeJobId = activeServiceJobs.get(serviceId);
  if (activeJobId !== undefined) {
    cancelledJobs.add(activeJobId);
  }
}

export function cancelAllActiveJobs() {
  for (const jobId of Array.from(activeServiceJobs.values())) {
    cancelledJobs.add(jobId);
  }
}

export function isServiceJobActive(serviceId: number): boolean {
  return activeServiceJobs.has(serviceId);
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
      if (job.status === "cancelled" || cancelledJobs.has(jobId)) {
        cancelledJobs.delete(jobId);
        return;
      }

      if (activeServiceJobs.has(job.serviceId)) {
        await db
          .update(tileJobs)
          .set({
            status: "failed",
            errorMessage: "该服务已有正在运行的瓦片构建任务，请等待完成后重试",
            completedAt: new Date(),
          })
          .where(eq(tileJobs.id, jobId));
        return;
      }
      activeServiceJobs.set(job.serviceId, jobId);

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

      const { tiles, totalEstimated, capped } = enumerateTilesForBbox(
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
          errorMessage: capped
            ? `提示：本次估算共 ${totalEstimated} 张瓦片，受单批上限约束仅构建前 ${tiles.length} 张（请缩小缩放级别或分区域增量构建）`
            : null,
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
        if (processed > 0 && processed % 12 === 0) {
          const check = await db
            .select({ status: tileJobs.status })
            .from(tileJobs)
            .where(eq(tileJobs.id, jobId))
            .limit(1);
          if (!check.length || check[0].status === "cancelled") {
            cancelledJobs.delete(jobId);
            await refreshServiceCacheStats(service.id);
            return;
          }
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
    } finally {
      for (const [svcId, activeId] of Array.from(activeServiceJobs.entries())) {
        if (activeId === jobId) activeServiceJobs.delete(svcId);
      }
    }
  });
}
