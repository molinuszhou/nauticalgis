CREATE TABLE `api_keys` (
	`id` int AUTO_INCREMENT NOT NULL,
	`name` varchar(128) NOT NULL,
	`keyPrefix` varchar(24) NOT NULL,
	`keyHash` varchar(128) NOT NULL,
	`keyMasked` varchar(64) NOT NULL,
	`status` enum('active','revoked') NOT NULL DEFAULT 'active',
	`serviceIds` json NOT NULL,
	`allowedDomains` json NOT NULL,
	`rateLimitPerMin` int NOT NULL DEFAULT 120,
	`requestCount` bigint NOT NULL DEFAULT 0,
	`lastUsedAt` timestamp,
	`expiresAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `api_keys_id` PRIMARY KEY(`id`),
	CONSTRAINT `api_keys_keyHash_unique` UNIQUE(`keyHash`)
);
--> statement-breakpoint
CREATE TABLE `audit_logs` (
	`id` int AUTO_INCREMENT NOT NULL,
	`actor` varchar(128) NOT NULL DEFAULT '系统管理员',
	`action` varchar(64) NOT NULL,
	`targetType` varchar(64) NOT NULL,
	`targetName` varchar(255) NOT NULL,
	`details` text,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `audit_logs_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `chart_datasets` (
	`id` int AUTO_INCREMENT NOT NULL,
	`code` varchar(64) NOT NULL,
	`name` varchar(255) NOT NULL,
	`description` text,
	`format` enum('S-57','GeoTIFF','MBTiles','GeoJSON') NOT NULL,
	`scaleBand` enum('overview','general','coastal','approach','harbour','berthing') NOT NULL DEFAULT 'approach',
	`compilationScale` int NOT NULL DEFAULT 50000,
	`crs` varchar(32) NOT NULL DEFAULT 'EPSG:4326',
	`bboxMinLon` double NOT NULL,
	`bboxMinLat` double NOT NULL,
	`bboxMaxLon` double NOT NULL,
	`bboxMaxLat` double NOT NULL,
	`minZoom` int NOT NULL DEFAULT 5,
	`maxZoom` int NOT NULL DEFAULT 16,
	`version` varchar(32) NOT NULL DEFAULT '1.0.0',
	`edition` int NOT NULL DEFAULT 1,
	`updateNumber` int NOT NULL DEFAULT 0,
	`fileSizeBytes` bigint NOT NULL DEFAULT 0,
	`featureCount` int NOT NULL DEFAULT 0,
	`layerSummary` json NOT NULL,
	`storageKey` varchar(512),
	`localFilePath` varchar(512),
	`status` enum('ready','processing','error','archived') NOT NULL DEFAULT 'ready',
	`agency` varchar(128) NOT NULL DEFAULT '中国海事局 (CNMSA)',
	`createdBy` int,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `chart_datasets_id` PRIMARY KEY(`id`),
	CONSTRAINT `chart_datasets_code_unique` UNIQUE(`code`)
);
--> statement-breakpoint
CREATE TABLE `chart_features` (
	`id` int AUTO_INCREMENT NOT NULL,
	`datasetId` int NOT NULL,
	`layerCode` varchar(32) NOT NULL,
	`featureUid` varchar(64) NOT NULL,
	`name` varchar(255),
	`geometryType` enum('Point','LineString','Polygon','MultiPolygon') NOT NULL,
	`geometry` json NOT NULL,
	`properties` json NOT NULL,
	`minLon` double NOT NULL,
	`minLat` double NOT NULL,
	`maxLon` double NOT NULL,
	`maxLat` double NOT NULL,
	CONSTRAINT `chart_features_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `gis_services` (
	`id` int AUTO_INCREMENT NOT NULL,
	`datasetId` int NOT NULL,
	`serviceCode` varchar(64) NOT NULL,
	`title` varchar(255) NOT NULL,
	`abstract` text,
	`status` enum('running','stopped','maintenance') NOT NULL DEFAULT 'running',
	`accessMode` enum('public','private') NOT NULL DEFAULT 'public',
	`enableWms` boolean NOT NULL DEFAULT true,
	`enableWmts` boolean NOT NULL DEFAULT true,
	`enableXyz` boolean NOT NULL DEFAULT true,
	`enableTms` boolean NOT NULL DEFAULT true,
	`enableWfs` boolean NOT NULL DEFAULT true,
	`enableTileJson` boolean NOT NULL DEFAULT true,
	`supportedCrs` json NOT NULL,
	`minZoom` int NOT NULL DEFAULT 5,
	`maxZoom` int NOT NULL DEFAULT 16,
	`tileSize` int NOT NULL DEFAULT 256,
	`tileFormat` enum('png','webp') NOT NULL DEFAULT 'png',
	`s52Palette` enum('day','dusk','night') NOT NULL DEFAULT 'day',
	`safetyContour` double NOT NULL DEFAULT 10,
	`shallowContour` double NOT NULL DEFAULT 5,
	`deepContour` double NOT NULL DEFAULT 20,
	`showSoundings` boolean NOT NULL DEFAULT true,
	`showLabels` boolean NOT NULL DEFAULT true,
	`showGrid` boolean NOT NULL DEFAULT false,
	`enabledLayers` json NOT NULL,
	`cachedTileCount` int NOT NULL DEFAULT 0,
	`cacheSizeBytes` bigint NOT NULL DEFAULT 0,
	`totalRequests` bigint NOT NULL DEFAULT 0,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `gis_services_id` PRIMARY KEY(`id`),
	CONSTRAINT `gis_services_serviceCode_unique` UNIQUE(`serviceCode`)
);
--> statement-breakpoint
CREATE TABLE `service_metrics` (
	`id` int AUTO_INCREMENT NOT NULL,
	`serviceId` int NOT NULL,
	`protocol` enum('WMS','WMTS','XYZ','TMS','WFS','TileJSON') NOT NULL,
	`operation` varchar(64) NOT NULL,
	`statusCode` int NOT NULL,
	`latencyMs` int NOT NULL,
	`cacheHit` boolean NOT NULL DEFAULT false,
	`responseBytes` int NOT NULL DEFAULT 0,
	`apiKeyId` int,
	`clientIp` varchar(64),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `service_metrics_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `system_state` (
	`key` varchar(64) NOT NULL,
	`value` varchar(255) NOT NULL,
	`updatedAt` timestamp NOT NULL DEFAULT (now()) ON UPDATE CURRENT_TIMESTAMP,
	CONSTRAINT `system_state_key` PRIMARY KEY(`key`)
);
--> statement-breakpoint
CREATE TABLE `tile_cache` (
	`id` int AUTO_INCREMENT NOT NULL,
	`serviceId` int NOT NULL,
	`scheme` varchar(16) NOT NULL DEFAULT 'EPSG:3857',
	`styleHash` varchar(32) NOT NULL,
	`z` int NOT NULL,
	`x` int NOT NULL,
	`y` int NOT NULL,
	`contentType` varchar(32) NOT NULL DEFAULT 'image/png',
	`sizeBytes` int NOT NULL,
	`dataBase64` mediumtext NOT NULL,
	`hitCount` int NOT NULL DEFAULT 0,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `tile_cache_id` PRIMARY KEY(`id`),
	CONSTRAINT `uniq_tile_cache_key` UNIQUE(`serviceId`,`scheme`,`styleHash`,`z`,`x`,`y`)
);
--> statement-breakpoint
CREATE TABLE `tile_jobs` (
	`id` int AUTO_INCREMENT NOT NULL,
	`serviceId` int NOT NULL,
	`jobType` enum('full','incremental','purge') NOT NULL DEFAULT 'full',
	`scheme` enum('EPSG:3857','EPSG:4326') NOT NULL DEFAULT 'EPSG:3857',
	`minZoom` int NOT NULL,
	`maxZoom` int NOT NULL,
	`bbox` json,
	`status` enum('queued','running','completed','failed','cancelled') NOT NULL DEFAULT 'queued',
	`totalTiles` int NOT NULL DEFAULT 0,
	`processedTiles` int NOT NULL DEFAULT 0,
	`generatedBytes` bigint NOT NULL DEFAULT 0,
	`errorMessage` text,
	`startedAt` timestamp,
	`completedAt` timestamp,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `tile_jobs_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE INDEX `idx_audit_created` ON `audit_logs` (`createdAt`);--> statement-breakpoint
CREATE INDEX `idx_chart_features_dataset_layer` ON `chart_features` (`datasetId`,`layerCode`);--> statement-breakpoint
CREATE INDEX `idx_chart_features_bbox` ON `chart_features` (`datasetId`,`minLon`,`maxLon`,`minLat`,`maxLat`);--> statement-breakpoint
CREATE INDEX `idx_metrics_created_protocol` ON `service_metrics` (`createdAt`,`protocol`);--> statement-breakpoint
CREATE INDEX `idx_tile_cache_service_z` ON `tile_cache` (`serviceId`,`z`);--> statement-breakpoint
CREATE INDEX `idx_tile_jobs_service` ON `tile_jobs` (`serviceId`,`status`);