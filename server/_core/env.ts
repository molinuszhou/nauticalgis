// Platform values are read at use time. See the Webdev service/authentication skills.
export const ENV = {
  get appId() { return process.env.MANUS_PROJECT_ID || process.env.VITE_APP_ID || "chartpub-selfhosted"; },
  get cookieSecret() { return process.env.MANUS_JWT_SECRET || process.env.JWT_SECRET || ""; },
  get databaseUrl() { return process.env.DATABASE_URL ?? ""; },
  get oAuthServerUrl() { return process.env.MANUS_OAUTH_API_URL || process.env.OAUTH_SERVER_URL || ""; },
  // Preserve the legacy hint when supplied; otherwise roles remain application data.
  get ownerOpenId() { return process.env.OWNER_OPEN_ID ?? ""; },
  get localAdminUsername() { return process.env.ADMIN_USERNAME ?? ""; },
  get localAdminPassword() { return process.env.ADMIN_PASSWORD ?? ""; },
  get isProduction() { return process.env.NODE_ENV === "production"; },
  get forgeApiUrl() { return process.env.MANUS_API_URL ?? ""; },
  get forgeApiKey() { return process.env.MANUS_API_KEY ?? ""; },
};
