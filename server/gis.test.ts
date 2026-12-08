import { describe, expect, it } from "vitest";
import { ALL_S57_LAYER_CODES } from "../shared/nautical";
import {
  buildTileJson,
  buildTmsResourceXml,
  buildWfsCapabilitiesXml,
  buildWmsCapabilitiesXml,
  buildWmtsCapabilitiesXml,
} from "./gis/ogcXml";
import { parseGeoJsonBuffer, parseGeoTiffBuffer, parseS57Buffer } from "./gis/parsers";
import {
  enumerateTilesForBbox,
  lonLatToMercator,
  mercatorToLonLat,
  parseWmsBboxTo4326,
  queryFeaturesAtPoint,
  tileXYZToBbox4326,
  tmsYToXyzY,
} from "./gis/projections";
import { renderChartPng } from "./gis/s52Renderer";

describe("Nautical GIS Projections & Tile Pyramid Math", () => {
  it("round-trips WGS84 <-> Web Mercator accurately", () => {
    const [mx, my] = lonLatToMercator(121.95, 31.18);
    const [lon, lat] = mercatorToLonLat(mx, my);
    expect(lon).toBeCloseTo(121.95, 5);
    expect(lat).toBeCloseTo(31.18, 5);
  });

  it("flips TMS Y coordinate accurately for zoom levels", () => {
    expect(tmsYToXyzY(8, 151)).toBe(256 - 1 - 151);
    expect(tmsYToXyzY(0, 0)).toBe(0);
  });

  it("handles WMS 1.3.0 EPSG:4326 lat/lon axis order vs EPSG:3857 meters", () => {
    const bbox4326 = parseWmsBboxTo4326("30.85,121.35,31.55,122.45", "EPSG:4326", "1.3.0");
    expect(bbox4326).toEqual([121.35, 30.85, 122.45, 31.55]);

    // Also verify non-Asia coordinates (e.g. Atlantic/Europe lat,lon order)
    const bboxEurope = parseWmsBboxTo4326("50,-5,52,-3", "EPSG:4326", "1.3.0");
    expect(bboxEurope).toEqual([-5, 50, -3, 52]);

    const [x1, y1] = lonLatToMercator(121.35, 30.85);
    const [x2, y2] = lonLatToMercator(122.45, 31.55);
    const bbox3857 = parseWmsBboxTo4326(`${x1},${y1},${x2},${y2}`, "EPSG:3857", "1.3.0");
    expect(bbox3857?.[0]).toBeCloseTo(121.35, 3);
    expect(bbox3857?.[3]).toBeCloseTo(31.55, 3);
  });

  it("enumerates tiles for a coastal bbox cleanly", () => {
    const est = enumerateTilesForBbox([121.35, 30.85, 122.45, 31.55], 6, 9, "EPSG:3857");
    expect(est.tiles.length).toBeGreaterThan(5);
    expect(est.totalEstimated).toBe(est.tiles.length);
  });

  it("hits point and polygon features via queryFeaturesAtPoint", () => {
    const hits = queryFeaturesAtPoint(
      [
        {
          id: 1,
          datasetId: 1,
          layerCode: "LIGHTS",
          featureUid: "LT_1",
          name: "佘山灯塔",
          geometryType: "Point",
          geometry: { type: "Point", coordinates: [122.238, 31.422] },
          properties: { OBJL: "LIGHTS", LITCHR: "Fl(2) 12s" },
          minLon: 122.238,
          minLat: 31.422,
          maxLon: 122.238,
          maxLat: 31.422,
        },
      ],
      122.24,
      31.421,
      0.01
    );
    expect(hits).toHaveLength(1);
    expect(hits[0].layerCode).toBe("LIGHTS");
  });
});

describe("S-52 Server-Side PNG Tile Renderer", () => {
  it("renders valid PNG images for day, dusk, and night palettes", () => {
    const bbox = tileXYZToBbox4326(9, 429, 208);
    for (const palette of ["day", "dusk", "night"] as const) {
      const png = renderChartPng({
        bbox4326: bbox,
        width: 256,
        height: 256,
        crs: "EPSG:3857",
        transparent: true,
        datasetBbox: [121.35, 30.85, 122.45, 31.55],
        features: [
          {
            id: 1,
            datasetId: 1,
            layerCode: "SOUNDG",
            featureUid: "S1",
            name: "12.4m",
            geometryType: "Point",
            geometry: { type: "Point", coordinates: [121.95, 31.2] },
            properties: { VALSOU: 12.4 },
            minLon: 121.95,
            minLat: 31.2,
            maxLon: 121.95,
            maxLat: 31.2,
          },
        ],
        options: {
          palette,
          safetyContour: 10,
          shallowContour: 5,
          deepContour: 20,
          showSoundings: true,
          showLabels: true,
          showGrid: true,
          enabledLayers: ALL_S57_LAYER_CODES,
        },
        zoomHint: 9,
      });
      // PNG file signature: 89 50 4E 47
      expect(png[0]).toBe(0x89);
      expect(png[1]).toBe(0x50);
      expect(png[2]).toBe(0x4e);
      expect(png[3]).toBe(0x47);
      expect(png.length).toBeGreaterThan(200);
    }
  });
});

