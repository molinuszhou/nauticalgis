import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import initSqlJs, { type Database } from "sql.js";
import type { ChartFormat, S100CatalogMetadata, ScaleBand } from "../../shared/nautical";
import {
  computeGeometryBbox,
  parseUtmEpsg,
  projectToWgs84,
  tileXYZToBbox4326,
  tmsYToXyzY,
  type BBox,
} from "./projections";

export interface ParsedFeatureInput {
  layerCode: string;
  featureUid: string;
  name: string;
  geometryType: "Point" | "LineString" | "Polygon" | "MultiPolygon";
  geometry: {
    type: "Point" | "LineString" | "Polygon" | "MultiPolygon";
    coordinates: unknown;
  };
  properties: Record<string, unknown>;
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
}

export interface ParsedDatasetResult {
  code: string;
  name: string;
  description: string;
  format: ChartFormat;
  scaleBand: ScaleBand;
  compilationScale: number;
  crs: string;
  bbox: BBox;
  minZoom: number;
  maxZoom: number;
  version: string;
  edition: number;
  updateNumber: number;
  agency: string;
  features: ParsedFeatureInput[];
  layerSummary: Record<string, number>;
  parsedNotes: string[];
  s100Meta?: S100CatalogMetadata | null;
}

function inferScaleBand(scale: number): ScaleBand {
  if (scale >= 1500000) return "overview";
  if (scale >= 350000) return "general";
  if (scale >= 90000) return "coastal";
  if (scale >= 22000) return "approach";
  if (scale >= 4000) return "harbour";
  return "berthing";
}

function sanitizeCode(raw: string): string {
  const clean = raw
    .replace(/\.[^.]+$/, "")
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, "")
    .slice(0, 24);
  return clean || `ENC${Date.now().toString().slice(-6)}`;
}

function isValidWgs84Bbox(bbox: BBox): boolean {
  const [minLon, minLat, maxLon, maxLat] = bbox;
  return (
    Number.isFinite(minLon) &&
    Number.isFinite(minLat) &&
    Number.isFinite(maxLon) &&
    Number.isFinite(maxLat) &&
    minLon >= -180 &&
    maxLon <= 180 &&
    minLat >= -90 &&
    maxLat <= 90 &&
    minLon < maxLon &&
    minLat < maxLat
  );
}

/**
 * Validate ISO/IEC 8211 binary record leader (used by IHO S-57 and S-101)
 */
export function hasValidIso8211Leader(buffer: Buffer): {
  valid: boolean;
  recLen: number;
  interchangeLevel: string;
  leaderId: string;
} {
  if (buffer.length < 24) {
    return { valid: false, recLen: 0, interchangeLevel: "", leaderId: "" };
  }
  const recLenStr = buffer.subarray(0, 5).toString("ascii");
  if (!/^\d{5}$/.test(recLenStr)) {
    return { valid: false, recLen: 0, interchangeLevel: "", leaderId: "" };
  }
  const recLen = Number.parseInt(recLenStr, 10);
  const interchangeLevel = buffer.subarray(5, 6).toString("ascii");
  const leaderId = buffer.subarray(6, 7).toString("ascii");
  const valid =
    Number.isFinite(recLen) &&
    recLen >= 24 &&
    (leaderId === "L" || leaderId === "D" || leaderId === "R");
  return { valid, recLen, interchangeLevel, leaderId };
}

/**
 * Parse GeoJSON nautical chart dataset
 */
