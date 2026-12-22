import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import h5wasm from "h5wasm";
import JSZip from "jszip";
import { ALL_S57_LAYER_CODES } from "../shared/nautical";
import {
  buildOwsExceptionXml,
  buildTileJson,
  buildTmsResourceXml,
  buildWfsCapabilitiesXml,
  buildWmsCapabilitiesXml,
  buildWmsExceptionXml,
  buildWmtsCapabilitiesXml,
} from "./gis/ogcXml";
import {
  parseGeoJsonBuffer,
  parseGeoTiffBuffer,
  parseMbtilesBuffer,
  parseS57Buffer,
} from "./gis/parsers";
import {
  enumerateTilesForBbox,
  lonLatToMercator,
  lonLatToUtm,
  mercatorToLonLat,
  parseUtmEpsg,
  parseWmsBboxTo4326,
  projectFromWgs84,
  projectToWgs84,
  queryFeaturesAtPoint,
  tileXYZToBbox4326,
  tmsYToXyzY,
  utmToLonLat,
} from "./gis/projections";
import { decodeGeoTiff, renderGeoTiffBufferToPng } from "./gis/geotiffRenderer";
import {
  formatLightCharacteristic,
  renderChartPng,
  renderChartPngAsync,
  renderChartSvg,
} from "./gis/s52Renderer";
import {
  parseS100ExchangeSetZip,
  parseS100GmlBuffer,
  parseS100Hdf5Buffer,
  parseS101Buffer,
} from "./gis/s100Parser";

/** Build a minimal valid little-endian GeoTIFF buffer with ModelPixelScale & ModelTiepoint tags */
function buildGeoreferencedTiff(opts: {
  width: number;
  height: number;
  originX: number;
  originY: number;
  scaleX: number;
  scaleY: number;
  includeGeoTags?: boolean;
}): Buffer {
  const includeGeo = opts.includeGeoTags !== false;
  const tagCount = includeGeo ? 4 : 2;
  const headerSize = 8;
  const ifdSize = 2 + tagCount * 12 + 4;
  const dataOffset = headerSize + ifdSize;
  const buf = Buffer.alloc(dataOffset + 8 * 9);

  buf.write("II", 0, "ascii");
  buf.writeUInt16LE(42, 2);
  buf.writeUInt32LE(headerSize, 4);

  let pos = headerSize;
  buf.writeUInt16LE(tagCount, pos);
  pos += 2;

  // Tag 256: ImageWidth
  buf.writeUInt16LE(256, pos);
  buf.writeUInt16LE(4, pos + 2);
  buf.writeUInt32LE(1, pos + 4);
  buf.writeUInt32LE(opts.width, pos + 8);
  pos += 12;

  // Tag 257: ImageLength
  buf.writeUInt16LE(257, pos);
  buf.writeUInt16LE(4, pos + 2);
  buf.writeUInt32LE(1, pos + 4);
  buf.writeUInt32LE(opts.height, pos + 8);
  pos += 12;

  if (includeGeo) {
    const scaleOffset = dataOffset;
    const tieOffset = dataOffset + 24;

    // Tag 33550: ModelPixelScaleTag (3 doubles)
    buf.writeUInt16LE(33550, pos);
    buf.writeUInt16LE(12, pos + 2); // DOUBLE
    buf.writeUInt32LE(3, pos + 4);
    buf.writeUInt32LE(scaleOffset, pos + 8);
    pos += 12;

    // Tag 33922: ModelTiepointTag (6 doubles: i, j, k, x, y, z)
    buf.writeUInt16LE(33922, pos);
    buf.writeUInt16LE(12, pos + 2); // DOUBLE
    buf.writeUInt32LE(6, pos + 4);
    buf.writeUInt32LE(tieOffset, pos + 8);
    pos += 12;

    buf.writeDoubleLE(opts.scaleX, scaleOffset);
    buf.writeDoubleLE(opts.scaleY, scaleOffset + 8);
    buf.writeDoubleLE(0, scaleOffset + 16);

    buf.writeDoubleLE(0, tieOffset);
    buf.writeDoubleLE(0, tieOffset + 8);
    buf.writeDoubleLE(0, tieOffset + 16);
    buf.writeDoubleLE(opts.originX, tieOffset + 24);
    buf.writeDoubleLE(opts.originY, tieOffset + 32);
    buf.writeDoubleLE(0, tieOffset + 40);
  }

  buf.writeUInt32LE(0, pos); // next IFD = 0
  return buf;
}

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

  it("handles WMS 1.3.0 EPSG:4326 lat/lon axis order, CRS:84, EPSG:3857, and rejects invalid BBOX", () => {
    const bbox4326 = parseWmsBboxTo4326("30.85,121.35,31.55,122.45", "EPSG:4326", "1.3.0");
    expect(bbox4326).toEqual([121.35, 30.85, 122.45, 31.55]);

    const bboxEurope = parseWmsBboxTo4326("50,-5,52,-3", "EPSG:4326", "1.3.0");
    expect(bboxEurope).toEqual([-5, 50, -3, 52]);

    const bboxCrs84 = parseWmsBboxTo4326("121.35,30.85,122.45,31.55", "CRS:84", "1.3.0");
    expect(bboxCrs84).toEqual([121.35, 30.85, 122.45, 31.55]);

    const [x1, y1] = lonLatToMercator(121.35, 30.85);
    const [x2, y2] = lonLatToMercator(122.45, 31.55);
    const bbox3857 = parseWmsBboxTo4326(`${x1},${y1},${x2},${y2}`, "EPSG:3857", "1.3.0");
    expect(bbox3857?.[0]).toBeCloseTo(121.35, 3);
    expect(bbox3857?.[3]).toBeCloseTo(31.55, 3);

    // Invalid / inverted / out-of-range / NaN BBOX must be rejected
    expect(parseWmsBboxTo4326("122.45,30.85,121.35,31.55", "EPSG:4326", "1.1.1")).toBeNull();
    expect(parseWmsBboxTo4326("-999,0,999,10", "EPSG:4326", "1.1.1")).toBeNull();
    expect(parseWmsBboxTo4326("0,95,10,99", "EPSG:4326", "1.1.1")).toBeNull();
    expect(parseWmsBboxTo4326("NaN,30,122,31", "EPSG:4326", "1.1.1")).toBeNull();
    expect(parseWmsBboxTo4326("0,0,1e12,1e12", "EPSG:3857", "1.3.0")).toBeNull();
  });

  it("enumerates tiles for a coastal bbox cleanly", () => {
    const est = enumerateTilesForBbox([121.35, 30.85, 122.45, 31.55], 6, 9, "EPSG:3857");
    expect(est.tiles.length).toBeGreaterThan(5);
    expect(est.totalEstimated).toBe(est.tiles.length);
  });

  it("hits point and polygon features while respecting interior polygon holes", () => {
    const donutPolygon = {
      id: 2,
      datasetId: 1,
      layerCode: "DEPARE",
      featureUid: "DEP_DONUT",
      name: "带岛屿孔洞水深区",
      geometryType: "Polygon" as const,
      geometry: {
        type: "Polygon" as const,
        coordinates: [
          [
            [121.0, 31.0],
            [122.0, 31.0],
            [122.0, 32.0],
            [121.0, 32.0],
            [121.0, 31.0],
          ],
          // Interior hole around (121.5, 31.5)
          [
            [121.4, 31.4],
            [121.6, 31.4],
            [121.6, 31.6],
            [121.4, 31.6],
            [121.4, 31.4],
          ],
        ],
      },
      properties: { OBJL: "DEPARE", DRVAL1: 10 },
      minLon: 121.0,
      minLat: 31.0,
      maxLon: 122.0,
      maxLat: 32.0,
    };

    const lightPoint = {
      id: 1,
      datasetId: 1,
      layerCode: "LIGHTS",
      featureUid: "LT_1",
      name: "佘山灯塔",
      geometryType: "Point" as const,
      geometry: { type: "Point" as const, coordinates: [122.238, 31.422] },
      properties: { OBJL: "LIGHTS", LITCHR: "Fl(2) 12s" },
      minLon: 122.238,
      minLat: 31.422,
      maxLon: 122.238,
      maxLat: 31.422,
    };

    // Hit point
    const ptHits = queryFeaturesAtPoint([lightPoint, donutPolygon], 122.24, 31.421, 0.01);
    expect(ptHits).toHaveLength(1);
    expect(ptHits[0].layerCode).toBe("LIGHTS");

    // Hit outer ring of donut
    const ringHits = queryFeaturesAtPoint([donutPolygon], 121.15, 31.15, 0.01);
    expect(ringHits).toHaveLength(1);

    // Must NOT hit inside interior hole!
    const holeHits = queryFeaturesAtPoint([donutPolygon], 121.5, 31.5, 0.01);
    expect(holeHits).toHaveLength(0);
  });
});

