import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Express, NextFunction, Request, Response } from "express";
import multer from "multer";
import { eq, sql } from "drizzle-orm";
import {
  apiKeys,
  auditLogs,
  chartDatasets,
  chartFeatures,
  gisServices,
  serviceMetrics,
  type ChartDataset,
  type GisService,
} from "../../drizzle/schema";
import type { GisProtocol, S52Palette, S52RenderOptions } from "../../shared/nautical";
import { getDb } from "../db";
import { storagePutPrivate } from "../storage";
import {
  buildTileJson,
  buildTmsResourceXml,
  buildWfsCapabilitiesXml,
  buildWmsCapabilitiesXml,
  buildWmtsCapabilitiesXml,
} from "./ogcXml";
import {
  parseGeoJsonBuffer,
  parseGeoTiffBuffer,
  parseMbtilesBuffer,
  parseS57Buffer,
  type ParsedDatasetResult,
} from "./parsers";
import {
  isS101Iso8211Buffer,
  parseS100ExchangeSetZip,
  parseS100GmlBuffer,
  parseS100Hdf5Buffer,
  parseS101Buffer,
} from "./s100Parser";
import {
  bboxesIntersect,
  lonLatToMercator,
  mercatorToLonLat,
  parseWmsBboxTo4326,
  queryFeaturesAtPoint,
  tmsYToXyzY,
  type BBox,
} from "./projections";
import { renderChartPng, renderChartSvg } from "./s52Renderer";
import {
  buildRenderOptions,
  getOrRenderTile,
  invalidateFeatureCache,
  loadDatasetFeatures,
} from "./tileEngine";

// Sliding window rate limiter in memory (per API key ID)
const rateWindows = new Map<number, { count: number; resetAt: number }>();

function matchDomainPattern(hostname: string, pattern: string): boolean {
  const cleanHost = hostname.toLowerCase();
  const cleanPat = pattern.trim().toLowerCase();
  if (!cleanPat || cleanPat === "*") return true;
  if (cleanPat.startsWith("*.")) {
    const suffix = cleanPat.slice(1); // ".example.com"
    return cleanHost.endsWith(suffix) || cleanHost === cleanPat.slice(2);
  }
  return cleanHost === cleanPat;
}

function getBaseUrl(req: Request): string {
  const proto = (req.headers["x-forwarded-proto"] as string)?.split(",")[0]?.trim() || req.protocol || "http";
  const host = (req.headers["x-forwarded-host"] as string)?.split(",")[0]?.trim() || req.get("host") || "localhost:3000";
  return `${proto}://${host}`;
}

function recordMetric(params: {
  serviceId: number;
  protocol: GisProtocol;
  operation: string;
  statusCode: number;
  latencyMs: number;
  cacheHit: boolean;
  responseBytes: number;
  apiKeyId?: number;
  clientIp?: string;
}) {
  void (async () => {
    try {
      const db = await getDb();
      if (!db) return;
      await db.insert(serviceMetrics).values({
        serviceId: params.serviceId,
        protocol: params.protocol,
        operation: params.operation,
        statusCode: params.statusCode,
        latencyMs: Math.max(1, Math.round(params.latencyMs)),
        cacheHit: params.cacheHit,
        responseBytes: params.responseBytes,
        apiKeyId: params.apiKeyId ?? null,
        clientIp: params.clientIp ?? null,
      });
      await db
        .update(gisServices)
        .set({ totalRequests: sql`${gisServices.totalRequests} + 1` })
        .where(eq(gisServices.id, params.serviceId));
    } catch {
      // Non-critical telemetry failure should never break GIS response
    }
  })();
}

interface ResolvedGisContext {
  service: GisService;
  dataset: ChartDataset;
  apiKeyId?: number;
}

