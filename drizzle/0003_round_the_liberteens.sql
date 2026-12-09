CREATE INDEX `idx_audit_action_created` ON `audit_logs` (`action`,`createdAt`);--> statement-breakpoint
CREATE INDEX `idx_gis_services_dataset` ON `gis_services` (`datasetId`);--> statement-breakpoint
CREATE INDEX `idx_metrics_service_created` ON `service_metrics` (`serviceId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `idx_metrics_apikey_created` ON `service_metrics` (`apiKeyId`,`createdAt`);