describe("S-52 Server-Side PNG Tile Renderer", () => {
  it("renders valid PNG images synchronously and asynchronously for day, dusk, and night palettes including drying heights", async () => {
    const bbox = tileXYZToBbox4326(9, 429, 208);
    const features = [
      {
        id: 1,
        datasetId: 1,
        layerCode: "SOUNDG",
        featureUid: "S1",
        name: "12.4m",
        geometryType: "Point" as const,
        geometry: { type: "Point" as const, coordinates: [121.95, 31.2] },
        properties: { VALSOU: 12.4 },
        minLon: 121.95,
        minLat: 31.2,
        maxLon: 121.95,
        maxLat: 31.2,
      },
      {
        id: 2,
        datasetId: 1,
        layerCode: "SOUNDG",
        featureUid: "S2_DRY",
        name: "-1.2m",
        geometryType: "Point" as const,
        geometry: { type: "Point" as const, coordinates: [121.98, 31.22] },
        properties: { VALSOU: -1.2 },
        minLon: 121.98,
        minLat: 31.22,
        maxLon: 121.98,
        maxLat: 31.22,
      },
    ];

    for (const palette of ["day", "dusk", "night"] as const) {
      const input = {
        bbox4326: bbox,
        width: 256,
        height: 256,
        crs: "EPSG:3857" as const,
        transparent: true,
        datasetBbox: [121.35, 30.85, 122.45, 31.55] as [number, number, number, number],
        features,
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
      };
      const png = renderChartPng(input);
      expect(png[0]).toBe(0x89);
      expect(png[1]).toBe(0x50);
      expect(png[2]).toBe(0x4e);
      expect(png[3]).toBe(0x47);
      expect(png.length).toBeGreaterThan(200);

      const asyncPng = await renderChartPngAsync(input);
      expect(asyncPng[0]).toBe(0x89);
      expect(asyncPng.length).toBeGreaterThan(200);
    }
  });

  it("omits artificial datasetBbox rect on transparent renders, preserves polygon holes with evenodd, and colors intertidal DEPIT", () => {
    const depFeatures = [
      {
        id: 1,
        datasetId: 1,
        layerCode: "DEPARE",
        featureUid: "DEP_HOLE",
        name: "Deep Water With Hole",
        geometryType: "Polygon" as const,
        geometry: {
          type: "Polygon" as const,
          coordinates: [
            [
              [-74.0, 40.5],
              [-73.9, 40.5],
              [-73.9, 40.6],
              [-74.0, 40.6],
              [-74.0, 40.5],
            ],
            [
              [-73.96, 40.54],
              [-73.94, 40.54],
              [-73.94, 40.56],
              [-73.96, 40.56],
              [-73.96, 40.54],
            ],
          ],
        },
        properties: { DRVAL1: 5, DRVAL2: 10 },
        minLon: -74.0,
        minLat: 40.5,
        maxLon: -73.9,
        maxLat: 40.6,
      },
      {
        id: 2,
        datasetId: 1,
        layerCode: "DEPARE",
        featureUid: "DEP_INTERTIDAL",
        name: "Drying Flat",
        geometryType: "Polygon" as const,
        geometry: {
          type: "Polygon" as const,
          coordinates: [
            [
              [-73.99, 40.51],
              [-73.97, 40.51],
              [-73.97, 40.53],
              [-73.99, 40.53],
              [-73.99, 40.51],
            ],
          ],
        },
        properties: { DRVAL1: -1.6, DRVAL2: 0 },
        minLon: -73.99,
        minLat: 40.51,
        maxLon: -73.97,
        maxLat: 40.53,
      },
    ];

    const svg = renderChartSvg({
      bbox4326: [-74.02, 40.48, -73.88, 40.62],
      width: 512,
      height: 512,
      crs: "EPSG:3857",
      transparent: true,
      datasetBbox: [-74.0, 40.5, -73.9, 40.6],
      features: depFeatures,
      options: {
        palette: "day",
        safetyContour: 10,
        shallowContour: 5,
        deepContour: 20,
        showSoundings: true,
        showLabels: true,
        showGrid: false,
        enabledLayers: ALL_S57_LAYER_CODES,
      },
      zoomHint: 12,
    });

    // Must not draw a rectangular datasetBbox sticker in transparent mode
    expect(svg).not.toMatch(/<rect x=/);
    // Must preserve holes using fill-rule="evenodd" and paint intertidal green (#a3cfa0)
    expect(svg).toContain('fill-rule="evenodd"');
    expect(svg).toContain('fill="#a3cfa0"');
  });

  it("renders real NOAA NY Harbor ENC with decoded S-57 lights, buoys, BCNLAT beacons, and wreck depths", async () => {
    const geoPath = path.resolve(process.cwd(), "test-data/NOAA_ENC_NYHarbor_MultiLayer.geojson");
    const parsed = parseGeoJsonBuffer(fs.readFileSync(geoPath), "NOAA_ENC_NYHarbor_MultiLayer.geojson");
    const features = parsed.features.map((f, i) => ({
      id: i + 1,
      datasetId: 1,
      ...f,
    }));

    expect(formatLightCharacteristic({ LITCHR: 2, SIGGRP: "(2+1)", COLOUR: "4", SIGPER: 6 })).toBe(
      "Fl(2+1) G 6s"
    );
    expect(formatLightCharacteristic({ LITCHR: 1, COLOUR: "1" })).toBe("F W");
    expect(formatLightCharacteristic({ LITCHR: 4, SIGGRP: "(1)", COLOUR: "3", SIGPER: 1 })).toBe(
      "Q R 1s"
    );

    const legacy16Layers = ALL_S57_LAYER_CODES.filter(c => c !== "BCNLAT");
    expect(legacy16Layers).toHaveLength(16);

    for (const enabledLayers of [legacy16Layers, ALL_S57_LAYER_CODES]) {
      const req = {
        bbox4326: parsed.bbox,
        width: 800,
        height: 600,
        crs: "EPSG:3857" as const,
        transparent: true,
        datasetBbox: parsed.bbox,
        features,
        options: {
          palette: "day" as const,
          safetyContour: 10,
          shallowContour: 5,
          deepContour: 20,
          showSoundings: true,
          showLabels: true,
          showGrid: false,
          enabledLayers,
        },
        zoomHint: 13,
      };
      const svg = renderChartSvg(req);
      // Both port red and starboard green buoys decoded from numeric COLOUR codes
      expect(svg).toContain("#dc2626");
      expect(svg).toContain("#16a34a");
      // Lights must not all collapse to magenta
      expect(svg).not.toContain('fill="#c026d3" fill-opacity="0.86"');
      // Formatted light characteristics instead of raw numeric LITCHR
      expect(svg).toMatch(/>(?:F|Fl|Q|Iso)[^<]*</);
      // BCNLAT fixed beacon base bar rendered even under legacy 16-layer list
      expect(svg).toContain('<line x1="-4.5" y1="2" x2="4.5" y2="2"');
      // WRECKS danger oval rendered
      expect(svg).toContain('rx="10" ry="7"');
      // Valid PNG rasterization
      const png = await renderChartPngAsync(req);
      expect(png[0]).toBe(0x89);
      expect(png.length).toBeGreaterThan(2000);
    }
  });

  it("renders real BSH S-122 MPA and S-111 surface current exchange sets as transparent PNGs", async () => {
    const mpaPath = path.resolve(process.cwd(), "test-data/BSH_S122_MPA.zip");
    const mpaParsed = await parseS100ExchangeSetZip(fs.readFileSync(mpaPath), "BSH_S122_MPA.zip");
    const mpaPng = await renderChartPngAsync({
      bbox4326: mpaParsed.bbox,
      width: 600,
      height: 450,
      crs: "EPSG:3857",
      transparent: true,
      datasetBbox: mpaParsed.bbox,
      features: mpaParsed.features.map((f, i) => ({ id: i + 1, datasetId: 2, ...f })),
      options: {
        palette: "day",
        safetyContour: 10,
        shallowContour: 5,
        deepContour: 20,
        showSoundings: true,
        showLabels: true,
        showGrid: false,
        enabledLayers: ALL_S57_LAYER_CODES,
      },
      zoomHint: 8,
    });
    expect(mpaPng[0]).toBe(0x89);
    expect(mpaPng.length).toBeGreaterThan(500);

    const curPath = path.resolve(process.cwd(), "test-data/BSH_S111_DE.zip");
    const curParsed = await parseS100ExchangeSetZip(fs.readFileSync(curPath), "BSH_S111_DE.zip");
    const curSvg = renderChartSvg({
      bbox4326: curParsed.bbox,
      width: 600,
      height: 450,
      crs: "EPSG:3857",
      transparent: true,
      datasetBbox: curParsed.bbox,
      features: curParsed.features.map((f, i) => ({ id: i + 1, datasetId: 3, ...f })),
      options: {
        palette: "night",
        safetyContour: 10,
        shallowContour: 5,
        deepContour: 20,
        showSoundings: true,
        showLabels: true,
        showGrid: false,
        enabledLayers: ALL_S57_LAYER_CODES,
      },
      zoomHint: 10,
    });
    expect(curSvg).toContain("<polygon points=");
    expect(curSvg).not.toMatch(/<rect x=/);
    const curPng = await renderChartPngAsync({
      bbox4326: curParsed.bbox,
      width: 600,
      height: 450,
      crs: "EPSG:3857",
      transparent: true,
      datasetBbox: curParsed.bbox,
      features: curParsed.features.map((f, i) => ({ id: i + 1, datasetId: 3, ...f })),
      options: {
        palette: "night",
        safetyContour: 10,
        shallowContour: 5,
        deepContour: 20,
        showSoundings: true,
        showLabels: true,
        showGrid: false,
        enabledLayers: ALL_S57_LAYER_CODES,
      },
      zoomHint: 10,
    });
    expect(curPng[0]).toBe(0x89);
    expect(curPng.length).toBeGreaterThan(500);
  });
});