export function parseGeoJsonBuffer(
  buffer: Buffer,
  filename: string
): ParsedDatasetResult {
  const text = buffer.toString("utf-8").trim();
  let json: {
    type?: string;
    name?: string;
    crs?: { properties?: { name?: string } };
    features?: Array<{
      id?: string | number;
      geometry?: { type: string; coordinates: unknown };
      properties?: Record<string, unknown>;
    }>;
  };
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`文件 "${filename}" 不是有效的 JSON/GeoJSON 文档`);
  }

  if (!json || typeof json !== "object") {
    throw new Error(`文件 "${filename}" 不是有效的 GeoJSON 对象`);
  }

  const rawFeatures =
    json.type === "FeatureCollection" && Array.isArray(json.features)
      ? json.features
      : json.type === "Feature"
        ? [json as unknown as { geometry?: { type: string; coordinates: unknown }; properties?: Record<string, unknown> }]
        : null;

  if (!rawFeatures) {
    throw new Error(`GeoJSON 文件 "${filename}" 必须是 FeatureCollection 或 Feature 类型`);
  }

  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;

  const features: ParsedFeatureInput[] = [];
  const layerSummary: Record<string, number> = {};

  const flattenGeometries = (
    geom: { type: string; coordinates?: unknown; geometries?: Array<{ type: string; coordinates?: unknown; geometries?: unknown[] }> },
    depth = 0
  ): Array<{ type: "Point" | "LineString" | "Polygon" | "MultiPolygon"; coordinates: unknown }> => {
    if (!geom || !geom.type || depth > 16) return [];
    if (
      geom.type === "Point" ||
      geom.type === "LineString" ||
      geom.type === "Polygon" ||
      geom.type === "MultiPolygon"
    ) {
      return [{ type: geom.type, coordinates: geom.coordinates }];
    }
    if (geom.type === "MultiPoint" && Array.isArray(geom.coordinates)) {
      return geom.coordinates.map(pt => ({ type: "Point", coordinates: pt }));
    }
    if (geom.type === "MultiLineString" && Array.isArray(geom.coordinates)) {
      return geom.coordinates.map(line => ({ type: "LineString", coordinates: line }));
    }
    if (geom.type === "GeometryCollection" && Array.isArray(geom.geometries)) {
      return geom.geometries.flatMap(g =>
        flattenGeometries(
          g as { type: string; coordinates?: unknown; geometries?: Array<{ type: string; coordinates?: unknown }> },
          depth + 1
        )
      );
    }
    return [];
  };

  rawFeatures.forEach((f, idx) => {
    if (!f?.geometry || !f.geometry.type) return;
    const expanded = flattenGeometries(
      f.geometry as { type: string; coordinates?: unknown; geometries?: Array<{ type: string; coordinates?: unknown }> }
    );
    if (expanded.length === 0) return;

    const props = f.properties && typeof f.properties === "object" ? f.properties : {};
    const layerCode = String(
      props.OBJL ?? props.layer ?? props.layerCode ?? props.type ?? "DEPARE"
    )
      .toUpperCase()
      .replace(/[^A-Z0-9_]/g, "")
      .slice(0, 16) || "DEPARE";

    expanded.forEach((subGeom, subIdx) => {
      const bbox = computeGeometryBbox(subGeom);
      if (
        !bbox.every(Number.isFinite) ||
        bbox[0] < -180 ||
        bbox[2] > 180 ||
        bbox[1] < -90 ||
        bbox[3] > 90
      ) {
        return;
      }
      if (bbox[0] < minLon) minLon = bbox[0];
      if (bbox[1] < minLat) minLat = bbox[1];
      if (bbox[2] > maxLon) maxLon = bbox[2];
      if (bbox[3] > maxLat) maxLat = bbox[3];

      layerSummary[layerCode] = (layerSummary[layerCode] ?? 0) + 1;
      features.push({
        layerCode,
        featureUid: String(
          props.FOID ?? props.id ?? `${layerCode}_${idx + 1}${expanded.length > 1 ? `_${subIdx + 1}` : ""}`
        ).slice(0, 64),
        name: String(props.OBJNAM ?? props.name ?? `${layerCode} #${idx + 1}`).slice(0, 255),
        geometryType: subGeom.type,
        geometry: subGeom,
        properties: { OBJL: layerCode, ...props },
        minLon: bbox[0],
        minLat: bbox[1],
        maxLon: bbox[2],
        maxLat: bbox[3],
      });
    });
  });

  if (features.length === 0 || !Number.isFinite(minLon)) {
    throw new Error(`GeoJSON 文件 "${filename}" 未包含有效的 WGS84 空间要素，无法入库`);
  }

  // Expand point-only dataset bbox slightly so WMS/tiles have non-zero extent
  if (minLon === maxLon) {
    minLon = Math.max(-180, minLon - 0.01);
    maxLon = Math.min(180, maxLon + 0.01);
  }
  if (minLat === maxLat) {
    minLat = Math.max(-85, minLat - 0.01);
    maxLat = Math.min(85, maxLat + 0.01);
  }

  return {
    code: sanitizeCode(json.name || filename),
    name: json.name || filename.replace(/\.[^.]+$/, ""),
    description: `从 GeoJSON 文件 ${filename} 自动解析入库，包含 ${features.length} 个海图物标要素。`,
    format: "GeoJSON",
    scaleBand: "approach",
    compilationScale: 50000,
    crs: "EPSG:4326",
    bbox: [minLon, minLat, maxLon, maxLat],
    minZoom: 5,
    maxZoom: 16,
    version: "1.0.0",
    edition: 1,
    updateNumber: 0,
    agency: "自定义 GeoJSON 海图源",
    features,
    layerSummary,
    parsedNotes: [
      `成功解析 GeoJSON FeatureCollection：${features.length} 个要素`,
      `识别 S-57/自定义图层：${Object.keys(layerSummary).join(", ") || "无"}`,
    ],
  };
}