async function resolveAndAuthorizeService(
  req: Request,
  res: Response,
  serviceCode: string,
  protocol: GisProtocol
): Promise<ResolvedGisContext | null> {
  const db = await getDb();
  if (!db) {
    res.status(503).json({ error: "Database unavailable" });
    return null;
  }

  const svcRows = await db
    .select()
    .from(gisServices)
    .where(eq(gisServices.serviceCode, serviceCode))
    .limit(1);

  if (svcRows.length === 0) {
    res.status(404).json({ error: `GIS service '${serviceCode}' not found` });
    return null;
  }
  const service = svcRows[0];

  if (service.status !== "running") {
    res.status(503).json({
      error: `GIS service '${serviceCode}' is currently ${service.status}`,
    });
    return null;
  }

  // Check protocol toggle
  const protoEnabled: Record<GisProtocol, boolean> = {
    WMS: service.enableWms,
    WMTS: service.enableWmts,
    XYZ: service.enableXyz,
    TMS: service.enableTms,
    WFS: service.enableWfs,
    TileJSON: service.enableTileJson,
  };
  if (!protoEnabled[protocol]) {
    res.status(403).json({ error: `Protocol ${protocol} is disabled for service '${serviceCode}'` });
    return null;
  }

  // Extract optional API Key from query or headers
  const rawKey =
    (typeof req.query.api_key === "string" ? req.query.api_key : undefined) ||
    (typeof req.query.API_KEY === "string" ? req.query.API_KEY : undefined) ||
    (req.headers["x-api-key"] as string | undefined) ||
    (req.headers.authorization?.startsWith("Bearer ")
      ? req.headers.authorization.slice(7).trim()
      : undefined);

  let validatedKeyId: number | undefined;

  if (service.accessMode === "private" || rawKey) {
    if (!rawKey) {
      recordMetric({
        serviceId: service.id,
        protocol,
        operation: "AuthDenied",
        statusCode: 401,
        latencyMs: 1,
        cacheHit: false,
        responseBytes: 0,
        clientIp: req.ip,
      });
      res.status(401).json({
        error: "API Key required for private nautical chart service. Pass ?api_key=... or X-API-Key header.",
      });
      return null;
    }

    const keyHash = crypto.createHash("sha256").update(rawKey).digest("hex");
    const keyRows = await db
      .select()
      .from(apiKeys)
      .where(eq(apiKeys.keyHash, keyHash))
      .limit(1);

    if (keyRows.length === 0 || keyRows[0].status !== "active") {
      recordMetric({
        serviceId: service.id,
        protocol,
        operation: "AuthDenied",
        statusCode: 401,
        latencyMs: 1,
        cacheHit: false,
        responseBytes: 0,
        clientIp: req.ip,
      });
      res.status(401).json({ error: "Invalid or revoked API Key" });
      return null;
    }
    const keyRow = keyRows[0];

    if (keyRow.expiresAt && new Date(keyRow.expiresAt).getTime() < Date.now()) {
      res.status(401).json({ error: "API Key has expired" });
      return null;
    }

    if (keyRow.serviceIds.length > 0 && !keyRow.serviceIds.includes(service.id)) {
      res.status(403).json({ error: "API Key is not authorized for this GIS service" });
      return null;
    }

    // Domain whitelist check (Referer or Origin)
    if (keyRow.allowedDomains.length > 0) {
      const originOrReferer =
        (req.headers.origin as string | undefined) ||
        (req.headers.referer as string | undefined);
      if (!originOrReferer) {
        recordMetric({
          serviceId: service.id,
          protocol,
          operation: "DomainDenied",
          statusCode: 403,
          latencyMs: 1,
          cacheHit: false,
          responseBytes: 0,
          apiKeyId: keyRow.id,
          clientIp: req.ip,
        });
        res.status(403).json({
          error: "Origin or Referer header required for domain-restricted API Key",
        });
        return null;
      }
      try {
        const parsedHost = new URL(originOrReferer).hostname;
        const allowed = keyRow.allowedDomains.some(p => matchDomainPattern(parsedHost, p));
        if (!allowed) {
          recordMetric({
            serviceId: service.id,
            protocol,
            operation: "DomainDenied",
            statusCode: 403,
            latencyMs: 1,
            cacheHit: false,
            responseBytes: 0,
            apiKeyId: keyRow.id,
            clientIp: req.ip,
          });
          res.status(403).json({
            error: `Origin domain '${parsedHost}' is not in the API Key whitelist`,
          });
          return null;
        }
      } catch {
        res.status(403).json({ error: "Malformed Origin or Referer header" });
        return null;
      }
    }

    // Rate limiting (sliding 60s window)
    const now = Date.now();
    let bucket = rateWindows.get(keyRow.id);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + 60_000 };
      rateWindows.set(keyRow.id, bucket);
    }
    bucket.count += 1;
    const remaining = Math.max(0, keyRow.rateLimitPerMin - bucket.count);
    res.setHeader("X-RateLimit-Limit", String(keyRow.rateLimitPerMin));
    res.setHeader("X-RateLimit-Remaining", String(remaining));
    if (bucket.count > keyRow.rateLimitPerMin) {
      recordMetric({
        serviceId: service.id,
        protocol,
        operation: "RateLimited",
        statusCode: 429,
        latencyMs: 1,
        cacheHit: false,
        responseBytes: 0,
        apiKeyId: keyRow.id,
        clientIp: req.ip,
      });
      res.status(429).json({
        error: `Rate limit exceeded (${keyRow.rateLimitPerMin} req/min)`,
      });
      return null;
    }

    validatedKeyId = keyRow.id;
    void db
      .update(apiKeys)
      .set({
        requestCount: sql`${apiKeys.requestCount} + 1`,
        lastUsedAt: new Date(),
      })
      .where(eq(apiKeys.id, keyRow.id))
      .catch(() => {});
  }

  const dsRows = await db
    .select()
    .from(chartDatasets)
    .where(eq(chartDatasets.id, service.datasetId))
    .limit(1);
  if (dsRows.length === 0) {
    res.status(404).json({ error: "Backing chart dataset not found" });
    return null;
  }

  return { service, dataset: dsRows[0], apiKeyId: validatedKeyId };
}

function getQueryParam(req: Request, ...names: string[]): string | undefined {
  for (const [k, v] of Object.entries(req.query)) {
    const lk = k.toLowerCase();
    if (names.some(n => n.toLowerCase() === lk)) {
      return typeof v === "string" ? v : Array.isArray(v) ? String(v[0]) : undefined;
    }
  }
  return undefined;
}

