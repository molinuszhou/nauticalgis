import type { CookieOptions, Request } from "express";

export function getSessionCookieOptions(req: Request): CookieOptions {
  // Hosted preview runs inside a cross-site HTTPS iframe even when upstream is HTTP.
  if (process.env.MANUS_OAUTH_API_URL) {
    return { httpOnly: true, path: "/", sameSite: "none", secure: true };
  }
  const forwardedProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0]?.trim();
  const isHttps = req.secure || forwardedProto === "https";
  return { httpOnly: true, path: "/", sameSite: "lax", secure: isHttps };
}