function tryDecodeS57WithGdal(buffer: Buffer, filename: string): ParsedDatasetResult | null {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "chartpub-s57-"));
  const safeBase = path.basename(filename).replace(/[^A-Za-z0-9._-]/g, "_") || "chart.000";
  const inPath = path.join(tmpDir, safeBase);
  const outPath = path.join(tmpDir, "decoded.geojson");
  try {
    fs.writeFileSync(inPath, buffer);
    execFileSync("ogr2ogr", ["-f", "GeoJSON", outPath, inPath], {
      timeout: 15_000,
      stdio: "ignore",
    });
    if (fs.existsSync(outPath)) {
      const gjBuf = fs.readFileSync(outPath);
      const gj = parseGeoJsonBuffer(gjBuf, filename);
      return {
        ...gj,
        format: "S-57",
        agency: "IHO S-57 ENC (GDAL/OGR 解码)",
        parsedNotes: [
          `已通过 GDAL/OGR S-57 驱动无损解码 ${gj.features.length} 个矢量海图要素`,
          ...gj.parsedNotes,
        ],
      };
    }
  } catch {
    // GDAL not installed or failed
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
  return null;
}

/**
 * Parse IHO S-57 ENC (.000) ISO/IEC 8211 binary header & records.
 * Strictly validates ISO/IEC 8211 magic and NEVER fabricates synthetic navigational features.
 */
