import type { CookieOptions, Request } from "express";

export function getSessionCookieOptions(req: Request): CookieOptions {
  // Self-hosted local-auth deployments may serve plain HTTP before TLS is enabled.
  if (process.env.ADMIN_USERNAME && process.env.ADMIN_PASSWORD && !process.env.MANUS_OAUTH_API_URL) {
    const forwardedProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0]?.trim();
    const isHttps = req.secure || forwardedProto === "https";
    return { httpOnly: true, path: "/", sameSite: "lax", secure: isHttps };
  }
  // Hosted preview runs inside a cross-site HTTPS iframe even when upstream is HTTP.
  return { httpOnly: true, path: "/", sameSite: "none", secure: true };
}
