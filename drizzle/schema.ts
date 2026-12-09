import {
  bigint,
  boolean,
  double,
  index,
  int,
  json,
  mediumtext,
  mysqlEnum,
  mysqlTable,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/mysql-core";
import type { S100CatalogMetadata } from "../shared/nautical";

/**
 * Core user table backing auth flow.
 */
export const users = mysqlTable("users", {
  id: int("id").autoincrement().primaryKey(),
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  role: mysqlEnum("role", ["user", "admin"]).default("user").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
});

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

/**
 * Nautical chart datasets (S-57 ENC, GeoTIFF, MBTiles, GeoJSON)
 */
export const chartDatasets = mysqlTable("chart_datasets", {
  id: int("id").autoincrement().primaryKey(),
  code: varchar("code", { length: 64 }).notNull().unique(),
  name: varchar("name", { length: 255 }).notNull(),
  description: text("description"),
  format: mysqlEnum("format", [
    "S-57",
    "S-100",
    "S-101",
    "S-102",
    "S-104",
    "S-111",
    "S-122",
    "S-124",
    "GeoTIFF",
    "MBTiles",
    "GeoJSON",
  ]).notNull(),
  scaleBand: mysqlEnum("scaleBand", [
    "overview",
    "general",
    "coastal",
    "approach",
    "harbour",
    "berthing",
  ])
    .default("approach")
    .notNull(),
  compilationScale: int("compilationScale").default(50000).notNull(),
  crs: varchar("crs", { length: 32 }).default("EPSG:4326").notNull(),
  bboxMinLon: double("bboxMinLon").notNull(),
  bboxMinLat: double("bboxMinLat").notNull(),
  bboxMaxLon: double("bboxMaxLon").notNull(),
  bboxMaxLat: double("bboxMaxLat").notNull(),
  minZoom: int("minZoom").default(5).notNull(),
  maxZoom: int("maxZoom").default(16).notNull(),
  version: varchar("version", { length: 32 }).default("1.0.0").notNull(),
  edition: int("edition").default(1).notNull(),
  updateNumber: int("updateNumber").default(0).notNull(),
  fileSizeBytes: bigint("fileSizeBytes", { mode: "number" }).default(0).notNull(),
  featureCount: int("featureCount").default(0).notNull(),
  layerSummary: json("layerSummary").$type<Record<string, number>>().notNull(),
  s100Meta: json("s100Meta").$type<S100CatalogMetadata | null>(),
  storageKey: varchar("storageKey", { length: 512 }),
  localFilePath: varchar("localFilePath", { length: 512 }),
  status: mysqlEnum("status", ["ready", "processing", "error", "archived"])
    .default("ready")
    .notNull(),
  agency: varchar("agency", { length: 128 }).default("中国海事局 (CNMSA)").notNull(),
  createdBy: int("createdBy"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type ChartDataset = typeof chartDatasets.$inferSelect;
export type InsertChartDataset = typeof chartDatasets.$inferInsert;

/**
 * Spatial vector features extracted from nautical charts (S-57 OBJL compliant)
 */
export const chartFeatures = mysqlTable(
  "chart_features",
  {
    id: int("id").autoincrement().primaryKey(),
    datasetId: int("datasetId").notNull(),
    layerCode: varchar("layerCode", { length: 32 }).notNull(),
    featureUid: varchar("featureUid", { length: 64 }).notNull(),
    name: varchar("name", { length: 255 }),
    geometryType: mysqlEnum("geometryType", [
      "Point",
      "LineString",
      "Polygon",
      "MultiPolygon",
    ]).notNull(),
    geometry: json("geometry").$type<{
      type: "Point" | "LineString" | "Polygon" | "MultiPolygon";
      coordinates: unknown;
    }>().notNull(),
    properties: json("properties").$type<Record<string, unknown>>().notNull(),
    minLon: double("minLon").notNull(),
    minLat: double("minLat").notNull(),
    maxLon: double("maxLon").notNull(),
    maxLat: double("maxLat").notNull(),
  },
  table => [
    index("idx_chart_features_dataset_layer").on(table.datasetId, table.layerCode),
    index("idx_chart_features_bbox").on(
      table.datasetId,
      table.minLon,
      table.maxLon,
      table.minLat,
      table.maxLat
    ),
  ]
);

export type ChartFeature = typeof chartFeatures.$inferSelect;
export type InsertChartFeature = typeof chartFeatures.$inferInsert;

/**
 * Published OGC WebGIS Services (WMS, WMTS, XYZ, TMS, WFS, TileJSON)
 */
export const gisServices = mysqlTable("gis_services", {
  id: int("id").autoincrement().primaryKey(),
  datasetId: int("datasetId").notNull(),
  serviceCode: varchar("serviceCode", { length: 64 }).notNull().unique(),
  title: varchar("title", { length: 255 }).notNull(),
  abstract: text("abstract"),
  status: mysqlEnum("status", ["running", "stopped", "maintenance"])
    .default("running")
    .notNull(),
  accessMode: mysqlEnum("accessMode", ["public", "private"]).default("public").notNull(),
  enableWms: boolean("enableWms").default(true).notNull(),
  enableWmts: boolean("enableWmts").default(true).notNull(),
  enableXyz: boolean("enableXyz").default(true).notNull(),
  enableTms: boolean("enableTms").default(true).notNull(),
  enableWfs: boolean("enableWfs").default(true).notNull(),
  enableTileJson: boolean("enableTileJson").default(true).notNull(),
  supportedCrs: json("supportedCrs").$type<string[]>().notNull(),
  minZoom: int("minZoom").default(5).notNull(),
  maxZoom: int("maxZoom").default(16).notNull(),
  tileSize: int("tileSize").default(256).notNull(),
  tileFormat: mysqlEnum("tileFormat", ["png", "webp"]).default("png").notNull(),
  s52Palette: mysqlEnum("s52Palette", ["day", "dusk", "night"]).default("day").notNull(),
  safetyContour: double("safetyContour").default(10).notNull(),
  shallowContour: double("shallowContour").default(5).notNull(),
  deepContour: double("deepContour").default(20).notNull(),
  showSoundings: boolean("showSoundings").default(true).notNull(),
  showLabels: boolean("showLabels").default(true).notNull(),
  showGrid: boolean("showGrid").default(false).notNull(),
  enabledLayers: json("enabledLayers").$type<string[]>().notNull(),
  cachedTileCount: int("cachedTileCount").default(0).notNull(),
  cacheSizeBytes: bigint("cacheSizeBytes", { mode: "number" }).default(0).notNull(),
  totalRequests: bigint("totalRequests", { mode: "number" }).default(0).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, table => [
  index("idx_gis_services_dataset").on(table.datasetId),
]);

export type GisService = typeof gisServices.$inferSelect;
export type InsertGisService = typeof gisServices.$inferInsert;

/**
 * Persistent tile pyramid cache entries
 */
export const tileCache = mysqlTable(
  "tile_cache",
  {
    id: int("id").autoincrement().primaryKey(),
    serviceId: int("serviceId").notNull(),
    scheme: varchar("scheme", { length: 16 }).default("EPSG:3857").notNull(),
    styleHash: varchar("styleHash", { length: 32 }).notNull(),
    z: int("z").notNull(),
    x: int("x").notNull(),
    y: int("y").notNull(),
    contentType: varchar("contentType", { length: 32 }).default("image/png").notNull(),
    sizeBytes: int("sizeBytes").notNull(),
    dataBase64: mediumtext("dataBase64").notNull(),
    hitCount: int("hitCount").default(0).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    uniqueIndex("uniq_tile_cache_key").on(
      table.serviceId,
      table.scheme,
      table.styleHash,
      table.z,
      table.x,
      table.y
    ),
    index("idx_tile_cache_service_z").on(table.serviceId, table.z),
  ]
);

export type TileCacheRow = typeof tileCache.$inferSelect;

/**
 * Asynchronous tile pyramid seeding / rebuild jobs
 */
export const tileJobs = mysqlTable(
  "tile_jobs",
  {
    id: int("id").autoincrement().primaryKey(),
    serviceId: int("serviceId").notNull(),
    jobType: mysqlEnum("jobType", ["full", "incremental", "purge"])
      .default("full")
      .notNull(),
    scheme: mysqlEnum("scheme", ["EPSG:3857", "EPSG:4326"])
      .default("EPSG:3857")
      .notNull(),
    minZoom: int("minZoom").notNull(),
    maxZoom: int("maxZoom").notNull(),
    bbox: json("bbox").$type<[number, number, number, number] | null>(),
    status: mysqlEnum("status", [
      "queued",
      "running",
      "completed",
      "failed",
      "cancelled",
    ])
      .default("queued")
      .notNull(),
    totalTiles: int("totalTiles").default(0).notNull(),
    processedTiles: int("processedTiles").default(0).notNull(),
    generatedBytes: bigint("generatedBytes", { mode: "number" }).default(0).notNull(),
    errorMessage: text("errorMessage"),
    startedAt: timestamp("startedAt"),
    completedAt: timestamp("completedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [index("idx_tile_jobs_service").on(table.serviceId, table.status)]
);

export type TileJob = typeof tileJobs.$inferSelect;

/**
 * API Keys for securing private/rate-limited GIS services
 */
export const apiKeys = mysqlTable("api_keys", {
  id: int("id").autoincrement().primaryKey(),
  name: varchar("name", { length: 128 }).notNull(),
  keyPrefix: varchar("keyPrefix", { length: 24 }).notNull(),
  keyHash: varchar("keyHash", { length: 128 }).notNull().unique(),
  keyMasked: varchar("keyMasked", { length: 64 }).notNull(),
  status: mysqlEnum("status", ["active", "revoked"]).default("active").notNull(),
  serviceIds: json("serviceIds").$type<number[]>().notNull(),
  allowedDomains: json("allowedDomains").$type<string[]>().notNull(),
  rateLimitPerMin: int("rateLimitPerMin").default(120).notNull(),
  requestCount: bigint("requestCount", { mode: "number" }).default(0).notNull(),
  lastUsedAt: timestamp("lastUsedAt"),
  expiresAt: timestamp("expiresAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export type ApiKey = typeof apiKeys.$inferSelect;

/**
 * Per-protocol service telemetry logs
 */
export const serviceMetrics = mysqlTable(
  "service_metrics",
  {
    id: int("id").autoincrement().primaryKey(),
    serviceId: int("serviceId").notNull(),
    protocol: mysqlEnum("protocol", [
      "WMS",
      "WMTS",
      "XYZ",
      "TMS",
      "WFS",
      "TileJSON",
    ]).notNull(),
    operation: varchar("operation", { length: 64 }).notNull(),
    statusCode: int("statusCode").notNull(),
    latencyMs: int("latencyMs").notNull(),
    cacheHit: boolean("cacheHit").default(false).notNull(),
    responseBytes: int("responseBytes").default(0).notNull(),
    apiKeyId: int("apiKeyId"),
    clientIp: varchar("clientIp", { length: 64 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    index("idx_metrics_created_protocol").on(table.createdAt, table.protocol),
    index("idx_metrics_service_created").on(table.serviceId, table.createdAt),
    index("idx_metrics_apikey_created").on(table.apiKeyId, table.createdAt),
  ]
);

export type ServiceMetric = typeof serviceMetrics.$inferSelect;

/**
 * Administrative & publishing audit logs
 */
export const auditLogs = mysqlTable(
  "audit_logs",
  {
    id: int("id").autoincrement().primaryKey(),
    actor: varchar("actor", { length: 128 }).default("系统管理员").notNull(),
    action: varchar("action", { length: 64 }).notNull(),
    targetType: varchar("targetType", { length: 64 }).notNull(),
    targetName: varchar("targetName", { length: 255 }).notNull(),
    details: text("details"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  table => [
    index("idx_audit_created").on(table.createdAt),
    index("idx_audit_action_created").on(table.action, table.createdAt),
  ]
);

export type AuditLog = typeof auditLogs.$inferSelect;

/**
 * Key-value system state (used for idempotent seed tracking)
 */
export const systemState = mysqlTable("system_state", {
  key: varchar("key", { length: 64 }).primaryKey(),
  value: varchar("value", { length: 255 }).notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