describe("Multi-Format Parsers & OGC Capabilities Generators", () => {
  it("parses GeoJSON nautical feature collection", () => {
    const sample = JSON.stringify({
      type: "FeatureCollection",
      name: "CN409901",
      features: [
        {
          type: "Feature",
          properties: { OBJL: "LIGHTS", OBJNAM: "测试灯塔", LITCHR: "Fl 5s" },
          geometry: { type: "Point", coordinates: [121.8, 31.2] },
        },
        {
          type: "Feature",
          properties: { OBJL: "SOUNDG", VALSOU: 11.2 },
          geometry: {
            type: "MultiPoint",
            coordinates: [
              [121.85, 31.22],
              [121.9, 31.25],
            ],
          },
        },
      ],
    });
    const parsed = parseGeoJsonBuffer(Buffer.from(sample, "utf-8"), "test.geojson");
    expect(parsed.code).toBe("CN409901");
    expect(parsed.features).toHaveLength(3);
    expect(parsed.layerSummary.LIGHTS).toBe(1);
    expect(parsed.layerSummary.SOUNDG).toBe(2);
  });

  it("parses S-57 ISO 8211 header & GeoTIFF IFD", () => {
    const s57Buf = Buffer.from("001203L 010000024   4504DSID CN405512 DSPM CSCL=25000 EDTN=2 UPDN=1");
    const s57 = parseS57Buffer(s57Buf, "CN405512.000");
    expect(s57.code).toBe("CN405512");
    expect(s57.compilationScale).toBe(25000);

    // Minimal valid little-endian TIFF header
    const tiff = Buffer.alloc(64);
    tiff.write("II", 0, "ascii");
    tiff.writeUInt16LE(42, 2);
    tiff.writeUInt32LE(8, 4);
    tiff.writeUInt16LE(2, 8); // 2 tags
    tiff.writeUInt16LE(256, 10); // ImageWidth
    tiff.writeUInt16LE(4, 12);
    tiff.writeUInt32LE(1, 14);
    tiff.writeUInt32LE(2048, 18);
    tiff.writeUInt16LE(257, 22); // ImageLength
    tiff.writeUInt16LE(4, 24);
    tiff.writeUInt32LE(1, 26);
    tiff.writeUInt32LE(1024, 30);
    const parsedTiff = parseGeoTiffBuffer(tiff, "chart.tif");
    expect(parsedTiff.format).toBe("GeoTIFF");
    expect(parsedTiff.parsedNotes[0]).toContain("2048 × 1024");
  });

  it("builds valid OGC WMS, WMTS, WFS, TMS XML and TileJSON 3.0 documents", () => {
    const mockDataset = {
      id: 1,
      code: "CN402101",
      name: "上海港海图",
      description: "测试海图",
      format: "S-57" as const,
      scaleBand: "approach" as const,
      compilationScale: 50000,
      crs: "EPSG:4326",
      bboxMinLon: 121.35,
      bboxMinLat: 30.85,
      bboxMaxLon: 122.45,
      bboxMaxLat: 31.55,
      minZoom: 6,
      maxZoom: 16,
      version: "1.0.0",
      edition: 1,
      updateNumber: 0,
      fileSizeBytes: 1024,
      featureCount: 10,
      layerSummary: { DEPARE: 1 },
      storageKey: null,
      localFilePath: null,
      status: "ready" as const,
      agency: "CNMSA",
      createdBy: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const mockService = {
      id: 1,
      datasetId: 1,
      serviceCode: "shanghai-enc",
      title: "上海港海图服务",
      abstract: "WMS/WMTS 测试",
      status: "running" as const,
      accessMode: "public" as const,
      enableWms: true,
      enableWmts: true,
      enableXyz: true,
      enableTms: true,
      enableWfs: true,
      enableTileJson: true,
      supportedCrs: ["EPSG:3857", "EPSG:4326"],
      minZoom: 6,
      maxZoom: 16,
      tileSize: 256,
      tileFormat: "png" as const,
      s52Palette: "day" as const,
      safetyContour: 10,
      shallowContour: 5,
      deepContour: 20,
      showSoundings: true,
      showLabels: true,
      showGrid: false,
      enabledLayers: ALL_S57_LAYER_CODES,
      cachedTileCount: 0,
      cacheSizeBytes: 0,
      totalRequests: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const baseUrl = "https://charts.example.com";
    expect(buildWmsCapabilitiesXml(mockService, mockDataset, baseUrl, "1.3.0")).toContain(
      "<WMS_Capabilities version=\"1.3.0\""
    );
    expect(buildWmtsCapabilitiesXml(mockService, mockDataset, baseUrl)).toContain(
      "WebMercatorQuad"
    );
    expect(buildTmsResourceXml(mockService, mockDataset, baseUrl)).toContain("<TileMap");
    expect(buildWfsCapabilitiesXml(mockService, mockDataset, baseUrl)).toContain(
      "wfs:WFS_Capabilities"
    );
    const tj = buildTileJson(mockService, mockDataset, baseUrl);
    expect(tj.tilejson).toBe("3.0.0");
    expect(tj.tiles[0]).toContain("/api/gis/xyz/shanghai-enc/{z}/{x}/{y}.png");
    const tjPriv = buildTileJson(mockService, mockDataset, baseUrl, "cp_live_test");
    expect(tjPriv.tiles[0]).toContain("?api_key=cp_live_test");
  });
});