export function parseS57Buffer(buffer: Buffer, filename: string): ParsedDatasetResult {
  const leader = hasValidIso8211Leader(buffer);
  if (!leader.valid) {
    throw new Error(
      `文件 "${filename}" 不是有效的 IHO S-57 (.000) ISO/IEC 8211 二进制文件（记录头校验失败）`
    );
  }

  // Prefer full GDAL/OGR decoding whenever available
  const gdalResult = tryDecodeS57WithGdal(buffer, filename);
  if (gdalResult) return gdalResult;

  const notes: string[] = [
    `ISO/IEC 8211 头部校验通过 (Interchange Level=${leader.interchangeLevel || "3"}, DDR Len=${leader.recLen}B)`,
  ];

  let cellCode = sanitizeCode(filename);
  let edition = 1;
  let updateNumber = 0;
  let compilationScale = 50000;
  let bbox: BBox | null = null;

  const asciiScan = buffer.subarray(0, Math.min(buffer.length, 16384)).toString("latin1");
  const cellMatch = asciiScan.match(/\b([A-Z]{2}[1-6][A-Z0-9]{5})\b/);
  if (cellMatch) {
    cellCode = cellMatch[1];
    notes.push(`提取 S-57 DSID 图幅号: ${cellCode}`);
  }
  if (asciiScan.includes("DSPM")) {
    notes.push("检测到 DSPM 空间参数字段 (COMF/SOMF/CSCL)");
  }
  if (asciiScan.includes("SG2D") || asciiScan.includes("SG3D")) {
    notes.push("检测到 SG2D/SG3D 矢量空间坐标记录");
  }
  const scaleMatch = asciiScan.match(/CSCL[=:](\d{4,7})/);
  if (scaleMatch) compilationScale = Number(scaleMatch[1]);
  const edMatch = asciiScan.match(/EDTN[=:](\d{1,3})/);
  if (edMatch) edition = Number(edMatch[1]);
  const updMatch = asciiScan.match(/UPDN[=:](\d{1,3})/);
  if (updMatch) updateNumber = Number(updMatch[1]);
  const bboxMatch = asciiScan.match(
    /BBOX[=:](-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/
  );
  if (bboxMatch) {
    const candidate: BBox = [
      Number(bboxMatch[1]),
      Number(bboxMatch[2]),
      Number(bboxMatch[3]),
      Number(bboxMatch[4]),
    ];
    if (isValidWgs84Bbox(candidate)) {
      bbox = candidate;
    }
  }

  if (!bbox) {
    throw new Error(
      `S-57 文件 "${filename}" (${cellCode}) 已通过 ISO/IEC 8211 校验，但当前运行环境未安装 GDAL/OGR 驱动，且文件头未包含显式地理范围 (BBOX)。为保证航海数据真实性，系统禁止伪造海图要素；请在部署环境启用 GDAL 或转换为 GeoJSON/S-100 格式后导入。`
    );
  }

  const [minLon, minLat, maxLon, maxLat] = bbox;
  notes.push(
    "当前轻量运行环境未安装 GDAL/OGR：仅入库真实图幅覆盖范围元数据包络，未生成任何合成航行要素（启用 GDAL 后可无损解码全部 S-57 矢量物标）"
  );

  const features: ParsedFeatureInput[] = [
    {
      layerCode: "DEPARE",
      featureUid: `${cellCode}_CELL_COVERAGE`,
      name: `${cellCode} S-57 图幅覆盖包络（需 GDAL 解码矢量）`,
      geometryType: "Polygon",
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [minLon, minLat],
            [maxLon, minLat],
            [maxLon, maxLat],
            [minLon, maxLat],
            [minLon, minLat],
          ],
        ],
      },
      properties: {
        OBJL: "DEPARE",
        METADATA_ONLY: true,
        GDAL_REQUIRED: true,
        CELL_CODE: cellCode,
        CSCL: compilationScale,
        EDTN: edition,
        UPDN: updateNumber,
      },
      minLon,
      minLat,
      maxLon,
      maxLat,
    },
  ];

  return {
    code: cellCode,
    name: `${cellCode} S-57 电子海图`,
    description: `S-57 ENC (${filename}) 元数据与图幅范围入库，比例尺 1:${compilationScale.toLocaleString()}，第 ${edition} 版更新 ${updateNumber}（完整矢量解码需 GDAL/OGR）。`,
    format: "S-57",
    scaleBand: inferScaleBand(compilationScale),
    compilationScale,
    crs: "EPSG:4326",
    bbox,
    minZoom: 6,
    maxZoom: 16,
    version: `${edition}.${updateNumber}.0`,
    edition,
    updateNumber,
    agency: "IHO S-57 ENC 标准数据源",
    features,
    layerSummary: { DEPARE: 1 },
    parsedNotes: notes,
  };
}

/**
 * Parse GeoTIFF (.tif/.tiff) IFD header & GeoKeys.
 * Strictly validates TIFF magic & georeferencing tags; converts EPSG:3857 bounds to WGS84.
 */
