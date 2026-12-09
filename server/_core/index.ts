import "dotenv/config";
import express, { type NextFunction, type Request, type Response } from "express";
import { createServer } from "http";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerOAuthRoutes } from "./oauth";
import { publicPlatformScript } from "./publicConfig";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { serveStatic, setupVite } from "./vite";
import { registerGisRoutes } from "../gis/expressRoutes";
import { ensureSeedData } from "../gis/seedData";
import { checkDbReady, closeDbPool } from "../db";
import { cancelAllActiveJobs } from "../gis/tileEngine";

async function startServer() {
  const app = express();
  const server = createServer(app);
  let isShuttingDown = false;

  app.disable("x-powered-by");
  if (process.env.TRUST_PROXY === "1" || process.env.TRUST_PROXY === "true") {
    app.set("trust proxy", 1);
  }

  // Production baseline security headers
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    // Cloud Preview embeds the app in a cross-site iframe; allow self-hosted opt-in via CHARTPUB_FRAME_OPTIONS
    if (process.env.CHARTPUB_FRAME_OPTIONS) {
      res.setHeader("X-Frame-Options", process.env.CHARTPUB_FRAME_OPTIONS);
    }
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "geolocation=(), microphone=(), camera=()");
    if (req.secure || req.headers["x-forwarded-proto"] === "https") {
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    next();
  });

  // Keep JSON/URL-encoded limits bounded; binary uploads use Multer on /api/datasets/upload
  app.use(express.json({ limit: "2mb" }));
  app.use(express.urlencoded({ limit: "2mb", extended: true }));

  app.get("/healthz", (_req, res) => {
    if (isShuttingDown) {
      res.status(503).json({ status: "shutting_down" });
      return;
    }
    res.json({ status: "ok" });
  });
  app.get("/readyz", async (_req, res) => {
    if (isShuttingDown) {
      res.status(503).json({ status: "shutting_down", db: false });
      return;
    }
    const dbReady = await checkDbReady();
    if (!dbReady) {
      res.status(503).json({ status: "degraded", db: false });
      return;
    }
    res.json({ status: "ready", db: true });
  });
  app.get("/api/health", async (_req, res) => {
    if (isShuttingDown) {
      res.status(503).json({ status: "shutting_down", db: false });
      return;
    }
    const dbReady = await checkDbReady();
    res.status(dbReady ? 200 : 503).json({ status: dbReady ? "ok" : "degraded", db: dbReady });
  });
  app.get("/api/platform/config.js", (_req, res) => {
    res.set("Cache-Control", "no-store").type("application/javascript").send(publicPlatformScript());
  });
  registerOAuthRoutes(app);
  // Standard OGC WebGIS endpoints (WMS, WMTS, XYZ, TMS, TileJSON, WFS, GeoJSON) & dataset upload
  registerGisRoutes(app);
  // tRPC API
  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext,
    })
  );

  // Centralized error middleware for Express 4 async handlers & Multer limits
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const errObj = err as { code?: string; status?: number; message?: string };
    if (errObj?.code === "LIMIT_FILE_SIZE") {
      res.status(413).json({ error: "上传文件超过 50 MB 体积上限" });
      return;
    }
    if (errObj?.code === "LIMIT_UNEXPECTED_FILE" || errObj?.code === "LIMIT_PART_COUNT" || errObj?.code === "LIMIT_FIELD_COUNT") {
      res.status(400).json({ error: "表单上传字段超出限制" });
      return;
    }
    const status = typeof errObj?.status === "number" && errObj.status >= 400 && errObj.status < 600
      ? errObj.status
      : 500;
    console.error("[HTTP Error]", {
      method: req.method,
      path: req.path,
      status,
      message: err instanceof Error ? err.message : String(err),
    });
    const safeMessage =
      status < 500 && errObj?.message
        ? errObj.message
        : "Internal server error";
    res.status(status).json({ error: safeMessage });
  });

  // development mode uses Vite, production mode uses static files
  if (process.env.NODE_ENV === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  const port = Number(process.env.PORT || "3000");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid PORT");
  server.on("error", error => { console.error("Server failed:", error.message); process.exit(1); });
  server.listen(port, "0.0.0.0", () => {
    console.log(`Server listening on port ${port}`);
    void ensureSeedData();
  });

  const shutdown = (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`[Lifecycle] Received ${signal}, draining connections...`);
    cancelAllActiveJobs();
    const forceTimer = setTimeout(() => {
      console.error("[Lifecycle] Forced exit after shutdown timeout");
      process.exit(1);
    }, 10_000);
    forceTimer.unref();
    server.close(async () => {
      await closeDbPool();
      clearTimeout(forceTimer);
      process.exit(0);
    });
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

startServer().catch(error => { console.error(error); process.exit(1); });