describe("Multi-Format Parsers & OGC Capabilities Generators", () => {
  it("parses GeoJSON nautical feature collection and rejects invalid GeoJSON", () => {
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

    expect(() => parseGeoJsonBuffer(Buffer.from("not json", "utf-8"), "bad.geojson")).toThrow();
    expect(() =>
      parseGeoJsonBuffer(Buffer.from('{"type":"FeatureCollection","features":[]}', "utf-8"), "empty.geojson")
    ).toThrow();
  });

  it("parses georeferenced GeoTIFF (EPSG:4326 and EPSG:3857) and strictly rejects unreferenced TIFF / invalid magic bytes", () => {
    const tiff4326 = buildGeoreferencedTiff({
      width: 2048,
      height: 1024,
      originX: 121.0,
      originY: 32.0,
      scaleX: 0.0005,
      scaleY: 0.0005,
      includeGeoTags: true,
    });
    const parsed4326 = parseGeoTiffBuffer(tiff4326, "chart_4326.tif");
    expect(parsed4326.format).toBe("GeoTIFF");
    expect(parsed4326.bbox[0]).toBeCloseTo(121.0, 4);
    expect(parsed4326.bbox[3]).toBeCloseTo(32.0, 4);
    expect(parsed4326.parsedNotes[0]).toContain("2048 × 1024");

    // EPSG:3857 tiepoint conversion
    const [mx, my] = lonLatToMercator(121.5, 31.5);
    const tiff3857 = buildGeoreferencedTiff({
      width: 1000,
      height: 1000,
      originX: mx,
      originY: my,
      scaleX: 50,
      scaleY: 50,
      includeGeoTags: true,
    });
    const parsed3857 = parseGeoTiffBuffer(tiff3857, "chart_3857.tif");
    expect(parsed3857.bbox[0]).toBeCloseTo(121.5, 2);
    expect(parsed3857.bbox[3]).toBeCloseTo(31.5, 2);

    // Unreferenced TIFF must be rejected (no Shanghai fallback!)
    const unrefTiff = buildGeoreferencedTiff({
      width: 512,
      height: 512,
      originX: 0,
      originY: 0,
      scaleX: 0,
      scaleY: 0,
      includeGeoTags: false,
    });
    expect(() => parseGeoTiffBuffer(unrefTiff, "plain_photo.tif")).toThrow();

    // Non-TIFF bytes must be rejected
    expect(() => parseGeoTiffBuffer(Buffer.from("HELLO WORLD"), "fake.tif")).toThrow();
  });

  it("strictly rejects non-ISO8211 / synthetic S-57, S-101, and invalid MBTiles files without fabricating chart data", async () => {
    expect(() => parseS57Buffer(Buffer.from("not an iso 8211 file"), "fake.000")).toThrow();
    expect(() =>
      parseS57Buffer(
        Buffer.from("001203L 010000024   4504DSID CN405512 DSPM CSCL=25000 EDTN=2 UPDN=1"),
        "CN405512.000"
      )
    ).toThrow();
    expect(() =>
      parseS101Buffer(
        Buffer.from("001203L 010000024   4504DSID INT.IHO.S-101 101CN402101"),
        "101CN402101.000"
      )
    ).toThrow();
    await expect(
      parseMbtilesBuffer(Buffer.from("not sqlite data"), "fake.mbtiles")
    ).rejects.toThrow();
  });

  it("builds valid OGC WMS, WMTS (CRS84 URN), WFS, TMS XML, TileJSON 3.0, and escaped OGC XML exceptions", () => {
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
      s100Meta: null,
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
      '<WMS_Capabilities version="1.3.0"'
    );
    const wmtsXml = buildWmtsCapabilitiesXml(mockService, mockDataset, baseUrl);
    expect(wmtsXml).toContain("WebMercatorQuad");
    expect(wmtsXml).toContain("urn:ogc:def:crs:OGC:1.3:CRS84");
    expect(buildTmsResourceXml(mockService, mockDataset, baseUrl)).toContain("<TileMap");
    expect(buildWfsCapabilitiesXml(mockService, mockDataset, baseUrl)).toContain(
      "wfs:WFS_Capabilities"
    );
    const tj = buildTileJson(mockService, mockDataset, baseUrl);
    expect(tj.tilejson).toBe("3.0.0");
    expect(tj.tiles[0]).toContain("/api/gis/xyz/shanghai-enc/{z}/{x}/{y}.png");

    // Escaped OGC exceptions
    const wmsEx = buildWmsExceptionXml("InvalidParameterValue", "Bad <bbox> & \"param\"", "1.3.0");
    expect(wmsEx).toContain("ServiceExceptionReport");
    expect(wmsEx).toContain("&lt;bbox&gt; &amp; &quot;param&quot;");
    const owsEx = buildOwsExceptionXml("InvalidParameterValue", "Bad <tile>", "TILECOL");
    expect(owsEx).toContain("ows:ExceptionReport");
    expect(owsEx).toContain("&lt;tile&gt;");
  });
});