export function parseGeoTiffBuffer(
  buffer: Buffer,
  filename: string
): ParsedDatasetResult {
  if (buffer.length < 16) {
    throw new Error(`文件 "${filename}" 体积过小，不是有效的 GeoTIFF 栅格文件`);
  }

  const byteOrder = buffer.subarray(0, 2).toString("ascii");
  if (byteOrder !== "II" && byteOrder !== "MM") {
    throw new Error(`文件 "${filename}" 缺少有效的 TIFF 字节序标记 (II/MM)`);
  }
  const le = byteOrder === "II";
  const readU16 = (off: number) => (le ? buffer.readUInt16LE(off) : buffer.readUInt16BE(off));
  const readU32 = (off: number) => (le ? buffer.readUInt32LE(off) : buffer.readUInt32BE(off));
  const readF64 = (off: number) => (le ? buffer.readDoubleLE(off) : buffer.readDoubleBE(off));

  const magic = readU16(2);
  if (magic === 43) {
    throw new Error(`文件 "${filename}" 为 BigTIFF (64-bit) 格式，当前轻量解析器仅支持标准 Classic GeoTIFF`);
  }
  if (magic !== 42) {
    throw new Error(`文件 "${filename}" 不是有效的 TIFF 文件（魔数=${magic}，期望 42）`);
  }

  const ifdOffset = readU32(4);
  if (ifdOffset <= 0 || ifdOffset + 2 > buffer.length) {
    throw new Error(`GeoTIFF "${filename}" IFD 偏移无效或文件已截断`);
  }

  const entryCount = readU16(ifdOffset);
  let imgWidth = 0;
  let imgHeight = 0;
  let crs = "EPSG:4326";
  let pixelScale: number[] | null = null;
  let tiePoint: number[] | null = null;
  let modelTransform: number[] | null = null;

  for (let i = 0; i < entryCount; i++) {
    const off = ifdOffset + 2 + i * 12;
    if (off + 12 > buffer.length) break;
    const tag = readU16(off);
    const type = readU16(off + 2);
    const count = readU32(off + 4);
    const valOffset = readU32(off + 8);

    if (tag === 256) imgWidth = type === 3 ? readU16(off + 8) : valOffset;
    if (tag === 257) imgHeight = type === 3 ? readU16(off + 8) : valOffset;
    if (tag === 33550 && count >= 2 && valOffset + count * 8 <= buffer.length) {
      pixelScale = [readF64(valOffset), readF64(valOffset + 8)];
    }
    if (tag === 33922 && count >= 6 && valOffset + count * 8 <= buffer.length) {
      tiePoint = [
        readF64(valOffset),
        readF64(valOffset + 8),
        readF64(valOffset + 16),
        readF64(valOffset + 24),
        readF64(valOffset + 32),
        readF64(valOffset + 40),
      ];
    }
    if (tag === 34264 && count >= 16 && valOffset + 16 * 8 <= buffer.length) {
      modelTransform = [];
      for (let m = 0; m < 16; m++) {
        modelTransform.push(readF64(valOffset + m * 8));
      }
    }
    if (tag === 34735 && count >= 4 && valOffset + count * 2 <= buffer.length) {
      // GeoKeyDirectory header: [KeyDirectoryVersion, KeyRevision, MinorRevision, NumberOfKeys]
      const numKeys = readU16(valOffset + 6);
      for (let k = 0; k < numKeys; k++) {
        const kOff = valOffset + 8 + k * 8;
        if (kOff + 8 > buffer.length) break;
        const keyId = readU16(kOff);
        const tiffTagLoc = readU16(kOff + 2);
        const keyVal = readU16(kOff + 6);
        if (tiffTagLoc === 0) {
          if (keyId === 3072 && keyVal === 3857) crs = "EPSG:3857";
          else if (keyId === 3072 && keyVal > 0 && keyVal !== 32767) crs = `EPSG:${keyVal}`;
          else if (keyId === 2048 && keyVal === 4326 && crs === "EPSG:4326") crs = "EPSG:4326";
        }
      }
    }
  }

  if (imgWidth <= 0 || imgHeight <= 0) {
    throw new Error(`GeoTIFF "${filename}" 缺少有效的图像尺寸标签 (ImageWidth/ImageLength)`);
  }

  let rawMinX = Number.NaN;
  let rawMaxX = Number.NaN;
  let rawMinY = Number.NaN;
  let rawMaxY = Number.NaN;

  if (pixelScale && tiePoint && pixelScale[0] > 0 && pixelScale[1] > 0) {
    const originX = tiePoint[3] - tiePoint[0] * pixelScale[0];
    const originY = tiePoint[4] + tiePoint[1] * pixelScale[1];
    rawMinX = originX;
    rawMaxX = originX + pixelScale[0] * imgWidth;
    rawMaxY = originY;
    rawMinY = originY - pixelScale[1] * imgHeight;
  } else if (modelTransform) {
    const corners = [
      [0, 0],
      [imgWidth, 0],
      [imgWidth, imgHeight],
      [0, imgHeight],
    ].map(([px, py]) => [
      modelTransform![0] * px + modelTransform![1] * py + modelTransform![3],
      modelTransform![4] * px + modelTransform![5] * py + modelTransform![7],
    ]);
    rawMinX = Math.min(...corners.map(c => c[0]));
    rawMaxX = Math.max(...corners.map(c => c[0]));
    rawMinY = Math.min(...corners.map(c => c[1]));
    rawMaxY = Math.max(...corners.map(c => c[1]));
  } else {
    throw new Error(
      `GeoTIFF "${filename}" (${imgWidth}×${imgHeight}px) 缺少 ModelTiepoint/ModelPixelScale 或 ModelTransformation 地理配准标签，无法确定海图坐标范围`
    );
  }

  let bbox: BBox;
  const notes: string[] = [`GeoTIFF IFD 解析成功：${imgWidth} × ${imgHeight} px (${crs})`];

  const looksLikeMeters =
    crs === "EPSG:3857" ||
    parseUtmEpsg(crs) !== null ||
    Math.abs(rawMinX) > 180 ||
    Math.abs(rawMaxX) > 180 ||
    Math.abs(rawMinY) > 90 ||
    Math.abs(rawMaxY) > 90;

  if (looksLikeMeters) {
    const isUtm = parseUtmEpsg(crs) !== null;
    const effectiveCrs = isUtm ? crs : "EPSG:3857";
    if (!isUtm && crs !== "EPSG:3857" && crs !== "EPSG:4326") {
      throw new Error(
        `GeoTIFF "${filename}" 使用未支持的投影坐标系 ${crs}，请先重投影为 EPSG:4326、EPSG:3857 或 WGS84 UTM`
      );
    }
    const corners = [
      [rawMinX, rawMinY],
      [rawMaxX, rawMinY],
      [rawMaxX, rawMaxY],
      [rawMinX, rawMaxY],
    ].map(([cx, cy]) => {
      const pt = projectToWgs84(cx, cy, effectiveCrs);
      if (!pt) {
        throw new Error(`GeoTIFF "${filename}" 无法重投影坐标系 ${effectiveCrs}`);
      }
      return pt;
    });
    bbox = [
      Math.min(...corners.map(c => c[0])),
      Math.min(...corners.map(c => c[1])),
      Math.max(...corners.map(c => c[0])),
      Math.max(...corners.map(c => c[1])),
    ];
    crs = effectiveCrs;
    notes.push(`已将 ${effectiveCrs} 投影范围转换为 WGS84: [${bbox.map(n => n.toFixed(4)).join(", ")}]`);
  } else {
    bbox = [
      Math.min(rawMinX, rawMaxX),
      Math.min(rawMinY, rawMaxY),
      Math.max(rawMinX, rawMaxX),
      Math.max(rawMinY, rawMaxY),
    ];
    notes.push(`提取 ModelTiepoint/PixelScale 地理范围: [${bbox.map(n => n.toFixed(4)).join(", ")}]`);
  }
  notes.push("已启用真实 GeoTIFF 像素解码渲染（支持 RGB/RGBA/Palette/单波段水深 DEM 切片出图）");

  if (!isValidWgs84Bbox(bbox)) {
    throw new Error(`GeoTIFF "${filename}" 解析出的地理范围越界或无效: [${bbox.join(", ")}]`);
  }

  const code = sanitizeCode(filename);
  const features: ParsedFeatureInput[] = [
    {
      layerCode: "DEPARE",
      featureUid: `${code}_RASTER_FOOTPRINT`,
      name: `${code} 栅格海图覆盖区`,
      geometryType: "Polygon",
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [bbox[0], bbox[1]],
            [bbox[2], bbox[1]],
            [bbox[2], bbox[3]],
            [bbox[0], bbox[3]],
            [bbox[0], bbox[1]],
          ],
        ],
      },
      properties: {
        OBJL: "DEPARE",
        RASTER_FOOTPRINT: true,
        RASTER_WIDTH: imgWidth,
        RASTER_HEIGHT: imgHeight,
        CRS: crs,
      },
      minLon: bbox[0],
      minLat: bbox[1],
      maxLon: bbox[2],
      maxLat: bbox[3],
    },
  ];

  return {
    code,
    name: `${code} GeoTIFF 栅格海图`,
    description: `GeoTIFF 栅格海图 (${imgWidth}×${imgHeight}px, ${crs})，已提取真实地理范围与元数据包络。`,
    format: "GeoTIFF",
    scaleBand: "coastal",
    compilationScale: 100000,
    crs,
    bbox,
    minZoom: 5,
    maxZoom: 15,
    version: "1.0.0",
    edition: 1,
    updateNumber: 0,
    agency: "栅格扫描海图 / GeoTIFF",
    features,
    layerSummary: { DEPARE: 1 },
    parsedNotes: notes,
  };
}