function parseStyleOverridesFromQuery(req: Request): Partial<S52RenderOptions> {
  const override: Partial<S52RenderOptions> = {};
  const styleParam = (getQueryParam(req, "styles", "style", "palette") ?? "").toLowerCase();
  if (styleParam === "day" || styleParam === "dusk" || styleParam === "night") {
    override.palette = styleParam as S52Palette;
  }
  const safetyStr = getQueryParam(req, "safety_contour", "safetyContour");
  if (safetyStr && Number.isFinite(Number(safetyStr))) {
    override.safetyContour = Math.max(1, Math.min(50, Number(safetyStr)));
  }
  const shallowStr = getQueryParam(req, "shallow_contour", "shallowContour");
  if (shallowStr && Number.isFinite(Number(shallowStr))) {
    override.shallowContour = Math.max(0.5, Math.min(30, Number(shallowStr)));
  }
  const deepStr = getQueryParam(req, "deep_contour", "deepContour");
  if (deepStr && Number.isFinite(Number(deepStr))) {
    override.deepContour = Math.max(5, Math.min(100, Number(deepStr)));
  }
  const soundingsStr = getQueryParam(req, "soundings", "show_soundings", "showSoundings");
  if (soundingsStr === "true" || soundingsStr === "1") override.showSoundings = true;
  if (soundingsStr === "false" || soundingsStr === "0") override.showSoundings = false;
  const labelsStr = getQueryParam(req, "labels", "show_labels", "showLabels");
  if (labelsStr === "true" || labelsStr === "1") override.showLabels = true;
  if (labelsStr === "false" || labelsStr === "0") override.showLabels = false;
  const gridStr = getQueryParam(req, "grid", "show_grid");
  if (gridStr === "true" || gridStr === "1") override.showGrid = true;
  if (gridStr === "false" || gridStr === "0") override.showGrid = false;

  const layersParam = getQueryParam(req, "layers", "layer");
  if (layersParam) {
    const parts = layersParam
      .split(",")
      .map(s => s.trim())
      .filter(Boolean);
    // Only override enabledLayers if specific S-57 layer codes (not serviceCode itself) are passed
    const s57Candidate = parts.filter(p => /^[A-Z]{5,6}$/.test(p));
    if (s57Candidate.length > 0) {
      override.enabledLayers = s57Candidate;
    }
  }
  return override;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
});

const LOCAL_UPLOAD_DIR = "/tmp/chartpub-uploads";