describe("IHO S-100 Multi-Encoding Support (HDF5, GML, Exchange Set ZIP)", () => {
  it("parses real S-102 HDF5 preserving negative drying heights and shoalest conservative downsampling", async () => {
    const mod = await h5wasm.ready;
    const vpath = `/test_s102_${Date.now()}.h5`;
    const f = new h5wasm.File(vpath, "w");
    f.create_attribute("productSpecification", "INT.IHO.S-102.2.2");
    f.create_attribute("westBoundLongitude", 121.8);
    f.create_attribute("eastBoundLongitude", 122.2);
    f.create_attribute("southBoundLatitude", 31.0);
    f.create_attribute("northBoundLatitude", 31.3);
    f.create_attribute("horizontalCRS", 4326);
    f.create_attribute("verticalDatum", "MLLW");
    const grp = f.create_group("BathymetryCoverage");
    const sub = grp.create_group("Group_001");
    // 60x60 grid triggers conservative downsampling (max 28x28) — plant a shallow shoal (-1.5m drying rock!)
    const rows = 60;
    const cols = 60;
    const grid = new Float32Array(rows * cols).fill(24.0);
    grid[0] = -1.5; // drying height must be preserved!
    grid[rows * cols - 1] = 2.1; // shallow hazard must win over 24.0m neighbors!
    sub.create_dataset({
      name: "values",
      data: grid,
      shape: [rows, cols],
    });
    f.close();
    const bytes = Buffer.from(mod.FS.readFile(vpath));
    mod.FS.unlink(vpath);

    const parsed = await parseS100Hdf5Buffer(bytes, "102CN00SHOAL.h5");
    expect(parsed.format).toBe("S-102");
    expect(parsed.s100Meta?.encoding).toBe("HDF5");
    expect(parsed.s100Meta?.gridDimensions).toMatchObject({ rows: 60, cols: 60 });
    const bathyDepths = parsed.features
      .filter(ft => ft.layerCode === "BATHYG")
      .map(ft => Number(ft.properties.DEPTH));
    // Both the -1.5m drying height and the 2.1m shoal MUST survive conservative downsampling!
    expect(Math.min(...bathyDepths)).toBeCloseTo(-1.5, 2);
    expect(bathyDepths.some(d => Math.abs(d - 2.1) < 0.05)).toBe(true);
    expect(parsed.bbox).toEqual([121.8, 31.0, 122.2, 31.3]);
  });

  it("parses S-104 HDF5 water level ignoring -9999 nodata sentinels", async () => {
    const mod = await h5wasm.ready;
    const vpath = `/test_s104_${Date.now()}.h5`;
    const f = new h5wasm.File(vpath, "w");
    f.create_attribute("productSpecification", "INT.IHO.S-104.1.1");
    f.create_attribute("westBoundLongitude", 121.0);
    f.create_attribute("eastBoundLongitude", 122.0);
    f.create_attribute("southBoundLatitude", 30.5);
    f.create_attribute("northBoundLatitude", 31.5);
    const grp = f.create_group("WaterLevel");
    const sub = grp.create_group("Group_001");
    sub.create_dataset({
      name: "values",
      data: new Float32Array([1.2, -9999, 1.5, 1.8]),
      shape: [2, 2],
    });
    f.close();
    const bytes = Buffer.from(mod.FS.readFile(vpath));
    mod.FS.unlink(vpath);

    const parsed = await parseS100Hdf5Buffer(bytes, "104CN00TIDE.h5");
    expect(parsed.format).toBe("S-104");
    expect(parsed.layerSummary.WTRLVL).toBe(3); // -9999 skipped!
  });

  it("parses real S-124 GML with interior rings & 3D posList and S-100 Exchange Set ZIP with CATALOG.XML", async () => {
    const gml = `<?xml version="1.0" encoding="UTF-8"?>
<S124:Dataset xmlns:S124="http://www.iho.int/S124/1.0" xmlns:gml="http://www.opengis.net/gml/3.2">
  <DatasetIdentificationInformation>
    <productSpecification>INT.IHO.S-124.1.0</productSpecification>
    <datasetFileIdentifier>124CN00UNIT</datasetFileIdentifier>
    <datasetTitle>东海航行警告测试集</datasetTitle>
    <datasetEdition>1</datasetEdition>
  </DatasetIdentificationInformation>
  <gml:boundedBy>
    <gml:Envelope srsName="EPSG:4326">
      <gml:lowerCorner>30.8 122.0</gml:lowerCorner>
      <gml:upperCorner>31.3 122.5</gml:upperCorner>
    </gml:Envelope>
  </gml:boundedBy>
  <member>
    <S124:NavigationalWarningFeaturePart gml:id="NW_1">
      <featureName>光缆施工区</featureName>
      <warningType>Cable Operations</warningType>
      <geometry>
        <gml:Polygon srsName="EPSG:4326">
          <gml:exterior>
            <gml:LinearRing>
              <gml:posList srsDimension="2">31.0 122.1 31.0 122.3 31.2 122.3 31.2 122.1 31.0 122.1</gml:posList>
            </gml:LinearRing>
          </gml:exterior>
          <gml:interior>
            <gml:LinearRing>
              <gml:posList srsDimension="2">31.05 122.15 31.05 122.20 31.10 122.20 31.10 122.15 31.05 122.15</gml:posList>
            </gml:LinearRing>
          </gml:interior>
        </gml:Polygon>
      </geometry>
    </S124:NavigationalWarningFeaturePart>
  </member>
</S124:Dataset>`;
    const parsedGml = parseS100GmlBuffer(Buffer.from(gml, "utf-8"), "124CN00UNIT.gml");
    expect(parsedGml.format).toBe("S-124");
    expect(parsedGml.features).toHaveLength(1);
    expect(parsedGml.layerSummary.NAVWNG).toBe(1);
    // Exterior + interior ring both preserved
    const polyCoords = parsedGml.features[0].geometry.coordinates as number[][][];
    expect(polyCoords).toHaveLength(2);
    expect(parsedGml.bbox[0]).toBeCloseTo(122.1, 3);
    expect(parsedGml.bbox[1]).toBeCloseTo(31.0, 3);

    const catalogXml = `<?xml version="1.0" encoding="UTF-8"?>
<S100XC:S100_ExchangeCatalogue xmlns:S100XC="http://www.iho.int/s100/xc/5.2">
  <S100XC:identifier>
    <S100XC:identifier>S100_EX_UNIT_2026</S100XC:identifier>
  </S100XC:identifier>
  <S100XC:contact>
    <S100XC:organization>CNMSA S-100</S100XC:organization>
  </S100XC:contact>
  <S100XC:datasetDiscoveryMetadata>
    <S100XC:S100_DatasetDiscoveryMetadata>
      <S100XC:productSpecification>
        <S100XC:productIdentifier>S-124</S100XC:productIdentifier>
        <S100XC:version>1.0.0</S100XC:version>
      </S100XC:productSpecification>
    </S100XC:S100_DatasetDiscoveryMetadata>
  </S100XC:datasetDiscoveryMetadata>
</S100XC:S100_ExchangeCatalogue>`;

    const zip = new JSZip();
    zip.file("CATALOG.XML", catalogXml);
    zip.file("S-124/124CN00UNIT.gml", gml);
    const zipBuf = await zip.generateAsync({ type: "nodebuffer" });

    const parsedZip = await parseS100ExchangeSetZip(zipBuf, "S124_exchange.zip");
    expect(parsedZip.format).toBe("S-124");
    expect(parsedZip.s100Meta?.encoding).toBe("EXCHANGE_SET");
    expect(parsedZip.s100Meta?.exchangeCatalogueId).toBe("S100_EX_UNIT_2026");
    expect(parsedZip.features).toHaveLength(1);
  });
});