let sqlJsPromise: ReturnType<typeof initSqlJs> | null = null;
function getSqlJs() {
  if (!sqlJsPromise) {
    sqlJsPromise = initSqlJs();
  }
  return sqlJsPromise;
}

const SQLITE_HEADER = Buffer.from("SQLite format 3\0", "ascii");

function detectTileContentType(buf: Buffer, formatHint?: string): string {
  if (buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return "image/png";
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    return "application/vnd.mapbox-vector-tile";
  }
  const f = (formatHint ?? "").toLowerCase();
  if (f === "jpg" || f === "jpeg") return "image/jpeg";
  if (f === "webp") return "image/webp";
  if (f === "pbf" || f === "mvt") return "application/vnd.mapbox-vector-tile";
  return "image/png";
}

/**
 * Parse MBTiles (.mbtiles SQLite) metadata & tile index using pure-WASM sql.js.
 * Strictly validates SQLite magic header, tiles table, and spatial bounds.
 */
export async function parseMbtilesBuffer(
  buffer: Buffer,
  filename: string
): Promise<ParsedDatasetResult> {
  if (buffer.length < 100 || !buffer.subarray(0, 16).equals(SQLITE_HEADER)) {
    throw new Error(`文件 "${filename}" 不是有效的 SQLite/MBTiles 数据库文件（缺少 SQLite 魔数头）`);
  }

  const notes: string[] = [];
  let name = filename.replace(/\.[^.]+$/, "");
  let description = `MBTiles 瓦片包 (${filename})`;
  let bbox: BBox | null = null;
  let minZoom = 5;
  let maxZoom = 14;
  let tileCount = 0;
  let tileFormat = "png";

  const SQL = await getSqlJs();
  const db: Database = new SQL.Database(new Uint8Array(buffer));
  try {
    const meta: Record<string, string> = {};
    try {
      const metaRes = db.exec("SELECT name, value FROM metadata");
      if (metaRes.length > 0) {
        for (const row of metaRes[0].values) {
          meta[String(row[0])] = String(row[1]);
        }
      }
    } catch {
      throw new Error(`MBTiles 文件 "${filename}" 缺少必需的 metadata 表`);
    }

    if (meta.name) name = meta.name;
    if (meta.description) description = meta.description;
    if (meta.format) tileFormat = meta.format.toLowerCase();
    if (meta.bounds) {
      const b = meta.bounds.split(",").map(Number);
      if (b.length === 4 && isValidWgs84Bbox([b[0], b[1], b[2], b[3]])) {
        bbox = [b[0], b[1], b[2], b[3]];
      }
    }
    if (meta.minzoom && Number.isFinite(Number(meta.minzoom))) {
      minZoom = Math.max(0, Math.min(18, Math.round(Number(meta.minzoom))));
    }
    if (meta.maxzoom && Number.isFinite(Number(meta.maxzoom))) {
      maxZoom = Math.max(minZoom, Math.min(18, Math.round(Number(meta.maxzoom))));
    }

    let cntRes;
    try {
      cntRes = db.exec(
        "SELECT COUNT(*), MIN(zoom_level), MAX(zoom_level) FROM tiles"
      );
    } catch {
      throw new Error(`MBTiles 文件 "${filename}" 缺少必需的 tiles 表`);
    }

    if (cntRes.length > 0 && cntRes[0].values.length > 0) {
      tileCount = Number(cntRes[0].values[0][0] ?? 0);
      const dbMinZ = Number(cntRes[0].values[0][1]);
      const dbMaxZ = Number(cntRes[0].values[0][2]);
      if (!meta.minzoom && Number.isFinite(dbMinZ)) minZoom = dbMinZ;
      if (!meta.maxzoom && Number.isFinite(dbMaxZ)) maxZoom = Math.max(minZoom, dbMaxZ);
    }

    // Derive bounds from actual tiles at minZoom if metadata.bounds is absent
    if (!bbox && tileCount > 0) {
      const extRes = db.exec(
        `SELECT MIN(tile_column), MAX(tile_column), MIN(tile_row), MAX(tile_row) FROM tiles WHERE zoom_level = ${minZoom}`
      );
      if (extRes.length > 0 && extRes[0].values.length > 0) {
        const [minX, maxX, minTmsY, maxTmsY] = extRes[0].values[0].map(Number);
        if ([minX, maxX, minTmsY, maxTmsY].every(Number.isFinite)) {
          const b1 = tileXYZToBbox4326(minZoom, minX, tmsYToXyzY(minZoom, maxTmsY));
          const b2 = tileXYZToBbox4326(minZoom, maxX, tmsYToXyzY(minZoom, minTmsY));
          const derived: BBox = [b1[0], b2[1], b2[2], b1[3]];
          if (isValidWgs84Bbox(derived)) {
            bbox = derived;
          }
        }
      }
    }

    if (!bbox) {
      throw new Error(
        `MBTiles 文件 "${filename}" 既无有效的 metadata.bounds，也未包含可推导范围的瓦片数据`
      );
    }

    notes.push(
      `SQLite MBTiles 校验通过：Z${minZoom}–Z${maxZoom}，内含 ${tileCount} 张预切瓦片 (${tileFormat})`
    );
  } finally {
    db.close();
  }

  const code = sanitizeCode(name);
  const features: ParsedFeatureInput[] = [
    {
      layerCode: "DEPARE",
      featureUid: `${code}_MBTILES_EXTENT`,
      name: `${name} 瓦片覆盖区`,
      geometryType: "Polygon",
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [bbox[0], bbox[1]],
            [bbox[2], bbox[1]],
            [bbox[2], bbox[3]],
            [bbox[0], bbox[3]],
            [bbox[0], bbox[1]],
          ],
        ],
      },
      properties: {
        OBJL: "DEPARE",
        MBTILES_COUNT: tileCount,
        MBTILES_FORMAT: tileFormat,
      },
      minLon: bbox[0],
      minLat: bbox[1],
      maxLon: bbox[2],
      maxLat: bbox[3],
    },
  ];

  return {
    code,
    name,
    description,
    format: "MBTiles",
    scaleBand: "coastal",
    compilationScale: 100000,
    crs: "EPSG:3857",
    bbox,
    minZoom,
    maxZoom,
    version: "1.0.0",
    edition: 1,
    updateNumber: 0,
    agency: "MBTiles 预切瓦片源",
    features,
    layerSummary: { DEPARE: 1 },
    parsedNotes: notes,
  };
}