export function registerGisRoutes(app: Express) {
  // Enable permissive CORS for standard WebGIS clients (Leaflet, OpenLayers, MapLibre, Cesium, QGIS)
  app.use("/api/gis", (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-API-Key");
    res.setHeader(
      "Access-Control-Expose-Headers",
      "X-Tile-Cache, X-Render-Time-Ms, X-RateLimit-Limit, X-RateLimit-Remaining"
    );
    if (_req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });

  // =========================================================================
  // 1. OGC WMS 1.1.1 / 1.3.0 Endpoint
  // =========================================================================
  app.get("/api/gis/wms/:serviceCode", async (req: Request, res: Response) => {
    const start = Date.now();
    const { serviceCode } = req.params;
    const ctx = await resolveAndAuthorizeService(req, res, serviceCode, "WMS");
    if (!ctx) return;

    const { service, dataset, apiKeyId } = ctx;
    const requestType = (getQueryParam(req, "request") ?? "GetCapabilities").toLowerCase();
    const version = getQueryParam(req, "version") ?? "1.3.0";
    const baseUrl = getBaseUrl(req);

    if (requestType === "getcapabilities") {
      const xml = buildWmsCapabilitiesXml(service, dataset, baseUrl, version);
      const buf = Buffer.from(xml, "utf-8");
      res.setHeader("Content-Type", "application/xml; charset=utf-8");
      res.setHeader("X-Render-Time-Ms", String(Date.now() - start));
      res.send(buf);
      recordMetric({
        serviceId: service.id,
        protocol: "WMS",
        operation: "GetCapabilities",
        statusCode: 200,
        latencyMs: Date.now() - start,
        cacheHit: false,
        responseBytes: buf.length,
        apiKeyId,
        clientIp: req.ip,
      });
      return;
    }

    if (requestType === "getmap") {
      const bboxStr = getQueryParam(req, "bbox");
      const crsRaw = (getQueryParam(req, "crs", "srs") ?? "EPSG:3857").toUpperCase();
      const rawW = Number(getQueryParam(req, "width") ?? 512);
      const rawH = Number(getQueryParam(req, "height") ?? 512);
      const width = Number.isFinite(rawW) ? Math.max(64, Math.min(2048, Math.round(rawW))) : 512;
      const height = Number.isFinite(rawH) ? Math.max(64, Math.min(2048, Math.round(rawH))) : 512;
      const format = (getQueryParam(req, "format") ?? "image/png").toLowerCase();
      const transparent = (getQueryParam(req, "transparent") ?? "true").toLowerCase() !== "false";

      let bbox4326: BBox;
      if (bboxStr) {
        const parsed = parseWmsBboxTo4326(bboxStr, crsRaw, version);
        if (!parsed) {
          res.status(400).json({ error: "Invalid WMS BBOX parameter" });
          return;
        }
        bbox4326 = parsed;
      } else {
        bbox4326 = [dataset.bboxMinLon, dataset.bboxMinLat, dataset.bboxMaxLon, dataset.bboxMaxLat];
      }

      const dsBbox: BBox = [
        dataset.bboxMinLon,
        dataset.bboxMinLat,
        dataset.bboxMaxLon,
        dataset.bboxMaxLat,
      ];

      const allFeatures = await loadDatasetFeatures(dataset.id);
      const visibleFeatures = bboxesIntersect(bbox4326, dsBbox)
        ? allFeatures.filter(f =>
            bboxesIntersect([f.minLon, f.minLat, f.maxLon, f.maxLat], bbox4326)
          )
        : [];

      const renderOptions = buildRenderOptions(service, parseStyleOverridesFromQuery(req));
      const crs: "EPSG:3857" | "EPSG:4326" =
        crsRaw === "EPSG:4326" ? "EPSG:4326" : "EPSG:3857";

      if (format.includes("svg")) {
        const svg = renderChartSvg({
          bbox4326,
          width,
          height,
          crs,
          transparent,
          features: visibleFeatures,
          datasetBbox: dsBbox,
          options: renderOptions,
        });
        const buf = Buffer.from(svg, "utf-8");
        res.setHeader("Content-Type", "image/svg+xml; charset=utf-8");
        res.setHeader("X-Tile-Cache", "MISS");
        res.setHeader("X-Render-Time-Ms", String(Date.now() - start));
        res.send(buf);
        recordMetric({
          serviceId: service.id,
          protocol: "WMS",
          operation: "GetMap",
          statusCode: 200,
          latencyMs: Date.now() - start,
          cacheHit: false,
          responseBytes: buf.length,
          apiKeyId,
          clientIp: req.ip,
        });
        return;
      }

      const png = renderChartPng({
        bbox4326,
        width,
        height,
        crs,
        transparent,
        features: visibleFeatures,
        datasetBbox: dsBbox,
        options: renderOptions,
      });

      res.setHeader("Content-Type", "image/png");
      res.setHeader("Cache-Control", "public, max-age=120");
      res.setHeader("X-Tile-Cache", "DYNAMIC");
      res.setHeader("X-Render-Time-Ms", String(Date.now() - start));
      res.send(png);
      recordMetric({
        serviceId: service.id,
        protocol: "WMS",
        operation: "GetMap",
        statusCode: 200,
        latencyMs: Date.now() - start,
        cacheHit: false,
        responseBytes: png.length,
        apiKeyId,
        clientIp: req.ip,
      });
      return;
    }

    if (requestType === "getfeatureinfo") {
      const bboxStr = getQueryParam(req, "bbox");
      const crsRaw = (getQueryParam(req, "crs", "srs") ?? "EPSG:4326").toUpperCase();
      const width = Math.max(1, Number(getQueryParam(req, "width") ?? 256));
      const height = Math.max(1, Number(getQueryParam(req, "height") ?? 256));
      const px = Number(getQueryParam(req, "i", "x") ?? width / 2);
      const py = Number(getQueryParam(req, "j", "y") ?? height / 2);
      const infoFormat = (getQueryParam(req, "info_format") ?? "application/json").toLowerCase();

      const bbox4326: BBox = bboxStr
        ? parseWmsBboxTo4326(bboxStr, crsRaw, version) ?? [
            dataset.bboxMinLon,
            dataset.bboxMinLat,
            dataset.bboxMaxLon,
            dataset.bboxMaxLat,
          ]
        : [dataset.bboxMinLon, dataset.bboxMinLat, dataset.bboxMaxLon, dataset.bboxMaxLat];

      // Convert pixel (i,j) to geographic (lon, lat)
      let lon: number;
      let lat: number;
      if (crsRaw === "EPSG:3857" || crsRaw === "EPSG:900913") {
        const [minMx, minMy] = lonLatToMercator(bbox4326[0], bbox4326[1]);
        const [maxMx, maxMy] = lonLatToMercator(bbox4326[2], bbox4326[3]);
        const mx = minMx + (px / width) * (maxMx - minMx);
        const my = maxMy - (py / height) * (maxMy - minMy);
        [lon, lat] = mercatorToLonLat(mx, my);
      } else {
        lon = bbox4326[0] + (px / width) * (bbox4326[2] - bbox4326[0]);
        lat = bbox4326[3] - (py / height) * (bbox4326[3] - bbox4326[1]);
      }
      const degPerPx = Math.max(
        (bbox4326[2] - bbox4326[0]) / width,
        (bbox4326[3] - bbox4326[1]) / height
      );
      const toleranceDeg = Math.max(0.008, degPerPx * 14);

      const allFeatures = await loadDatasetFeatures(dataset.id);
      const queryLayersParam = getQueryParam(req, "query_layers", "layers");
      let candidateFeatures = allFeatures;
      if (queryLayersParam) {
        const wanted = queryLayersParam
          .split(",")
          .map(s => s.trim().toUpperCase())
          .filter(p => /^[A-Z]{5,6}$/.test(p));
        if (wanted.length > 0) {
          const wantedSet = new Set(wanted);
          candidateFeatures = allFeatures.filter(f => wantedSet.has(f.layerCode.toUpperCase()));
        }
      }
      const hits = queryFeaturesAtPoint(candidateFeatures, lon, lat, toleranceDeg);

      const payload = {
        type: "FeatureCollection",
        queryPoint: { lon: Number(lon.toFixed(6)), lat: Number(lat.toFixed(6)) },
        serviceCode: service.serviceCode,
        datasetCode: dataset.code,
        totalFeatures: hits.length,
        features: hits.map(h => ({
          type: "Feature",
          id: h.featureUid,
          layer: h.layerCode,
          name: h.name,
          geometry: h.geometry,
          properties: h.properties,
        })),
      };

      let outBuf: Buffer;
      if (infoFormat.includes("html")) {
        const rows = hits
          .map(
            h =>
              `<tr><td>${h.layerCode}</td><td>${h.name ?? h.featureUid}</td><td><code>${JSON.stringify(h.properties)}</code></td></tr>`
          )
          .join("");
        const html = `<!doctype html><html><body><h3>WMS GetFeatureInfo (${service.serviceCode})</h3><p>Point: ${lon.toFixed(5)}, ${lat.toFixed(5)}</p><table border="1" cellpadding="6"><thead><tr><th>OBJL</th><th>Name</th><th>Attributes</th></tr></thead><tbody>${rows || '<tr><td colspan="3">No features found</td></tr>'}</tbody></table></body></html>`;
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        outBuf = Buffer.from(html, "utf-8");
      } else if (infoFormat.includes("plain")) {
        const txt = hits
          .map(h => `[${h.layerCode}] ${h.name}: ${JSON.stringify(h.properties)}`)
          .join("\n");
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        outBuf = Buffer.from(txt || "No features at queried location", "utf-8");
      } else {
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        outBuf = Buffer.from(JSON.stringify(payload, null, 2), "utf-8");
      }

      res.setHeader("X-Render-Time-Ms", String(Date.now() - start));
      res.send(outBuf);
      recordMetric({
        serviceId: service.id,
        protocol: "WMS",
        operation: "GetFeatureInfo",
        statusCode: 200,
        latencyMs: Date.now() - start,
        cacheHit: false,
        responseBytes: outBuf.length,
        apiKeyId,
        clientIp: req.ip,
      });
      return;
    }

    res.status(400).json({ error: `Unsupported WMS REQUEST '${requestType}'` });
  });

  // =========================================================================
  // 2. OGC WMTS 1.0.0 KVP Endpoint (GetCapabilities + GetTile)
  // =========================================================================
  app.get("/api/gis/wmts/:serviceCode", async (req: Request, res: Response) => {
    const start = Date.now();
    const { serviceCode } = req.params;
    const ctx = await resolveAndAuthorizeService(req, res, serviceCode, "WMTS");
    if (!ctx) return;
    const { service, dataset, apiKeyId } = ctx;
    const requestType = (getQueryParam(req, "request") ?? "GetCapabilities").toLowerCase();

    if (requestType === "getcapabilities") {
      const xml = buildWmtsCapabilitiesXml(service, dataset, getBaseUrl(req));
      const buf = Buffer.from(xml, "utf-8");
      res.setHeader("Content-Type", "application/xml; charset=utf-8");
      res.setHeader("X-Render-Time-Ms", String(Date.now() - start));
      res.send(buf);
      recordMetric({
        serviceId: service.id,
        protocol: "WMTS",
        operation: "GetCapabilities",
        statusCode: 200,
        latencyMs: Date.now() - start,
        cacheHit: false,
        responseBytes: buf.length,
        apiKeyId,
        clientIp: req.ip,
      });
      return;
    }

    if (requestType === "gettile") {
      const tms = (getQueryParam(req, "tilematrixset") ?? "WebMercatorQuad").toLowerCase();
      const scheme: "EPSG:3857" | "EPSG:4326" =
        tms.includes("4326") || tms.includes("crs84") ? "EPSG:4326" : "EPSG:3857";
      const zRaw = getQueryParam(req, "tilematrix") ?? "8";
      const z = Number(zRaw.includes(":") ? zRaw.split(":").pop() : zRaw);
      const y = Number(getQueryParam(req, "tilerow") ?? "0");
      const x = Number(getQueryParam(req, "tilecol") ?? "0");

      const maxCol = scheme === "EPSG:4326" ? Math.pow(2, z + 1) : Math.pow(2, z);
      const maxRow = Math.pow(2, z);
      if (
        !Number.isInteger(z) ||
        !Number.isInteger(x) ||
        !Number.isInteger(y) ||
        z < 0 ||
        z > 18 ||
        x < 0 ||
        y < 0 ||
        x >= maxCol ||
        y >= maxRow
      ) {
        res.status(400).json({ error: "Invalid TileMatrix/TileRow/TileCol" });
        return;
      }

      const tile = await getOrRenderTile({
        service,
        dataset,
        scheme,
        z,
        x,
        y,
        styleOverride: parseStyleOverridesFromQuery(req),
      });

      res.setHeader("Content-Type", tile.contentType);
      res.setHeader("Cache-Control", "public, max-age=300");
      res.setHeader("X-Tile-Cache", tile.cacheHit ? "HIT" : "MISS");
      res.setHeader("X-Render-Time-Ms", String(tile.renderMs));
      res.send(tile.buffer);
      recordMetric({
        serviceId: service.id,
        protocol: "WMTS",
        operation: "GetTile",
        statusCode: 200,
        latencyMs: tile.renderMs,
        cacheHit: tile.cacheHit,
        responseBytes: tile.buffer.length,
        apiKeyId,
        clientIp: req.ip,
      });
      return;
    }

    res.status(400).json({ error: `Unsupported WMTS REQUEST '${requestType}'` });
  });

  // =========================================================================
  // 3. OGC WMTS 1.0.0 RESTful Endpoint: /:serviceCode/:tileMatrixSet/:z/:row/:col.png
  // =========================================================================
  app.get(
    "/api/gis/wmts/:serviceCode/:tileMatrixSet/:z/:row/:col.:ext",
    async (req: Request, res: Response) => {
      const { serviceCode, tileMatrixSet, z: zStr, row: yStr, col: xStr } = req.params;
      const ctx = await resolveAndAuthorizeService(req, res, serviceCode, "WMTS");
      if (!ctx) return;
      const { service, dataset, apiKeyId } = ctx;

      const z = Number(zStr);
      const y = Number(yStr);
      const x = Number(xStr);
      const scheme: "EPSG:3857" | "EPSG:4326" =
        tileMatrixSet.toLowerCase().includes("4326") ||
        tileMatrixSet.toLowerCase().includes("crs84")
          ? "EPSG:4326"
          : "EPSG:3857";
      const maxCol = scheme === "EPSG:4326" ? Math.pow(2, z + 1) : Math.pow(2, z);
      const maxRow = Math.pow(2, z);
      if (
        !Number.isInteger(z) ||
        !Number.isInteger(x) ||
        !Number.isInteger(y) ||
        z < 0 ||
        z > 18 ||
        x < 0 ||
        y < 0 ||
        x >= maxCol ||
        y >= maxRow
      ) {
        res.status(400).json({ error: "Invalid WMTS RESTful coordinates" });
        return;
      }

      const tile = await getOrRenderTile({
        service,
        dataset,
        scheme,
        z,
        x,
        y,
        styleOverride: parseStyleOverridesFromQuery(req),
      });

      res.setHeader("Content-Type", tile.contentType);
      res.setHeader("Cache-Control", "public, max-age=300");
      res.setHeader("X-Tile-Cache", tile.cacheHit ? "HIT" : "MISS");
      res.setHeader("X-Render-Time-Ms", String(tile.renderMs));
      res.send(tile.buffer);
      recordMetric({
        serviceId: service.id,
        protocol: "WMTS",
        operation: "GetTileREST",
        statusCode: 200,
        latencyMs: tile.renderMs,
        cacheHit: tile.cacheHit,
        responseBytes: tile.buffer.length,
        apiKeyId,
        clientIp: req.ip,
      });
    }
  );

  // =========================================================================
  // 4. XYZ Tile Pyramid Endpoint: /:serviceCode/:z/:x/:y.png
  // =========================================================================
  app.get("/api/gis/xyz/:serviceCode/:z/:x/:y.:ext", async (req: Request, res: Response) => {
    const { serviceCode, z: zStr, x: xStr, y: yStr } = req.params;
    const ctx = await resolveAndAuthorizeService(req, res, serviceCode, "XYZ");
    if (!ctx) return;
    const { service, dataset, apiKeyId } = ctx;

    const z = Number(zStr);
    const x = Number(xStr);
    const y = Number(yStr);
    const maxTiles = Math.pow(2, z);
    if (
      !Number.isInteger(z) ||
      !Number.isInteger(x) ||
      !Number.isInteger(y) ||
      z < 0 ||
      z > 18 ||
      x < 0 ||
      y < 0 ||
      x >= maxTiles ||
      y >= maxTiles
    ) {
      res.status(400).json({ error: "Invalid XYZ tile coordinates" });
      return;
    }

    const tile = await getOrRenderTile({
      service,
      dataset,
      scheme: "EPSG:3857",
      z,
      x,
      y,
      styleOverride: parseStyleOverridesFromQuery(req),
    });

    res.setHeader("Content-Type", tile.contentType);
    res.setHeader("Cache-Control", "public, max-age=300");
    res.setHeader("X-Tile-Cache", tile.cacheHit ? "HIT" : "MISS");
    res.setHeader("X-Render-Time-Ms", String(tile.renderMs));
    res.send(tile.buffer);
    recordMetric({
      serviceId: service.id,
      protocol: "XYZ",
      operation: "GetTile",
      statusCode: 200,
      latencyMs: tile.renderMs,
      cacheHit: tile.cacheHit,
      responseBytes: tile.buffer.length,
      apiKeyId,
      clientIp: req.ip,
    });
  });

  // =========================================================================
  // 5. OSGeo TMS Resource XML & Tile Endpoint (Bottom-Left Y Flipped)
  // =========================================================================
  app.get("/api/gis/tms/:serviceCode/tilemapresource.xml", async (req: Request, res: Response) => {
    const start = Date.now();
    const ctx = await resolveAndAuthorizeService(req, res, req.params.serviceCode, "TMS");
    if (!ctx) return;
    const xml = buildTmsResourceXml(ctx.service, ctx.dataset, getBaseUrl(req));
    const buf = Buffer.from(xml, "utf-8");
    res.setHeader("Content-Type", "application/xml; charset=utf-8");
    res.send(buf);
    recordMetric({
      serviceId: ctx.service.id,
      protocol: "TMS",
      operation: "GetResource",
      statusCode: 200,
      latencyMs: Date.now() - start,
      cacheHit: false,
      responseBytes: buf.length,
      apiKeyId: ctx.apiKeyId,
      clientIp: req.ip,
    });
  });

  app.get("/api/gis/tms/:serviceCode/:z/:x/:y.:ext", async (req: Request, res: Response) => {
    const { serviceCode, z: zStr, x: xStr, y: tmsYStr } = req.params;
    const ctx = await resolveAndAuthorizeService(req, res, serviceCode, "TMS");
    if (!ctx) return;
    const { service, dataset, apiKeyId } = ctx;

    const z = Number(zStr);
    const x = Number(xStr);
    const tmsY = Number(tmsYStr);
    const maxTiles = Math.pow(2, z);
    if (
      !Number.isInteger(z) ||
      !Number.isInteger(x) ||
      !Number.isInteger(tmsY) ||
      z < 0 ||
      z > 18 ||
      x < 0 ||
      tmsY < 0 ||
      x >= maxTiles ||
      tmsY >= maxTiles
    ) {
      res.status(400).json({ error: "Invalid TMS tile coordinates" });
      return;
    }

    const xyzY = tmsYToXyzY(z, tmsY);
    const tile = await getOrRenderTile({
      service,
      dataset,
      scheme: "EPSG:3857",
      z,
      x,
      y: xyzY,
      styleOverride: parseStyleOverridesFromQuery(req),
    });

    res.setHeader("Content-Type", tile.contentType);
    res.setHeader("Cache-Control", "public, max-age=300");
    res.setHeader("X-Tile-Cache", tile.cacheHit ? "HIT" : "MISS");
    res.setHeader("X-Render-Time-Ms", String(tile.renderMs));
    res.send(tile.buffer);
    recordMetric({
      serviceId: service.id,
      protocol: "TMS",
      operation: "GetTile",
      statusCode: 200,
      latencyMs: tile.renderMs,
      cacheHit: tile.cacheHit,
      responseBytes: tile.buffer.length,
      apiKeyId,
      clientIp: req.ip,
    });
  });

  // =========================================================================
  // 6. TileJSON 3.0.0 Endpoint
  // =========================================================================
  app.get("/api/gis/tilejson/:serviceCode.json", async (req: Request, res: Response) => {
    const start = Date.now();
    const ctx = await resolveAndAuthorizeService(req, res, req.params.serviceCode, "TileJSON");
    if (!ctx) return;
    const reqApiKey =
      (req.query.api_key as string | undefined) ||
      (req.query.apikey as string | undefined) ||
      (req.headers["x-api-key"] as string | undefined);
    const doc = buildTileJson(ctx.service, ctx.dataset, getBaseUrl(req), reqApiKey);
    const buf = Buffer.from(JSON.stringify(doc, null, 2), "utf-8");
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.send(buf);
    recordMetric({
      serviceId: ctx.service.id,
      protocol: "TileJSON",
      operation: "GetMetadata",
      statusCode: 200,
      latencyMs: Date.now() - start,
      cacheHit: false,
      responseBytes: buf.length,
      apiKeyId: ctx.apiKeyId,
      clientIp: req.ip,
    });
  });

  // =========================================================================
  // 7. OGC WFS 2.0.0 & Direct GeoJSON Vector Service
  // =========================================================================
  const handleVectorRequest = async (req: Request, res: Response, forceGeoJson: boolean) => {
    const start = Date.now();
    const ctx = await resolveAndAuthorizeService(req, res, req.params.serviceCode, "WFS");
    if (!ctx) return;
    const { service, dataset, apiKeyId } = ctx;

    const reqType = forceGeoJson
      ? "getfeature"
      : (getQueryParam(req, "request") ?? "GetFeature").toLowerCase();

    if (reqType === "getcapabilities") {
      const xml = buildWfsCapabilitiesXml(service, dataset, getBaseUrl(req));
      const buf = Buffer.from(xml, "utf-8");
      res.setHeader("Content-Type", "application/xml; charset=utf-8");
      res.send(buf);
      recordMetric({
        serviceId: service.id,
        protocol: "WFS",
        operation: "GetCapabilities",
        statusCode: 200,
        latencyMs: Date.now() - start,
        cacheHit: false,
        responseBytes: buf.length,
        apiKeyId,
        clientIp: req.ip,
      });
      return;
    }

    if (reqType === "describefeaturetype") {
      const xsd = `<?xml version="1.0" encoding="UTF-8"?>
<xsd:schema xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:gml="http://www.opengis.net/gml/3.2" elementFormDefault="qualified">
  <xsd:complexType name="NauticalFeatureType">
    <xsd:sequence>
      <xsd:element name="layerCode" type="xsd:string"/>
      <xsd:element name="name" type="xsd:string" minOccurs="0"/>
      <xsd:element name="geometry" type="gml:GeometryPropertyType"/>
    </xsd:sequence>
  </xsd:complexType>
</xsd:schema>`;
      const buf = Buffer.from(xsd, "utf-8");
      res.setHeader("Content-Type", "application/xml; charset=utf-8");
      res.send(buf);
      return;
    }

    const bboxStr = getQueryParam(req, "bbox");
    const typeNames = getQueryParam(req, "typenames", "typename", "layers");
    const limit = Math.max(
      1,
      Math.min(2000, Number(getQueryParam(req, "count", "maxfeatures", "limit") ?? 500))
    );

    const allFeatures = await loadDatasetFeatures(dataset.id);
    let filtered = allFeatures;

    if (typeNames) {
      const wanted = new Set(
        typeNames
          .split(",")
          .map(s => s.trim().split(":").pop()?.toUpperCase())
          .filter(Boolean)
      );
      if (wanted.size > 0 && !wanted.has(service.serviceCode.toUpperCase())) {
        filtered = filtered.filter(f => wanted.has(f.layerCode.toUpperCase()));
      }
    }

    if (bboxStr) {
      const parsedBbox = parseWmsBboxTo4326(bboxStr, "EPSG:4326", "1.1.1");
      if (parsedBbox) {
        filtered = filtered.filter(f =>
          bboxesIntersect([f.minLon, f.minLat, f.maxLon, f.maxLat], parsedBbox)
        );
      }
    }

    const sliced = filtered.slice(0, limit);
    const fc = {
      type: "FeatureCollection",
      numberMatched: filtered.length,
      numberReturned: sliced.length,
      crs: { type: "name", properties: { name: "urn:ogc:def:crs:EPSG::4326" } },
      features: sliced.map(f => ({
        type: "Feature",
        id: f.featureUid,
        geometry: f.geometry,
        properties: {
          layerCode: f.layerCode,
          name: f.name,
          ...f.properties,
        },
      })),
    };

    const buf = Buffer.from(JSON.stringify(fc), "utf-8");
    res.setHeader("Content-Type", "application/geo+json; charset=utf-8");
    res.setHeader("X-Render-Time-Ms", String(Date.now() - start));
    res.send(buf);
    recordMetric({
      serviceId: service.id,
      protocol: "WFS",
      operation: forceGeoJson ? "GeoJSON" : "GetFeature",
      statusCode: 200,
      latencyMs: Date.now() - start,
      cacheHit: false,
      responseBytes: buf.length,
      apiKeyId,
      clientIp: req.ip,
    });
  };

  app.get("/api/gis/wfs/:serviceCode", (req, res) => void handleVectorRequest(req, res, false));
  app.get("/api/gis/geojson/:serviceCode", (req, res) => void handleVectorRequest(req, res, true));

  // =========================================================================
  // 8. Multipart Nautical Chart Dataset File Upload & Auto-Parser Endpoint
  // =========================================================================
  app.post("/api/datasets/upload", upload.single("file"), async (req: Request, res: Response) => {
    try {
      const file = req.file;
      if (!file) {
        res.status(400).json({
          error: "请上传海图数据文件 (.000, .s101, .h5, .gml, .zip S-100交换集, .tif, .mbtiles, .geojson)",
        });
        return;
      }

      const filename = Buffer.from(file.originalname, "latin1").toString("utf8");
      const ext = path.extname(filename).toLowerCase();
      let parsed: ParsedDatasetResult;

      if (ext === ".geojson" || ext === ".json") {
        parsed = parseGeoJsonBuffer(file.buffer, filename);
      } else if (ext === ".h5" || ext === ".hdf5") {
        parsed = await parseS100Hdf5Buffer(file.buffer, filename);
      } else if (ext === ".gml" || ext === ".xml") {
        parsed = parseS100GmlBuffer(file.buffer, filename);
      } else if (ext === ".zip") {
        parsed = await parseS100ExchangeSetZip(file.buffer, filename);
      } else if (ext === ".s101") {
        parsed = parseS101Buffer(file.buffer, filename);
      } else if (ext === ".000" || ext === ".s57" || ext === ".enc") {
        parsed = isS101Iso8211Buffer(file.buffer, filename)
          ? parseS101Buffer(file.buffer, filename)
          : parseS57Buffer(file.buffer, filename);
      } else if (ext === ".tif" || ext === ".tiff") {
        parsed = parseGeoTiffBuffer(file.buffer, filename);
      } else if (ext === ".mbtiles") {
        parsed = await parseMbtilesBuffer(file.buffer, filename);
      } else {
        res.status(400).json({
          error: `不支持的文件格式 '${ext}'。支持格式：IHO S-100 交换集 (.zip)、S-101 (.000/.s101)、S-102/S-104/S-111 HDF5 (.h5)、S-122/S-124 GML (.gml/.xml)、S-57 (.000)、GeoTIFF (.tif)、MBTiles (.mbtiles)、GeoJSON (.geojson)`,
        });
        return;
      }

      // Allow user overrides from multipart form fields
      const customCode = typeof req.body.code === "string" && req.body.code.trim() ? req.body.code.trim().toUpperCase() : parsed.code;
      const customName = typeof req.body.name === "string" && req.body.name.trim() ? req.body.name.trim() : parsed.name;
      const customDesc = typeof req.body.description === "string" && req.body.description.trim() ? req.body.description.trim() : parsed.description;
      const customAgency = typeof req.body.agency === "string" && req.body.agency.trim() ? req.body.agency.trim() : parsed.agency;

      // Save raw file to Manus private storage when configured
      let storageKey: string | null = null;
      try {
        const safeAscii = `charts/${customCode.replace(/[^A-Za-z0-9_-]/g, "")}${ext}`;
        const stored = await storagePutPrivate(safeAscii, file.buffer, file.mimetype || "application/octet-stream");
        storageKey = stored.key;
      } catch {
        // Storage optional in local offline mode
      }

      // Also keep MBTiles locally for fast direct tile reading
      let localFilePath: string | null = null;
      if (parsed.format === "MBTiles") {
        fs.mkdirSync(LOCAL_UPLOAD_DIR, { recursive: true });
        localFilePath = path.join(LOCAL_UPLOAD_DIR, `${customCode}_${Date.now()}.mbtiles`);
        fs.writeFileSync(localFilePath, file.buffer);
      }

      const db = await getDb();
      if (!db) {
        res.status(503).json({ error: "Database unavailable" });
        return;
      }

      // Ensure unique code
      let finalCode = customCode;
      const existing = await db
        .select()
        .from(chartDatasets)
        .where(eq(chartDatasets.code, finalCode))
        .limit(1);
      if (existing.length > 0) {
        finalCode = `${customCode}_${Date.now().toString().slice(-4)}`;
      }

      const [insertRes] = await db.insert(chartDatasets).values({
        code: finalCode,
        name: customName,
        description: customDesc,
        format: parsed.format,
        scaleBand: parsed.scaleBand,
        compilationScale: parsed.compilationScale,
        crs: parsed.crs,
        bboxMinLon: parsed.bbox[0],
        bboxMinLat: parsed.bbox[1],
        bboxMaxLon: parsed.bbox[2],
        bboxMaxLat: parsed.bbox[3],
        minZoom: parsed.minZoom,
        maxZoom: parsed.maxZoom,
        version: parsed.version,
        edition: parsed.edition,
        updateNumber: parsed.updateNumber,
        fileSizeBytes: file.size,
        featureCount: parsed.features.length,
        layerSummary: parsed.layerSummary,
        s100Meta: parsed.s100Meta ?? null,
        storageKey,
        localFilePath,
        status: "ready",
        agency: customAgency,
      });

      const datasetId = Number(insertRes.insertId);
      if (parsed.features.length > 0) {
        // Insert in chunks of 100
        for (let i = 0; i < parsed.features.length; i += 100) {
          const chunk = parsed.features.slice(i, i + 100);
          await db.insert(chartFeatures).values(
            chunk.map(ft => ({
              datasetId,
              layerCode: ft.layerCode,
              featureUid: ft.featureUid,
              name: ft.name,
              geometryType: ft.geometryType,
              geometry: ft.geometry,
              properties: ft.properties,
              minLon: ft.minLon,
              minLat: ft.minLat,
              maxLon: ft.maxLon,
              maxLat: ft.maxLat,
            }))
          );
        }
      }
      invalidateFeatureCache(datasetId);

      await db.insert(auditLogs).values({
        actor: "海图数据管理员",
        action: "DATASET_UPLOAD",
        targetType: "dataset",
        targetName: `${finalCode} · ${customName}`,
        details: `上传解析 ${parsed.format} 文件 (${filename})，包含 ${parsed.features.length} 个要素。${parsed.parsedNotes.join("；")}`,
      });

      const [created] = await db
        .select()
        .from(chartDatasets)
        .where(eq(chartDatasets.id, datasetId))
        .limit(1);

      res.status(201).json({
        dataset: created,
        parsedNotes: parsed.parsedNotes,
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "海图文件解析失败",
      });
    }
  });
}