describe("WGS84 UTM Reprojection & Real GeoTIFF Raster Tile Rendering", () => {
  it("round-trips WGS84 <-> UTM accurately across northern and southern hemispheres", () => {
    expect(parseUtmEpsg("EPSG:32632")).toEqual({ zone: 32, northern: true });
    expect(parseUtmEpsg("32608")).toEqual({ zone: 8, northern: true });
    expect(parseUtmEpsg("EPSG:32756")).toEqual({ zone: 56, northern: false });
    expect(parseUtmEpsg("EPSG:4326")).toBeNull();

    const samples: Array<{ name: string; lon: number; lat: number; crs: string; zone: number; north: boolean }> = [
      { name: "Baltic/Rostock", lon: 12.1, lat: 54.18, crs: "EPSG:32632", zone: 32, north: true },
      { name: "Alaska", lon: -134.4, lat: 58.3, crs: "EPSG:32608", zone: 8, north: true },
      { name: "Sydney", lon: 151.21, lat: -33.87, crs: "EPSG:32756", zone: 56, north: false },
    ];

    for (const s of samples) {
      const [e, n] = lonLatToUtm(s.lon, s.lat, s.zone, s.north);
      const [lon, lat] = utmToLonLat(e, n, s.zone, s.north);
      expect(lon).toBeCloseTo(s.lon, 5);
      expect(lat).toBeCloseTo(s.lat, 5);

      const fwd = projectFromWgs84(s.lon, s.lat, s.crs)!;
      const inv = projectToWgs84(fwd[0], fwd[1], s.crs)!;
      expect(inv[0]).toBeCloseTo(s.lon, 5);
      expect(inv[1]).toBeCloseTo(s.lat, 5);
    }
  });

  it("reprojects UTM S-102 (EPSG:32632) and S-104 (EPSG:32608) HDF5 grids cleanly to WGS84", async () => {
    const mod = await h5wasm.ready;

    // 1. S-102 Baltic Sea in UTM Zone 32N
    const [w32, s32] = lonLatToUtm(11.95, 54.15, 32, true);
    const [e32, n32] = lonLatToUtm(12.25, 54.35, 32, true);
    const vp1 = `/test_utm_s102_${Date.now()}.h5`;
    const f1 = new h5wasm.File(vp1, "w");
    f1.create_attribute("productSpecification", "INT.IHO.S-102.2.2");
    f1.create_attribute("horizontalCRS", 32632);
    f1.create_attribute("westBoundLongitude", w32);
    f1.create_attribute("eastBoundLongitude", e32);
    f1.create_attribute("southBoundLatitude", s32);
    f1.create_attribute("northBoundLatitude", n32);
    f1.create_group("BathymetryCoverage").create_group("Group_001").create_dataset({
      name: "values",
      data: new Float32Array([-0.8, 6.2, 12.5, 18.0]),
      shape: [2, 2],
    });
    f1.close();
    const s102Bytes = Buffer.from(mod.FS.readFile(vp1));
    mod.FS.unlink(vp1);

    const parsed102 = await parseS100Hdf5Buffer(s102Bytes, "102DE00UTM32.h5");
    expect(parsed102.format).toBe("S-102");
    expect(parsed102.crs).toBe("EPSG:4326");
    expect(parsed102.s100Meta?.horizontalDatum).toBe("EPSG:32632");
    expect(parsed102.bbox[0]).toBeCloseTo(11.95, 1);
    expect(parsed102.bbox[2]).toBeCloseTo(12.25, 1);
    expect(parsed102.bbox[1]).toBeCloseTo(54.15, 1);
    expect(parsed102.bbox[3]).toBeCloseTo(54.35, 1);
    const png102 = await renderChartPngAsync({
      bbox4326: parsed102.bbox,
      width: 256,
      height: 256,
      crs: "EPSG:3857",
      transparent: true,
      datasetBbox: parsed102.bbox,
      features: parsed102.features.map((ft, i) => ({ id: i + 1, datasetId: 10, ...ft })),
      options: {
        palette: "day",
        safetyContour: 10,
        shallowContour: 5,
        deepContour: 20,
        showSoundings: true,
        showLabels: true,
        showGrid: false,
        enabledLayers: ALL_S57_LAYER_CODES,
      },
      zoomHint: 11,
    });
    expect(png102[0]).toBe(0x89);
    expect(png102.length).toBeGreaterThan(300);

    // 2. S-104 Alaska in UTM Zone 8N
    const [w8, s8] = lonLatToUtm(-134.5, 58.2, 8, true);
    const [e8, n8] = lonLatToUtm(-134.2, 58.4, 8, true);
    const vp2 = `/test_utm_s104_${Date.now()}.h5`;
    const f2 = new h5wasm.File(vp2, "w");
    f2.create_attribute("productSpecification", "INT.IHO.S-104.1.1");
    f2.create_attribute("horizontalCRS", 32608);
    f2.create_attribute("westBoundLongitude", w8);
    f2.create_attribute("eastBoundLongitude", e8);
    f2.create_attribute("southBoundLatitude", s8);
    f2.create_attribute("northBoundLatitude", n8);
    f2.create_group("WaterLevel").create_group("Group_001").create_dataset({
      name: "values",
      data: new Float32Array([0.4, 1.2, 1.8, -9999]),
      shape: [2, 2],
    });
    f2.close();
    const s104Bytes = Buffer.from(mod.FS.readFile(vp2));
    mod.FS.unlink(vp2);

    const parsed104 = await parseS100Hdf5Buffer(s104Bytes, "104US00UTM08.h5");
    expect(parsed104.format).toBe("S-104");
    expect(parsed104.s100Meta?.horizontalDatum).toBe("EPSG:32608");
    expect(parsed104.layerSummary.WTRLVL).toBe(3);
    expect(parsed104.bbox[0]).toBeCloseTo(-134.5, 1);
    expect(parsed104.bbox[1]).toBeCloseTo(58.2, 1);
  });

  it("decodes real EMODnet Baltic GeoTIFF (Big-Endian RGBA) and synthetic Float32 bathymetry DEM to PNGs", () => {
    // 1. Real EMODnet sample
    const tiffPath = path.resolve(process.cwd(), "test-data/EMODnet_Baltic_Bathymetry_WGS84.tif");
    const tiffBuf = fs.readFileSync(tiffPath);
    const meta = parseGeoTiffBuffer(tiffBuf, "EMODnet_Baltic_Bathymetry_WGS84.tif");
    const decoded = decodeGeoTiff(tiffBuf);
    expect(decoded.width).toBe(512);
    expect(decoded.height).toBe(320);

    for (const crs of ["EPSG:3857", "EPSG:4326"] as const) {
      for (const palette of ["day", "night"] as const) {
        const png = renderGeoTiffBufferToPng(tiffBuf, {
          bbox4326: meta.bbox,
          width: 256,
          height: 160,
          crs,
          transparent: true,
          options: {
            palette,
            safetyContour: 10,
            shallowContour: 5,
            deepContour: 20,
            showSoundings: true,
            showLabels: true,
            showGrid: false,
            enabledLayers: ALL_S57_LAYER_CODES,
          },
        });
        expect(png[0]).toBe(0x89);
        expect(png[1]).toBe(0x50);
        expect(png.length).toBeGreaterThan(1000);
      }
    }

    // 2. Synthetic UTM Zone 32N Float32 bathymetry GeoTIFF
    const [originX, originY] = lonLatToUtm(12.0, 54.3, 32, true);
    const w = 4;
    const h = 4;
    const ifdOff = 8;
    const tc = 11;
    const dOff = ifdOff + 2 + tc * 12 + 4;
    const sOff = dOff;
    const tOff = sOff + 24;
    const gOff = tOff + 48;
    const pxOff = gOff + 16;
    const demBuf = Buffer.alloc(pxOff + w * h * 4);
    demBuf.write("II", 0, "ascii");
    demBuf.writeUInt16LE(42, 2);
    demBuf.writeUInt32LE(ifdOff, 4);
    let q = ifdOff;
    demBuf.writeUInt16LE(tc, q);
    q += 2;
    const wt = (tag: number, type: number, count: number, val: number) => {
      demBuf.writeUInt16LE(tag, q);
      demBuf.writeUInt16LE(type, q + 2);
      demBuf.writeUInt32LE(count, q + 4);
      demBuf.writeUInt32LE(val, q + 8);
      q += 12;
    };
    wt(256, 4, 1, w);
    wt(257, 4, 1, h);
    wt(258, 3, 1, 32);
    wt(259, 3, 1, 1);
    wt(262, 3, 1, 1);
    wt(273, 4, 1, pxOff);
    wt(278, 4, 1, h);
    wt(339, 3, 1, 3);
    wt(33550, 12, 3, sOff);
    wt(33922, 12, 6, tOff);
    wt(34735, 3, 8, gOff);
    demBuf.writeUInt32LE(0, q);
    // ModelPixelScale: 2000m x 2000m
    demBuf.writeDoubleLE(2000, sOff);
    demBuf.writeDoubleLE(2000, sOff + 8);
    demBuf.writeDoubleLE(0, sOff + 16);
    // Tiepoint: (0,0) -> (originX, originY)
    demBuf.writeDoubleLE(originX, tOff + 24);
    demBuf.writeDoubleLE(originY, tOff + 32);
    // GeoKeyDirectory: ProjectedCRS = 32632
    demBuf.writeUInt16LE(1, gOff);
    demBuf.writeUInt16LE(1, gOff + 2);
    demBuf.writeUInt16LE(0, gOff + 4);
    demBuf.writeUInt16LE(1, gOff + 6);
    demBuf.writeUInt16LE(3072, gOff + 8);
    demBuf.writeUInt16LE(0, gOff + 10);
    demBuf.writeUInt16LE(1, gOff + 12);
    demBuf.writeUInt16LE(32632, gOff + 14);
    const depths = [-1.5, 2, 4, 6, 8, 10, 12, 15, 18, 22, 25, 30, 35, 40, 45, 50];
    depths.forEach((v, idx) => demBuf.writeFloatLE(v, pxOff + idx * 4));

    const utmMeta = parseGeoTiffBuffer(demBuf, "baltic_utm32.tif");
    expect(utmMeta.crs).toBe("EPSG:32632");
    expect(utmMeta.bbox[0]).toBeCloseTo(12.0, 1);
    expect(utmMeta.bbox[3]).toBeCloseTo(54.3, 1);

    const utmPng = renderGeoTiffBufferToPng(demBuf, {
      bbox4326: utmMeta.bbox,
      width: 128,
      height: 128,
      crs: "EPSG:3857",
      transparent: true,
      options: {
        palette: "day",
        safetyContour: 10,
        shallowContour: 5,
        deepContour: 20,
        showSoundings: true,
        showLabels: true,
        showGrid: false,
        enabledLayers: ALL_S57_LAYER_CODES,
      },
    });
    expect(utmPng[0]).toBe(0x89);
    expect(utmPng.length).toBeGreaterThan(200);
  });
});