// Bounded LRU cache for open MBTiles databases (prevents WASM heap leak)
const MAX_OPEN_MBTILES = 8;
const mbtilesDbCache = new Map<string, { db: Database; formatHint: string }>();

export function evictMbtilesCache(filePath?: string) {
  if (filePath) {
    const entry = mbtilesDbCache.get(filePath);
    if (entry) {
      try {
        entry.db.close();
      } catch {
        // ignore close error
      }
      mbtilesDbCache.delete(filePath);
    }
    return;
  }
  for (const [, entry] of mbtilesDbCache) {
    try {
      entry.db.close();
    } catch {
      // ignore close error
    }
  }
  mbtilesDbCache.clear();
}

export async function readMbtilesTile(
  filePath: string,
  z: number,
  x: number,
  xyzY: number
): Promise<{ buffer: Buffer; contentType: string } | null> {
  try {
    if (!fs.existsSync(filePath)) return null;
    let entry = mbtilesDbCache.get(filePath);
    if (entry) {
      // Refresh LRU order
      mbtilesDbCache.delete(filePath);
      mbtilesDbCache.set(filePath, entry);
    } else {
      const SQL = await getSqlJs();
      const buf = fs.readFileSync(filePath);
      const db = new SQL.Database(new Uint8Array(buf));
      let formatHint = "png";
      try {
        const res = db.exec("SELECT value FROM metadata WHERE name = 'format' LIMIT 1");
        if (res.length > 0 && res[0].values.length > 0) {
          formatHint = String(res[0].values[0][0] ?? "png").toLowerCase();
        }
      } catch {
        // ignore missing metadata
      }
      entry = { db, formatHint };
      if (mbtilesDbCache.size >= MAX_OPEN_MBTILES) {
        const oldestKey = mbtilesDbCache.keys().next().value;
        if (oldestKey) evictMbtilesCache(oldestKey);
      }
      mbtilesDbCache.set(filePath, entry);
    }

    // MBTiles stores tiles in TMS Y order: tmsY = (1 << z) - 1 - xyzY
    const tmsY = Math.pow(2, z) - 1 - xyzY;
    const stmt = entry.db.prepare(
      "SELECT tile_data FROM tiles WHERE zoom_level = ? AND tile_column = ? AND tile_row = ? LIMIT 1"
    );
    stmt.bind([z, x, tmsY]);
    if (stmt.step()) {
      const row = stmt.get();
      stmt.free();
      if (row[0] instanceof Uint8Array) {
        const tileBuf = Buffer.from(row[0]);
        return {
          buffer: tileBuf,
          contentType: detectTileContentType(tileBuf, entry.formatHint),
        };
      }
    } else {
      stmt.free();
    }
    return null;
  } catch {
    return null;
  }
}
