import { describe, expect, it } from "vitest";
import h5wasm from "h5wasm";
import JSZip from "jszip";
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

describe("IHO S-100 Multi-Encoding Support (HDF5, GML, S-101, Exchange Set ZIP)", () => {
  it("parses real S-102 HDF5 bathymetry coverage into BATHYG cells and SOUNDG points", async () => {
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
    sub.create_dataset({
      name: "values",
      data: new Float32Array([
        5.2, 8.4, 12.6, 15.1,
        6.1, 10.2, 14.8, 18.0,
        7.5, 11.4, 16.2, 20.5,
        9.0, 13.0, 17.5, 22.1,
      ]),
      shape: [4, 4],
    });
    f.close();
    const bytes = Buffer.from(mod.FS.readFile(vpath));
    mod.FS.unlink(vpath);

    const parsed = await parseS100Hdf5Buffer(bytes, "102CN00TEST.h5");
    expect(parsed.format).toBe("S-102");
    expect(parsed.s100Meta?.encoding).toBe("HDF5");
    expect(parsed.s100Meta?.gridDimensions).toMatchObject({ rows: 4, cols: 4 });
    expect(parsed.layerSummary.BATHYG).toBe(16);
    expect(parsed.layerSummary.SOUNDG).toBeGreaterThan(0);
    expect(parsed.bbox).toEqual([121.8, 31.0, 122.2, 31.3]);
  });

  it("parses real S-124 GML navigational warnings and S-100 Exchange Set ZIP with CATALOG.XML", async () => {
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
              <gml:posList>31.0 122.1 31.0 122.3 31.2 122.3 31.2 122.1 31.0 122.1</gml:posList>
            </gml:LinearRing>
          </gml:exterior>
        </gml:Polygon>
      </geometry>
    </S124:NavigationalWarningFeaturePart>
  </member>
</S124:Dataset>`;
    const parsedGml = parseS100GmlBuffer(Buffer.from(gml, "utf-8"), "124CN00UNIT.gml");
    expect(parsedGml.format).toBe("S-124");
    expect(parsedGml.features).toHaveLength(1);
    expect(parsedGml.layerSummary.NAVWNG).toBe(1);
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

  it("parses S-101 ISO 8211 header and renders S-100 layers to PNG", () => {
    const s101Buf = Buffer.from("001203L 010000024   4504DSID INT.IHO.S-101 101CN402101 EDTN=2 UPDN=1");
    const parsed = parseS101Buffer(s101Buf, "101CN402101.000");
    expect(parsed.format).toBe("S-101");
    expect(parsed.code).toBe("101CN402101");

    const png = renderChartPng({
      bbox4326: [121.8, 30.8, 122.6, 31.4],
      width: 256,
      height: 256,
      crs: "EPSG:3857",
      transparent: true,
      datasetBbox: [121.8, 30.8, 122.6, 31.4],
      features: [
        {
          id: 1,
          datasetId: 1,
          layerCode: "BATHYG",
          featureUid: "B1",
          name: "8.2m",
          geometryType: "Polygon",
          geometry: {
            type: "Polygon",
            coordinates: [[[122.0, 31.0], [122.2, 31.0], [122.2, 31.2], [122.0, 31.2], [122.0, 31.0]]],
          },
          properties: { DEPTH: 8.2 },
          minLon: 122.0,
          minLat: 31.0,
          maxLon: 122.2,
          maxLat: 31.2,
        },
        {
          id: 2,
          datasetId: 1,
          layerCode: "CURRNT",
          featureUid: "C1",
          name: "1.8kn",
          geometryType: "Point",
          geometry: { type: "Point", coordinates: [122.1, 31.1] },
          properties: { SPEED: 1.8, DIRECTION: 120 },
          minLon: 122.1,
          minLat: 31.1,
          maxLon: 122.1,
          maxLat: 31.1,
        },
        {
          id: 3,
          datasetId: 1,
          layerCode: "NAVWNG",
          featureUid: "W1",
          name: "施工区",
          geometryType: "Point",
          geometry: { type: "Point", coordinates: [122.25, 31.15] },
          properties: { warningType: "Cable" },
          minLon: 122.25,
          minLat: 31.15,
          maxLon: 122.25,
          maxLat: 31.15,
        },
      ],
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
    expect(png[0]).toBe(0x89);
    expect(png[1]).toBe(0x50);
    expect(png.length).toBeGreaterThan(200);
  });
});
import {
  parseS100ExchangeSetZip,
  parseS100GmlBuffer,
  parseS100Hdf5Buffer,
  parseS101Buffer,
} from "./gis/s100Parser";
