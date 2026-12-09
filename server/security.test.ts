import { afterAll, describe, expect, it } from "vitest";
import JSZip from "jszip";
import type { TrpcContext } from "./_core/context";
import { closeDbPool } from "./db";
import { appRouter } from "./routers";
import { parseS100ExchangeSetZip, parseS100GmlBuffer } from "./gis/s100Parser";

afterAll(async () => {
  await closeDbPool();
});

function createContext(role: "anonymous" | "user" | "admin"): TrpcContext {
  const user =
    role === "anonymous"
      ? null
      : {
          id: role === "admin" ? 1 : 2,
          openId: role === "admin" ? "admin-open-id" : "viewer-open-id",
          email: role === "admin" ? "admin@chartpub.local" : "viewer@chartpub.local",
          name: role === "admin" ? "Admin Operator" : "Readonly Viewer",
          loginMethod: "manus",
          role,
          createdAt: new Date(),
          updatedAt: new Date(),
          lastSignedIn: new Date(),
        };

  return {
    user,
    req: {
      protocol: "https",
      headers: {},
    } as TrpcContext["req"],
    res: {
      clearCookie: () => {},
    } as unknown as TrpcContext["res"],
  };
}

describe("Production Security Controls & RBAC (P0-01 / P0-02)", () => {
  it("blocks unauthenticated callers with UNAUTHORIZED on all management mutations and security reads", async () => {
    const anon = appRouter.createCaller(createContext("anonymous"));

    await expect(anon.security.listKeys()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(anon.security.listAuditLogs({ limit: 10 })).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    await expect(anon.security.listRecentRequests({ limit: 10 })).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    await expect(
      anon.security.createKey({ name: "Unauthorized Key" })
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(anon.datasets.delete({ id: 999999 })).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    await expect(
      anon.services.publish({
        datasetId: 1,
        serviceCode: "unauth-test",
        title: "Unauth Test",
      })
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(
      anon.tiles.startJob({
        serviceId: 1,
        jobType: "incremental",
        scheme: "EPSG:3857",
        minZoom: 6,
        maxZoom: 8,
      })
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("blocks non-admin authenticated users with FORBIDDEN on management and security routes", async () => {
    const viewer = appRouter.createCaller(createContext("user"));

    await expect(viewer.security.listKeys()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(viewer.security.listAuditLogs({ limit: 10 })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(viewer.security.revokeKey({ id: 1 })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(viewer.datasets.delete({ id: 999999 })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(viewer.tiles.purgeCache({ serviceId: 1 })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("hides recentAudits from non-admin overview while exposing lightweight dashboard.status", async () => {
    const anon = appRouter.createCaller(createContext("anonymous"));
    const status = await anon.dashboard.status();
    expect(typeof status.runningServiceCount).toBe("number");
    expect(typeof status.activeJobCount).toBe("number");
    expect(typeof status.dbReady).toBe("boolean");

    const overview = await anon.dashboard.overview();
    expect(overview.isAdmin).toBe(false);
    expect(overview.recentAudits).toEqual([]);
  }, 15000);

  it("never exposes keyHash in security.listKeys even for admins", async () => {
    const admin = appRouter.createCaller(createContext("admin"));
    const keys = await admin.security.listKeys();
    for (const k of keys) {
      expect("keyHash" in k).toBe(false);
    }
  }, 15000);
});

describe("Input Validation & XML / Archive Attack Guards (P0-05 / P1)", () => {
  it("blocks XXE / DOCTYPE payloads in S-100 GML uploads", () => {
    const xxePayload = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE foo [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]>
<S124:Dataset xmlns:S124="http://www.iho.int/S124/1.0">
  <member><S124:NavigationalWarningFeaturePart><featureName>&xxe;</featureName></S124:NavigationalWarningFeaturePart></member>
</S124:Dataset>`;
    expect(() => parseS100GmlBuffer(Buffer.from(xxePayload, "utf-8"), "xxe.gml")).toThrow(
      /DOCTYPE|ENTITY/i
    );
  });

  it("blocks invalid ZIP magic bytes and oversized entry counts (zip bomb guard)", async () => {
    await expect(
      parseS100ExchangeSetZip(Buffer.from("not-a-zip-archive"), "fake.zip")
    ).rejects.toThrow();

    const bombZip = new JSZip();
    for (let i = 0; i < 205; i++) {
      bombZip.file(`entry_${i}.txt`, "x");
    }
    const bombBuf = await bombZip.generateAsync({ type: "nodebuffer" });
    await expect(parseS100ExchangeSetZip(bombBuf, "bomb.zip")).rejects.toThrow(/200/);
  });

  it("rejects inverted contour depths and zoom ranges in tRPC admin mutations", async () => {
    const admin = appRouter.createCaller(createContext("admin"));

    await expect(
      admin.services.updateStyle({
        id: 1,
        s52Palette: "day",
        safetyContour: 5,
        shallowContour: 10, // invalid: shallow > safety
        deepContour: 20,
        showSoundings: true,
        showLabels: true,
        showGrid: false,
        enabledLayers: ["DEPARE"],
      })
    ).rejects.toThrow();

    await expect(
      admin.datasets.updateMetadata({
        id: 1,
        minZoom: 14,
        maxZoom: 6, // invalid: min > max
      })
    ).rejects.toThrow();

    await expect(
      admin.tiles.startJob({
        serviceId: 1,
        jobType: "incremental",
        scheme: "EPSG:3857",
        minZoom: 12,
        maxZoom: 8, // invalid: min > max
      })
    ).rejects.toThrow();
  });
});
