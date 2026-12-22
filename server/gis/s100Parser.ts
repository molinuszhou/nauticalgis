import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { XMLParser } from "fast-xml-parser";
import h5wasm from "h5wasm";
import JSZip from "jszip";
import type { ChartFormat, S100CatalogMetadata, ScaleBand } from "../../shared/nautical";
import {
  hasValidIso8211Leader,
  parseGeoJsonBuffer,
  type ParsedDatasetResult,
  type ParsedFeatureInput,
} from "./parsers";
import { computeGeometryBbox, parseUtmEpsg, projectToWgs84, type BBox } from "./projections";

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  removeNSPrefix: true,
  parseTagValue: true,
  trimValues: true,
  processEntities: false,
  htmlEntities: false,
  allowBooleanAttributes: false,
});

const MAX_HDF5_CELLS = 16_000_000;
const MAX_ZIP_ENTRIES = 200;
const MAX_ZIP_ENTRY_BYTES = 50 * 1024 * 1024;
const MAX_ZIP_TOTAL_BYTES = 120 * 1024 * 1024;
const MAX_ZIP_COMPRESSION_RATIO = 100;

function assertSafeXml(xmlText: string, filename: string): void {
  const head = xmlText.slice(0, 8192);
  if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(head) || /<!\s*ENTITY\b/i.test(xmlText)) {
    throw new Error(`XML/GML 文件 "${filename}" 包含被禁止的 DOCTYPE/ENTITY 声明（防 XXE/实体扩展攻击）`);
  }
}

function sanitizeCode(raw: string, fallbackPrefix = "S100"): string {
  const clean = raw
    .replace(/\.[^.]+$/, "")
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, "")
    .slice(0, 28);
  return clean || `${fallbackPrefix}${Date.now().toString().slice(-6)}`;
}

function inferScaleBand(scale: number): ScaleBand {
  if (scale >= 1500000) return "overview";
  if (scale >= 350000) return "general";
  if (scale >= 90000) return "coastal";
  if (scale >= 22000) return "approach";
  if (scale >= 4000) return "harbour";
  return "berthing";
}

function detectS100FormatFromSpec(specRaw: string, filename = ""): ChartFormat {
  const hay = `${specRaw} ${filename}`.toUpperCase();
  if (hay.includes("S-101") || hay.includes("S101") || /^101[A-Z0-9]/.test(filename.toUpperCase())) {
    return "S-101";
  }
  if (hay.includes("S-102") || hay.includes("S102") || /^102[A-Z0-9]/.test(filename.toUpperCase())) {
    return "S-102";
  }
  if (hay.includes("S-104") || hay.includes("S104") || /^104[A-Z0-9]/.test(filename.toUpperCase())) {
    return "S-104";
  }
  if (hay.includes("S-111") || hay.includes("S111") || /^111[A-Z0-9]/.test(filename.toUpperCase())) {
    return "S-111";
  }
  if (hay.includes("S-122") || hay.includes("S122") || /^122[A-Z0-9]/.test(filename.toUpperCase())) {
    return "S-122";
  }
  if (hay.includes("S-124") || hay.includes("S124") || /^124[A-Z0-9]/.test(filename.toUpperCase())) {
    return "S-124";
  }
  return "S-100";
}

function asArray<T>(val: T | T[] | undefined | null): T[] {
  if (val === undefined || val === null) return [];
  return Array.isArray(val) ? val : [val];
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
 * Check if a binary buffer looks like an S-101 ENC (.000) rather than legacy S-57.
 */
export function isS101Iso8211Buffer(buffer: Buffer, filename: string): boolean {
  const upperName = path.basename(filename).toUpperCase();
  if (upperName.endsWith(".S101") || /^101[A-Z0-9]{4,}/.test(upperName)) {
    return true;
  }
  const probe = buffer.subarray(0, Math.min(buffer.length, 4096)).toString("latin1");
  return /INT\.IHO\.S-101|S-101|S101/i.test(probe);
}

// ============================================================================
// 1. Real S-102 / S-104 / S-111 HDF5 Parser (powered by h5wasm)
// ============================================================================

function readAttrValue(attrs: Record<string, { value?: unknown }>, ...keys: string[]): unknown {
  for (const k of keys) {
    if (attrs[k] && attrs[k].value !== undefined) {
      const v = attrs[k].value;
      if (Array.isArray(v) && v.length === 1) return v[0];
      if (ArrayBuffer.isView(v) && (v as Float32Array).length === 1) {
        return (v as Float32Array)[0];
      }
      return v;
    }
  }
  return undefined;
}

interface ExtractedGrid {
  primaryValues: number[];
  secondaryValues: number[] | null;
  isElevation: boolean;
}

function extractHdf5GridValues(
  rawVal: unknown,
  r: number,
  c: number,
  datasetPath: string
): ExtractedGrid | null {
  const total = r * c;
  const pathLower = datasetPath.toLowerCase();
  const isElevationPath = pathLower.includes("elevation");

  if (ArrayBuffer.isView(rawVal)) {
    const arr = Array.from(rawVal as Float32Array | Float64Array | Int32Array | Int16Array);
    if (arr.length === total) {
      return { primaryValues: arr, secondaryValues: null, isElevation: isElevationPath };
    }
    return null;
  }

  if (!Array.isArray(rawVal) || rawVal.length === 0) return null;

  // Case A: 2D array of shape [r][c]
  if (rawVal.length === r && Array.isArray(rawVal[0]) && rawVal[0].length === c) {
    const sampleCell = rawVal[0][0];
    if (typeof sampleCell === "number") {
      // Pure 2D scalar matrix
      const out: number[] = [];
      for (let i = 0; i < r; i++) {
        const row = rawVal[i] as number[];
        for (let j = 0; j < c; j++) out.push(Number(row[j]));
      }
      return { primaryValues: out, secondaryValues: null, isElevation: isElevationPath };
    }
    if (Array.isArray(sampleCell)) {
      // 2D compound array: rawVal[i][j] = [field0, field1, ...]
      const prim: number[] = [];
      const sec: number[] = [];
      for (let i = 0; i < r; i++) {
        const row = rawVal[i] as unknown[][];
        for (let j = 0; j < c; j++) {
          const tuple = row[j] ?? [];
          prim.push(Number(tuple[0]));
          sec.push(tuple.length > 1 ? Number(tuple[1]) : Number.NaN);
        }
      }
      return { primaryValues: prim, secondaryValues: sec, isElevation: isElevationPath };
    }
    if (typeof sampleCell === "object" && sampleCell !== null) {
      const sampleRec = sampleCell as Record<string, unknown>;
      const isElev = "elevation" in sampleRec && !("depth" in sampleRec);
      const prim: number[] = [];
      const sec: number[] = [];
      for (let i = 0; i < r; i++) {
        const row = rawVal[i] as Record<string, unknown>[];
        for (let j = 0; j < c; j++) {
          const rec = row[j] ?? {};
          const vals = Object.values(rec);
          prim.push(
            Number(
              rec.depth ??
                rec.elevation ??
                rec.surfaceCurrentSpeed ??
                rec.waterLevelHeight ??
                vals[0]
            )
          );
          sec.push(
            Number(
              rec.uncertainty ??
                rec.surfaceCurrentDirection ??
                rec.waterLevelTrend ??
                vals[1]
            )
          );
        }
      }
      return { primaryValues: prim, secondaryValues: sec, isElevation: isElev };
    }
  }

  // Case B: 1D array of length r * c (h5wasm flattens 2D compound datasets to 1D array of tuples or objects)
  if (rawVal.length === total) {
    const first = rawVal[0];
    if (typeof first === "number") {
      return {
        primaryValues: (rawVal as number[]).map(Number),
        secondaryValues: null,
        isElevation: isElevationPath,
      };
    }
    if (Array.isArray(first)) {
      const prim: number[] = [];
      const sec: number[] = [];
      for (let i = 0; i < total; i++) {
        const tuple = rawVal[i] as unknown[];
        prim.push(Number(tuple[0]));
        sec.push(tuple.length > 1 ? Number(tuple[1]) : Number.NaN);
      }
      return { primaryValues: prim, secondaryValues: sec, isElevation: isElevationPath };
    }
    if (typeof first === "object" && first !== null) {
      const sampleRec = first as Record<string, unknown>;
      const isElev = "elevation" in sampleRec && !("depth" in sampleRec);
      const prim: number[] = [];
      const sec: number[] = [];
      for (let i = 0; i < total; i++) {
        const rec = rawVal[i] as Record<string, unknown>;
        const vals = Object.values(rec);
        prim.push(
          Number(
            rec.depth ??
              rec.elevation ??
              rec.surfaceCurrentSpeed ??
              rec.waterLevelHeight ??
              vals[0]
          )
        );
        sec.push(
          Number(
            rec.uncertainty ??
              rec.surfaceCurrentDirection ??
              rec.waterLevelTrend ??
              vals[1]
          )
        );
      }
      return { primaryValues: prim, secondaryValues: sec, isElevation: isElev };
    }
  }

  // Case C: Flat interleaved numeric array of length total * stride
  const flat = rawVal.flat(Infinity);
  if (flat.length >= total * 2 && flat.length % total === 0 && typeof flat[0] === "number") {
    const stride = flat.length / total;
    const prim: number[] = [];
    const sec: number[] = [];
    for (let i = 0; i < total; i++) {
      prim.push(Number(flat[i * stride]));
      sec.push(Number(flat[i * stride + 1]));
    }
    return { primaryValues: prim, secondaryValues: sec, isElevation: isElevationPath };
  }

  return null;
}

function isS100NoData(val: number, fillValue: number | null, format: ChartFormat): boolean {
  if (!Number.isFinite(val)) return true;
  if (fillValue !== null && Math.abs(val - fillValue) <= Math.max(1e-3, Math.abs(fillValue) * 1e-5)) {
    return true;
  }
  // Standard IHO S-100 fill values: S-102 uses 1000000.0; S-104/S-111 commonly use -9999.0 or 9999.0
  if (Math.abs(val) >= 999999) return true;
  if ((format === "S-104" || format === "S-111") && (Math.abs(val + 9999) < 0.01 || Math.abs(val - 9999) < 0.01)) {
    return true;
  }
  if (Math.abs(val) > 20000) return true;
  return false;
}

interface Hdf5GroupContext {
  west: number;
  east: number;
  south: number;
  north: number;
  originLon: number;
  originLat: number;
  spacingLon: number;
  spacingLat: number;
  fillValue: number | null;
}

export async function parseS100Hdf5Buffer(
  buffer: Buffer,
  filename: string
): Promise<ParsedDatasetResult> {
  const HDF5_SIG = Buffer.from([0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(HDF5_SIG)) {
    throw new Error(`文件 "${filename}" 不是有效的 HDF5 (.h5) 二进制文件（缺少 HDF5 魔数签名）`);
  }

  const mod = await h5wasm.ready;
  const vpath = `/s100_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.h5`;
  mod.FS.writeFile(vpath, new Uint8Array(buffer));

  let h5file: InstanceType<typeof h5wasm.File> | null = null;
  try {
    h5file = new h5wasm.File(vpath, "r");
    const rootAttrs = (h5file.attrs ?? {}) as Record<string, { value?: unknown }>;

    const productSpecRaw = String(
      readAttrValue(rootAttrs, "productSpecification", "product_specification", "productSpec") ?? ""
    );
    const format = detectS100FormatFromSpec(productSpecRaw, filename);

    const rootCtx: Hdf5GroupContext = {
      west: Number(readAttrValue(rootAttrs, "westBoundLongitude", "west_bound_longitude")),
      east: Number(readAttrValue(rootAttrs, "eastBoundLongitude", "east_bound_longitude")),
      south: Number(readAttrValue(rootAttrs, "southBoundLatitude", "south_bound_latitude")),
      north: Number(readAttrValue(rootAttrs, "northBoundLatitude", "north_bound_latitude")),
      originLon: Number(readAttrValue(rootAttrs, "gridOriginLongitude", "gridOriginX")),
      originLat: Number(readAttrValue(rootAttrs, "gridOriginLatitude", "gridOriginY")),
      spacingLon: Number(readAttrValue(rootAttrs, "gridSpacingLongitudinal", "gridSpacingX")),
      spacingLat: Number(readAttrValue(rootAttrs, "gridSpacingLatitudinal", "gridSpacingY")),
      fillValue: (() => {
        const fv = Number(readAttrValue(rootAttrs, "fillValue", "_FillValue", "nodata"));
        return Number.isFinite(fv) ? fv : null;
      })(),
    };

    const horizontalCrsRaw = readAttrValue(rootAttrs, "horizontalCRS", "horizontalDatumValue");
    const crs =
      typeof horizontalCrsRaw === "number"
        ? `EPSG:${horizontalCrsRaw}`
        : typeof horizontalCrsRaw === "string" && horizontalCrsRaw.trim()
          ? horizontalCrsRaw.trim()
          : "EPSG:4326";
    const verticalDatum = String(
      readAttrValue(rootAttrs, "verticalDatum", "verticalDatumReference") ?? "Mean Lower Low Water"
    );
    const issueDate = String(readAttrValue(rootAttrs, "issueDate", "dateOfIssue") ?? "");
    const editionNum = Number(readAttrValue(rootAttrs, "editionNumber") ?? 1) || 1;
    const producerCode = String(
      readAttrValue(rootAttrs, "producerCode", "agency", "geographicIdentifier") ?? "IHO S-100"
    );
    const geoName = String(
      readAttrValue(rootAttrs, "geographicIdentifier", "title", "datasetTitle") ?? ""
    );

    // Traverse HDF5 tree carrying scoped per-instance grid attributes
    let gridRows = 0;
    let gridCols = 0;
    let primaryValues: number[] | null = null;
    let secondaryValues: number[] | null = null;
    let isElevation = false;
    let foundDatasetPath = "";
    let gridCtx: Hdf5GroupContext = { ...rootCtx };

    const mergeCtx = (
      parent: Hdf5GroupContext,
      attrs?: Record<string, { value?: unknown }>
    ): Hdf5GroupContext => {
      if (!attrs) return parent;
      const next = { ...parent };
      const gLon = Number(readAttrValue(attrs, "gridOriginLongitude", "gridOriginX"));
      const gLat = Number(readAttrValue(attrs, "gridOriginLatitude", "gridOriginY"));
      const sLon = Number(readAttrValue(attrs, "gridSpacingLongitudinal", "gridSpacingX"));
      const sLat = Number(readAttrValue(attrs, "gridSpacingLatitudinal", "gridSpacingY"));
      const fv = Number(readAttrValue(attrs, "fillValue", "_FillValue", "nodata"));
      const w = Number(readAttrValue(attrs, "westBoundLongitude"));
      const e = Number(readAttrValue(attrs, "eastBoundLongitude"));
      const s = Number(readAttrValue(attrs, "southBoundLatitude"));
      const n = Number(readAttrValue(attrs, "northBoundLatitude"));
      if (Number.isFinite(gLon)) next.originLon = gLon;
      if (Number.isFinite(gLat)) next.originLat = gLat;
      if (Number.isFinite(sLon) && sLon > 0) next.spacingLon = sLon;
      if (Number.isFinite(sLat) && sLat > 0) next.spacingLat = sLat;
      if (Number.isFinite(fv)) next.fillValue = fv;
      if ([w, e, s, n].every(Number.isFinite)) {
        next.west = w;
        next.east = e;
        next.south = s;
        next.north = n;
      }
      return next;
    };

    const visit = (node: unknown, currentPath: string, ctx: Hdf5GroupContext) => {
      if (!node || typeof node !== "object") return;
      // Skip IHO S-100 Group_F metadata table when hunting for numeric coverage grids
      if (currentPath.split("/").some(seg => seg.toUpperCase() === "GROUP_F")) {
        return;
      }

      const entity = node as {
        keys?: () => string[];
        get?: (k: string) => unknown;
        attrs?: Record<string, { value?: unknown }>;
        shape?: number[];
        value?: unknown;
      };

      const localCtx = mergeCtx(ctx, entity.attrs);

      if (typeof entity.keys === "function" && typeof entity.get === "function") {
        for (const k of entity.keys()) {
          const child = entity.get(k);
          visit(child, currentPath === "/" ? `/${k}` : `${currentPath}/${k}`, localCtx);
        }
        return;
      }

      // Leaf Dataset
      if (Array.isArray(entity.shape) && entity.shape.length >= 2) {
        const [r, c] = entity.shape;
        if (r < 2 || c < 2) return;
        if (r * c > MAX_HDF5_CELLS) {
          throw new Error(
            `HDF5 格网 ${currentPath} (${r}×${c} = ${(r * c).toLocaleString()} 像元) 超过单文件处理上限 (${MAX_HDF5_CELLS.toLocaleString()} 像元)`
          );
        }

        if (!primaryValues) {
          const extracted = extractHdf5GridValues(entity.value, r, c, currentPath);
          if (extracted) {
            gridRows = r;
            gridCols = c;
            primaryValues = extracted.primaryValues;
            secondaryValues = extracted.secondaryValues;
            isElevation = extracted.isElevation;
            foundDatasetPath = currentPath;
            gridCtx = localCtx;
          }
        } else if (
          !secondaryValues &&
          r === gridRows &&
          c === gridCols &&
          ArrayBuffer.isView(entity.value)
        ) {
          secondaryValues = Array.from(entity.value as Float32Array | Float64Array);
        }
      }
    };

    visit(h5file, "/", rootCtx);

    // Derive bbox strictly from instance/root attributes or node-based gridOrigin + (count - 1) * spacing
    let west = gridCtx.west;
    let east = gridCtx.east;
    let south = gridCtx.south;
    let north = gridCtx.north;

    const hasOriginSpacing =
      Number.isFinite(gridCtx.originLon) &&
      Number.isFinite(gridCtx.originLat) &&
      Number.isFinite(gridCtx.spacingLon) &&
      Number.isFinite(gridCtx.spacingLat) &&
      gridRows > 0 &&
      gridCols > 0;

    if (![west, east, south, north].every(Number.isFinite)) {
      if (hasOriginSpacing) {
        // IHO S-100 node-based grid: node (r, c) sits at (originLat + r*dLat, originLon + c*dLon),
        // so cell coverage spans half a spacing outside the extreme nodes.
        const halfLon = gridCtx.spacingLon / 2;
        const halfLat = gridCtx.spacingLat / 2;
        west = gridCtx.originLon - halfLon;
        east = gridCtx.originLon + (gridCols - 1) * gridCtx.spacingLon + halfLon;
        south = gridCtx.originLat - halfLat;
        north = gridCtx.originLat + (gridRows - 1) * gridCtx.spacingLat + halfLat;
      } else {
        throw new Error(
          `HDF5 文件 "${filename}" 缺少地理边界属性 (west/east/south/northBoundLongitude/Latitude 或 gridOrigin/gridSpacing)，无法确定海图空间位置`
        );
      }
    }

    const sourceBbox: BBox = [
      Math.min(west, east),
      Math.min(south, north),
      Math.max(west, east),
      Math.max(south, north),
    ];

    const crsNorm = crs.trim().toUpperCase();
    const isProjectedCrs =
      crsNorm === "EPSG:3857" ||
      crsNorm === "EPSG:900913" ||
      parseUtmEpsg(crsNorm) !== null;

    const toWgs84 = (x: number, y: number): [number, number] => {
      if (!isProjectedCrs) return [x, y];
      const pt = projectToWgs84(x, y, crs);
      if (!pt || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
        throw new Error(`HDF5 文件 "${filename}" 无法将投影坐标系 ${crs} 的坐标 (${x}, ${y}) 重投影至 WGS84`);
      }
      return pt;
    };

    const reprojectPolyRing = (
      x0: number,
      y0: number,
      x1: number,
      y1: number
    ): { ring: number[][]; minLon: number; minLat: number; maxLon: number; maxLat: number } => {
      const bl = toWgs84(x0, y0);
      const br = toWgs84(x1, y0);
      const tr = toWgs84(x1, y1);
      const tl = toWgs84(x0, y1);
      const ring = [bl, br, tr, tl, bl];
      return {
        ring,
        minLon: Math.min(bl[0], br[0], tr[0], tl[0]),
        minLat: Math.min(bl[1], br[1], tr[1], tl[1]),
        maxLon: Math.max(bl[0], br[0], tr[0], tl[0]),
        maxLat: Math.max(bl[1], br[1], tr[1], tl[1]),
      };
    };

    let bbox: BBox;
    if (isProjectedCrs) {
      const proj = reprojectPolyRing(sourceBbox[0], sourceBbox[1], sourceBbox[2], sourceBbox[3]);
      bbox = [proj.minLon, proj.minLat, proj.maxLon, proj.maxLat];
    } else {
      bbox = sourceBbox;
    }

    if (!isValidWgs84Bbox(bbox)) {
      throw new Error(
        `HDF5 文件 "${filename}" 地理边界超出有效 WGS84 范围: [${bbox.join(", ")}] (源坐标系: ${crs})`
      );
    }

    const features: ParsedFeatureInput[] = [];
    const layerSummary: Record<string, number> = {};
    const addFeature = (f: ParsedFeatureInput) => {
      features.push(f);
      layerSummary[f.layerCode] = (layerSummary[f.layerCode] ?? 0) + 1;
    };

    if (primaryValues && gridRows > 0 && gridCols > 0) {
      const targetRows = Math.min(gridRows, 24);
      const targetCols = Math.min(gridCols, 24);
      const stepR = Math.max(1, Math.ceil(gridRows / targetRows));
      const stepC = Math.max(1, Math.ceil(gridCols / targetCols));

      // Compute exact node/cell coordinates in source CRS (degrees for 4326, meters for UTM/3857)
      const nodeLon = (c: number) =>
        hasOriginSpacing
          ? gridCtx.originLon + c * gridCtx.spacingLon
          : sourceBbox[0] + ((c + 0.5) / gridCols) * (sourceBbox[2] - sourceBbox[0]);
      const nodeLat = (r: number) =>
        hasOriginSpacing
          ? gridCtx.originLat + r * gridCtx.spacingLat
          : sourceBbox[1] + ((r + 0.5) / gridRows) * (sourceBbox[3] - sourceBbox[1]);
      const dxCell = hasOriginSpacing
        ? gridCtx.spacingLon
        : (sourceBbox[2] - sourceBbox[0]) / gridCols;
      const dyCell = hasOriginSpacing
        ? gridCtx.spacingLat
        : (sourceBbox[3] - sourceBbox[1]) / gridRows;

      let idx = 0;
      for (let r0 = 0; r0 < gridRows; r0 += stepR) {
        const rEnd = Math.min(gridRows, r0 + stepR);
        for (let c0 = 0; c0 < gridCols; c0 += stepC) {
          const cEnd = Math.min(gridCols, c0 + stepC);

          // Aggregate block conservatively:
          // - S-102: shoalest (minimum depth) so shallow hazards/drying heights are never lost!
          // - S-111: maximum speed in block with its paired direction
          // - S-104: arithmetic mean of valid water levels
          let selectedVal: number | null = null;
          let selectedSec: number | undefined;
          let sumVal = 0;
          let sumSec = 0;
          let validCount = 0;

          for (let r = r0; r < rEnd; r++) {
            for (let c = c0; c < cEnd; c++) {
              const rawV = primaryValues[r * gridCols + c];
              if (isS100NoData(rawV, gridCtx.fillValue, format)) continue;
              const v = isElevation && format !== "S-104" && format !== "S-111" ? -rawV : rawV;
              const s = secondaryValues ? secondaryValues[r * gridCols + c] : undefined;
              const sValid =
                typeof s === "number" && !isS100NoData(s, gridCtx.fillValue, format) ? s : undefined;

              validCount++;
              if (format === "S-104") {
                sumVal += v;
                if (sValid !== undefined) sumSec += sValid;
              } else if (format === "S-111") {
                if (selectedVal === null || Math.abs(v) > Math.abs(selectedVal)) {
                  selectedVal = v;
                  selectedSec = sValid;
                }
              } else {
                // S-102: shoalest (smallest depth, including negative drying heights)
                if (selectedVal === null || v < selectedVal) {
                  selectedVal = v;
                  selectedSec = sValid;
                }
              }
            }
          }

          if (validCount === 0) continue;
          const val = format === "S-104" ? sumVal / validCount : (selectedVal as number);
          const sec = format === "S-104" ? sumSec / validCount : selectedSec;

          const x0 = Math.max(sourceBbox[0], nodeLon(c0) - dxCell / 2);
          const x1 = Math.min(sourceBbox[2], nodeLon(cEnd - 1) + dxCell / 2);
          const y0 = Math.max(sourceBbox[1], nodeLat(r0) - dyCell / 2);
          const y1 = Math.min(sourceBbox[3], nodeLat(rEnd - 1) + dyCell / 2);
          const poly = reprojectPolyRing(x0, y0, x1, y1);
          const [cx, cy] = toWgs84((x0 + x1) / 2, (y0 + y1) / 2);
          idx++;

          if (format === "S-111") {
            const speedKn = Number(Math.abs(val).toFixed(2));
            const dirDeg = typeof sec === "number" && Number.isFinite(sec) ? Number(sec) : 90;
            addFeature({
              layerCode: "CURRNT",
              featureUid: `S111_CUR_${idx}`,
              name: `${speedKn} kn / ${Math.round(dirDeg)}°`,
              geometryType: "Point",
              geometry: { type: "Point", coordinates: [cx, cy] },
              properties: {
                OBJL: "CURRNT",
                PRODUCT: "S-111",
                SPEED: speedKn,
                DIRECTION: Math.round(dirDeg),
                UNIT: "kn",
              },
              minLon: cx,
              minLat: cy,
              maxLon: cx,
              maxLat: cy,
            });
          } else if (format === "S-104") {
            const tideM = Number(val.toFixed(2));
            addFeature({
              layerCode: "WTRLVL",
              featureUid: `S104_WL_${idx}`,
              name: `水位 ${tideM >= 0 ? "+" : ""}${tideM}m`,
              geometryType: "Polygon",
              geometry: { type: "Polygon", coordinates: [poly.ring] },
              properties: {
                OBJL: "WTRLVL",
                PRODUCT: "S-104",
                WATER_LEVEL: tideM,
                TREND: typeof sec === "number" && Number.isFinite(sec) ? Number(sec.toFixed(2)) : 0,
                VDATUM: verticalDatum,
              },
              minLon: poly.minLon,
              minLat: poly.minLat,
              maxLon: poly.maxLon,
              maxLat: poly.maxLat,
            });
          } else {
            // S-102 Bathymetric Surface: PRESERVE negative depth as drying height!
            const depthM = Number(val.toFixed(2));
            const unc =
              typeof sec === "number" && Number.isFinite(sec)
                ? Number(Math.abs(sec).toFixed(2))
                : undefined;
            addFeature({
              layerCode: "BATHYG",
              featureUid: `S102_CELL_${idx}`,
              name: depthM < 0 ? `干出高 ${Math.abs(depthM)}m` : `水深 ${depthM}m`,
              geometryType: "Polygon",
              geometry: { type: "Polygon", coordinates: [poly.ring] },
              properties: {
                OBJL: "BATHYG",
                PRODUCT: "S-102",
                DEPTH: depthM,
                ...(unc !== undefined ? { UNCERTAINTY: unc } : {}),
                VDATUM: verticalDatum,
              },
              minLon: poly.minLon,
              minLat: poly.minLat,
              maxLon: poly.maxLon,
              maxLat: poly.maxLat,
            });
            if ((Math.floor(r0 / stepR) + Math.floor(c0 / stepC)) % 2 === 0 || depthM < 0) {
              addFeature({
                layerCode: "SOUNDG",
                featureUid: `S102_SND_${idx}`,
                name: depthM < 0 ? `干出 ${Math.abs(depthM)}m` : `${depthM}m`,
                geometryType: "Point",
                geometry: { type: "Point", coordinates: [cx, cy] },
                properties: {
                  OBJL: "SOUNDG",
                  PRODUCT: "S-102",
                  VALSOU: depthM,
                },
                minLon: cx,
                minLat: cy,
                maxLon: cx,
                maxLat: cy,
              });
            }
          }
        }
      }
    }

    if (features.length === 0) {
      throw new Error(
        `HDF5 文件 "${filename}" 未提取到任何有效格网像元（可能全部为 NoData/FillValue 或缺少二维数值矩阵）`
      );
    }

    const code = sanitizeCode(filename, format.replace("-", ""));
    const s100Meta: S100CatalogMetadata = {
      productSpec: productSpecRaw || `${format} (IHO S-100 HDF5)`,
      encoding: "HDF5",
      verticalDatum,
      horizontalDatum: crs,
      producerCode,
      issueDate: issueDate || undefined,
      gridDimensions:
        gridRows > 0 && gridCols > 0
          ? {
              rows: gridRows,
              cols: gridCols,
              resolutionDeg:
                !isProjectedCrs && Number.isFinite(gridCtx.spacingLon)
                  ? gridCtx.spacingLon
                  : undefined,
            }
          : undefined,
      datasetFiles: [filename],
    };

    const parsedNotes = [
      `成功读取 HDF5 二进制文件：识别规范 ${format}`,
      `提取格网数据集 ${foundDatasetPath}（${gridRows} × ${gridCols}）→ 生成 ${features.length} 个渲染要素`,
      `源坐标系 ${crs} · 垂直基准 ${verticalDatum}`,
    ];
    if (isProjectedCrs) {
      parsedNotes.push(`检测到投影坐标系 ${crs}，已自动重投影为 WGS84 (EPSG:4326)`);
    }

    return {
      code,
      name: geoName || `${format} ${filename.replace(/\.[^.]+$/, "")}`,
      description: `IHO ${format} HDF5 格网数据集（${gridRows}×${gridCols} 原始格网，源坐标系 ${crs}，垂直基准 ${verticalDatum}），采用保守最浅水深降采样并自动解析为可发布 WebGIS 图层。`,
      format,
      scaleBand: "harbour",
      compilationScale: 10000,
      crs: "EPSG:4326",
      bbox,
      minZoom: 7,
      maxZoom: 18,
      version: `${editionNum}.0.0`,
      edition: editionNum,
      updateNumber: 0,
      agency: producerCode,
      features,
      layerSummary,
      s100Meta,
      parsedNotes,
    };
  } finally {
    try {
      h5file?.close();
    } catch {
      // ignore close errors
    }
    try {
      mod.FS.unlink(vpath);
    } catch {
      // ignore unlink errors
    }
  }
}

// ============================================================================
// 2. Real S-122 / S-124 / S-127 / S-131 GML Parser (powered by fast-xml-parser)
// ============================================================================

function resolveGmlAxisOrder(srsNameRaw: unknown, inheritedLatLon: boolean): boolean {
  if (typeof srsNameRaw !== "string" || !srsNameRaw.trim()) return inheritedLatLon;
  const srs = srsNameRaw.trim().toUpperCase();
  if (srs.includes("CRS84") || srs.includes("CRS:84") || srs.includes("OGC:1.3:CRS84")) {
    return false;
  }
  if (srs.includes("4326")) {
    return true;
  }
  return inheritedLatLon;
}

function resolveSrsDimension(node: Record<string, unknown>, inheritedDim: number): number {
  const raw = node["@_srsDimension"];
  if (raw !== undefined) {
    const n = Number(raw);
    if (n === 2 || n === 3) return n;
  }
  return inheritedDim;
}

function parsePosList(raw: unknown, latLonOrder: boolean, srsDimension = 2): number[][] {
  if (raw === undefined || raw === null) return [];
  let dim = srsDimension;
  let text: string;
  if (typeof raw === "object") {
    const rec = raw as Record<string, unknown>;
    dim = resolveSrsDimension(rec, dim);
    text = "#text" in rec ? String(rec["#text"]) : "";
  } else {
    text = String(raw);
  }
  const nums = text
    .trim()
    .split(/[\s,]+/)
    .map(Number)
    .filter(Number.isFinite);
  const step = dim === 3 ? 3 : 2;
  const coords: number[][] = [];
  for (let i = 0; i + 1 < nums.length; i += step) {
    const a = nums[i];
    const b = nums[i + 1];
    const lon = latLonOrder ? b : a;
    const lat = latLonOrder ? a : b;
    if (lon >= -180 && lon <= 180 && lat >= -90 && lat <= 90) {
      coords.push([lon, lat]);
    }
  }
  return coords;
}

function closeRing(ring: number[][]): number[][] | null {
  if (ring.length < 3) return null;
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) {
    ring.push([...first]);
  }
  return ring.length >= 4 ? ring : null;
}

function extractLinearRingCoords(
  ringContainer: unknown,
  latLonOrder: boolean,
  srsDimension: number
): number[][] | null {
  if (!ringContainer || typeof ringContainer !== "object") return null;
  const obj = ringContainer as Record<string, unknown>;
  const lr = (obj.LinearRing ?? obj.Ring ?? obj) as Record<string, unknown> | undefined;
  if (!lr || typeof lr !== "object") return null;
  const localLatLon = resolveGmlAxisOrder(lr["@_srsName"], latLonOrder);
  const localDim = resolveSrsDimension(lr, srsDimension);

  if (lr.posList !== undefined) {
    return closeRing(parsePosList(lr.posList, localLatLon, localDim));
  }
  if (lr.pos !== undefined) {
    const pts = asArray(lr.pos).flatMap(p => parsePosList(p, localLatLon, localDim));
    return closeRing(pts);
  }
  if (lr.coordinates !== undefined) {
    return closeRing(parsePosList(lr.coordinates, localLatLon, localDim));
  }
  return null;
}

function extractPolygonRings(
  polyNode: Record<string, unknown>,
  latLonOrder: boolean,
  srsDimension: number
): number[][][] | null {
  const localLatLon = resolveGmlAxisOrder(polyNode["@_srsName"], latLonOrder);
  const localDim = resolveSrsDimension(polyNode, srsDimension);
  const extRing = extractLinearRingCoords(polyNode.exterior, localLatLon, localDim);
  if (!extRing) return null;

  const rings: number[][][] = [extRing];
  for (const interior of asArray(polyNode.interior)) {
    const hole = extractLinearRingCoords(interior, localLatLon, localDim);
    if (hole) rings.push(hole);
  }
  return rings;
}

type GmlGeometry = {
  type: "Point" | "LineString" | "Polygon" | "MultiPolygon";
  coordinates: unknown;
};

function extractGmlGeometries(
  node: unknown,
  latLonOrder: boolean,
  srsDimension = 2,
  depth = 0
): GmlGeometry[] {
  if (!node || typeof node !== "object" || depth > 12) return [];
  const obj = node as Record<string, unknown>;
  const localLatLon = resolveGmlAxisOrder(obj["@_srsName"], latLonOrder);
  const localDim = resolveSrsDimension(obj, srsDimension);
  const out: GmlGeometry[] = [];

  if (obj.Point) {
    for (const pt of asArray(obj.Point)) {
      if (!pt || typeof pt !== "object") continue;
      const rec = pt as Record<string, unknown>;
      const pLatLon = resolveGmlAxisOrder(rec["@_srsName"], localLatLon);
      const pDim = resolveSrsDimension(rec, localDim);
      const coords = parsePosList(rec.pos ?? rec.coordinates, pLatLon, pDim);
      if (coords.length > 0) out.push({ type: "Point", coordinates: coords[0] });
    }
  }

  if (obj.LineString) {
    for (const ls of asArray(obj.LineString)) {
      if (!ls || typeof ls !== "object") continue;
      const rec = ls as Record<string, unknown>;
      const lLatLon = resolveGmlAxisOrder(rec["@_srsName"], localLatLon);
      const lDim = resolveSrsDimension(rec, localDim);
      const coords =
        rec.posList !== undefined
          ? parsePosList(rec.posList, lLatLon, lDim)
          : asArray(rec.pos).flatMap(p => parsePosList(p, lLatLon, lDim));
      if (coords.length >= 2) out.push({ type: "LineString", coordinates: coords });
    }
  }

  if (obj.Curve) {
    for (const curve of asArray(obj.Curve)) {
      if (!curve || typeof curve !== "object") continue;
      const rec = curve as Record<string, unknown>;
      const cLatLon = resolveGmlAxisOrder(rec["@_srsName"], localLatLon);
      const cDim = resolveSrsDimension(rec, localDim);
      const segs = (rec.segments as Record<string, unknown> | undefined)?.LineStringSegment;
      const merged: number[][] = [];
      for (const seg of asArray(segs)) {
        if (!seg || typeof seg !== "object") continue;
        const sRec = seg as Record<string, unknown>;
        const segCoords =
          sRec.posList !== undefined
            ? parsePosList(sRec.posList, cLatLon, cDim)
            : asArray(sRec.pos).flatMap(p => parsePosList(p, cLatLon, cDim));
        for (const pt of segCoords) {
          const prev = merged[merged.length - 1];
          if (!prev || prev[0] !== pt[0] || prev[1] !== pt[1]) merged.push(pt);
        }
      }
      if (merged.length >= 2) out.push({ type: "LineString", coordinates: merged });
    }
  }

  if (obj.Polygon) {
    for (const poly of asArray(obj.Polygon)) {
      if (!poly || typeof poly !== "object") continue;
      const rings = extractPolygonRings(poly as Record<string, unknown>, localLatLon, localDim);
      if (rings) out.push({ type: "Polygon", coordinates: rings });
    }
  }

  if (obj.Surface) {
    for (const surf of asArray(obj.Surface)) {
      if (!surf || typeof surf !== "object") continue;
      const rec = surf as Record<string, unknown>;
      const sLatLon = resolveGmlAxisOrder(rec["@_srsName"], localLatLon);
      const sDim = resolveSrsDimension(rec, localDim);
      const patches = (rec.patches as Record<string, unknown> | undefined)?.PolygonPatch;
      const polys: number[][][][] = [];
      for (const patch of asArray(patches)) {
        if (!patch || typeof patch !== "object") continue;
        const rings = extractPolygonRings(patch as Record<string, unknown>, sLatLon, sDim);
        if (rings) polys.push(rings);
      }
      if (polys.length === 1) {
        out.push({ type: "Polygon", coordinates: polys[0] });
      } else if (polys.length > 1) {
        out.push({ type: "MultiPolygon", coordinates: polys });
      }
    }
  }

  // Multi-geometry containers (MultiPoint, MultiCurve, MultiLineString, MultiSurface, MultiPolygon)
  for (const multiKey of ["MultiPoint", "MultiCurve", "MultiLineString", "MultiSurface", "MultiPolygon"]) {
    if (obj[multiKey]) {
      for (const item of asArray(obj[multiKey])) {
        if (!item || typeof item !== "object") continue;
        const mRec = item as Record<string, unknown>;
        const mLatLon = resolveGmlAxisOrder(mRec["@_srsName"], localLatLon);
        const mDim = resolveSrsDimension(mRec, localDim);
        const nested = extractGmlGeometries(mRec, mLatLon, mDim, depth + 1);
        if (
          (multiKey === "MultiSurface" || multiKey === "MultiPolygon") &&
          nested.length > 1 &&
          nested.every(g => g.type === "Polygon")
        ) {
          out.push({
            type: "MultiPolygon",
            coordinates: nested.map(g => g.coordinates as number[][][]),
          });
        } else {
          out.push(...nested);
        }
      }
    }
  }

  if (out.length > 0) return out;

  // Recurse into geometry wrappers like <geometry>, <surfaceProperty>, <pointProperty>, <curveMember>, <surfaceMember>
  for (const [k, v] of Object.entries(obj)) {
    if (k.startsWith("@_")) continue;
    for (const child of asArray(v)) {
      if (child && typeof child === "object") {
        out.push(...extractGmlGeometries(child, localLatLon, localDim, depth + 1));
      }
    }
  }
  return out;
}

function mapS100FeatureNameToLayer(featureTag: string, format: ChartFormat): string {
  const upper = featureTag.toUpperCase();
  if (upper.includes("WARNING") || upper.includes("NAVWARN") || format === "S-124") return "NAVWNG";
  if (upper.includes("PROTECTED") || upper.includes("MPA") || format === "S-122") return "MPAARE";
  if (upper.includes("RESTRICT")) return "RESARE";
  if (upper.includes("ANCHOR")) return "ACHARE";
  if (upper.includes("FAIRWAY") || upper.includes("TRAFFIC")) return "FAIRWY";
  if (upper.includes("LIGHT")) return "LIGHTS";
  if (upper.includes("BUOY")) return "BOYLAT";
  if (upper.includes("WRECK") || upper.includes("OBSTRUCTION")) return "WRECKS";
  if (upper.includes("SOUNDING")) return "SOUNDG";
  return "NAVWNG";
}

export function parseS100GmlBuffer(
  buffer: Buffer,
  filename: string
): ParsedDatasetResult {
  const xmlText = buffer.toString("utf-8").trim();
  if (!xmlText.startsWith("<")) {
    throw new Error(`文件 "${filename}" 不是有效的 XML/GML 文档`);
  }
  assertSafeXml(xmlText, filename);

  const parsedObj = xmlParser.parse(xmlText) as Record<string, unknown>;
  const rootKey = Object.keys(parsedObj).find(k => !k.startsWith("?"));
  if (!rootKey) {
    throw new Error(`GML 文件 "${filename}" 缺少根节点`);
  }
  const root = parsedObj[rootKey] as Record<string, unknown>;

  const dsInfo = (root.DatasetIdentificationInformation ??
    root.datasetIdentificationInformation ??
    {}) as Record<string, unknown>;

  const specStr = String(
    dsInfo.productSpecification ?? dsInfo.encodingSpecification ?? xmlText.slice(0, 600)
  );
  const format = detectS100FormatFromSpec(specStr, filename);
  const title = String(dsInfo.datasetTitle ?? filename.replace(/\.[^.]+$/, ""));
  const fileId = String(dsInfo.datasetFileIdentifier ?? filename);
  const edition = Number(dsInfo.datasetEdition ?? 1) || 1;
  const issueDate = String(dsInfo.datasetReferenceDate ?? "");

  const boundedBy = root.boundedBy as Record<string, unknown> | undefined;
  const envelope = boundedBy?.Envelope as Record<string, unknown> | undefined;
  const srsName = String(envelope?.["@_srsName"] ?? "EPSG:4326");
  const rootLatLonOrder = resolveGmlAxisOrder(srsName, true);
  const rootDim = envelope ? resolveSrsDimension(envelope, 2) : 2;

  const features: ParsedFeatureInput[] = [];
  const layerSummary: Record<string, number> = {};
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;

  const memberBuckets: Array<{ tag: string; node: Record<string, unknown> }> = [];
  const collectMembers = (container: Record<string, unknown>) => {
    for (const key of ["member", "featureMember", "imember"]) {
      for (const item of asArray(container[key])) {
        if (item && typeof item === "object") {
          for (const [ftTag, ftVal] of Object.entries(item as Record<string, unknown>)) {
            if (ftTag.startsWith("@_")) continue;
            for (const fNode of asArray(ftVal)) {
              if (fNode && typeof fNode === "object") {
                memberBuckets.push({ tag: ftTag, node: fNode as Record<string, unknown> });
              }
            }
          }
        }
      }
    }
    if (container.members && typeof container.members === "object") {
      for (const [ftTag, ftVal] of Object.entries(container.members as Record<string, unknown>)) {
        if (ftTag.startsWith("@_")) continue;
        for (const fNode of asArray(ftVal)) {
          if (fNode && typeof fNode === "object") {
            memberBuckets.push({ tag: ftTag, node: fNode as Record<string, unknown> });
          }
        }
      }
    }
  };
  collectMembers(root);

  memberBuckets.forEach(({ tag, node }, idx) => {
    const geoms = extractGmlGeometries(node, rootLatLonOrder, rootDim);
    if (geoms.length === 0) return;

    const layerCode = mapS100FeatureNameToLayer(tag, format);
    const props: Record<string, unknown> = {
      OBJL: layerCode,
      PRODUCT: format,
      S100_FEATURE_TYPE: tag,
    };

    for (const [k, v] of Object.entries(node)) {
      if (k.startsWith("@_") || k.toLowerCase().includes("geometry")) continue;
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
        props[k] = v;
      } else if (v && typeof v === "object" && !Array.isArray(v)) {
        const sub = v as Record<string, unknown>;
        if (typeof sub.name === "string") props[k] = sub.name;
        else if (typeof sub.text === "string") props[k] = sub.text;
        else if (typeof sub["#text"] === "string") props[k] = sub["#text"];
      }
    }

    const displayName = String(
      props.featureName ??
        props.warningTitle ??
        props.title ??
        props.name ??
        props.warningType ??
        `${tag} #${idx + 1}`
    );

    geoms.forEach((geom, gIdx) => {
      const bbox = computeGeometryBbox(geom);
      if (!bbox.every(Number.isFinite)) return;
      minLon = Math.min(minLon, bbox[0]);
      minLat = Math.min(minLat, bbox[1]);
      maxLon = Math.max(maxLon, bbox[2]);
      maxLat = Math.max(maxLat, bbox[3]);

      const baseUid = String(node["@_id"] ?? `${format}_${idx + 1}`);
      layerSummary[layerCode] = (layerSummary[layerCode] ?? 0) + 1;
      features.push({
        layerCode,
        featureUid: geoms.length > 1 ? `${baseUid}_${gIdx + 1}` : baseUid,
        name: displayName,
        geometryType: geom.type,
        geometry: geom,
        properties: props,
        minLon: bbox[0],
        minLat: bbox[1],
        maxLon: bbox[2],
        maxLat: bbox[3],
      });
    });
  });

  if (!Number.isFinite(minLon) && envelope) {
    const lo = parsePosList(envelope.lowerCorner, rootLatLonOrder, rootDim)[0];
    const hi = parsePosList(envelope.upperCorner, rootLatLonOrder, rootDim)[0];
    if (lo && hi) {
      minLon = Math.min(lo[0], hi[0]);
      minLat = Math.min(lo[1], hi[1]);
      maxLon = Math.max(lo[0], hi[0]);
      maxLat = Math.max(lo[1], hi[1]);
    }
  }

  if (features.length === 0 || !Number.isFinite(minLon)) {
    throw new Error(`GML 文件 "${filename}" 未包含有效的空间要素或有效地理范围`);
  }

  if (minLon === maxLon) {
    minLon = Math.max(-180, minLon - 0.01);
    maxLon = Math.min(180, maxLon + 0.01);
  }
  if (minLat === maxLat) {
    minLat = Math.max(-85, minLat - 0.01);
    maxLat = Math.min(85, maxLat + 0.01);
  }

  const s100Meta: S100CatalogMetadata = {
    productSpec: `${format} (IHO S-100 GML)`,
    encoding: "GML",
    horizontalDatum: "EPSG:4326",
    issueDate: issueDate || undefined,
    datasetFiles: [filename],
  };

  return {
    code: sanitizeCode(fileId, format.replace("-", "")),
    name: title,
    description: `IHO ${format} GML 海事信息数据集（解析 ${features.length} 个空间要素），支持 WMS/WMTS/WFS 实时发布。`,
    format,
    scaleBand: "coastal",
    compilationScale: 100000,
    crs: "EPSG:4326",
    bbox: [minLon, minLat, maxLon, maxLat],
    minZoom: 4,
    maxZoom: 16,
    version: `${edition}.0.0`,
    edition,
    updateNumber: 0,
    agency: String(dsInfo.datasetProducer ?? "IHO S-100 GML 发布源"),
    features,
    layerSummary,
    s100Meta,
    parsedNotes: [
      `成功解析 IHO ${format} GML 文档：共提取 ${features.length} 个要素`,
      `识别物标图层：${Object.keys(layerSummary).join(", ") || "无"}`,
      `坐标参考：${srsName}`,
    ],
  };
}

// ============================================================================
// 3. S-101 ENC ISO/IEC 8211 Parser (+ Optional Native GDAL ogr2ogr Bridge)
// ============================================================================

function tryDecodeWithGdal(buffer: Buffer, filename: string): ParsedDatasetResult | null {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "chartpub-s101-"));
  const safeBase = path.basename(filename).replace(/[^A-Za-z0-9._-]/g, "_") || "s101.000";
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
        format: "S-101",
        s100Meta: {
          productSpec: "INT.IHO.S-101.2.0",
          encoding: "ISO8211",
          horizontalDatum: "EPSG:4326",
          datasetFiles: [filename],
        },
        parsedNotes: [
          `已通过容器内置 GDAL/OGR S-101 驱动完整解码 ${gj.features.length} 个 S-101 矢量要素`,
          ...gj.parsedNotes,
        ],
      };
    }
  } catch {
    // GDAL not installed in lightweight runtime
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
  return null;
}

export function parseS101Buffer(buffer: Buffer, filename: string): ParsedDatasetResult {
  // Strictly validate ISO/IEC 8211 leader BEFORE invoking GDAL or metadata inspection
  const leader = hasValidIso8211Leader(buffer);
  if (!leader.valid) {
    throw new Error(
      `文件 "${filename}" 不是有效的 IHO S-101 ISO/IEC 8211 二进制文件（记录头校验失败）`
    );
  }

  // 1. Prefer full GDAL/OGR decoding when GDAL is available in the server container
  const gdalDecoded = tryDecodeWithGdal(buffer, filename);
  if (gdalDecoded) return gdalDecoded;

  // 2. Native ISO/IEC 8211 leader & DSID/DSSI header inspection
  const probe = buffer.subarray(0, Math.min(buffer.length, 16384)).toString("latin1");
  const dsnmMatch = probe.match(/101[A-Z0-9]{4,14}/);
  const scaleMatch = probe.match(/(?:CSCL|optimumDisplayScale)[^\d]{0,8}(\d{4,7})/i);
  const edtnMatch = probe.match(/(?:EDTN|editionNumber)[^\d]{0,6}(\d{1,3})/i);
  const updnMatch = probe.match(/(?:UPDN|updateNumber)[^\d]{0,6}(\d{1,3})/i);
  const bboxMatch = probe.match(
    /BBOX[=:](-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/
  );

  const code = sanitizeCode(dsnmMatch?.[0] ?? filename, "101CN");
  const compilationScale = scaleMatch ? Number(scaleMatch[1]) : 45000;
  const edition = edtnMatch ? Number(edtnMatch[1]) : 1;
  const updateNumber = updnMatch ? Number(updnMatch[1]) : 0;

  let bbox: BBox | null = null;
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
      `S-101 电子海图 "${filename}" (${code}) 已通过 ISO/IEC 8211 校验，但当前轻量运行环境未安装 GDAL 3.9+ 驱动，且文件头未包含显式地理范围 (BBOX)。为避免输出错误的地理位置，请在部署环境启用 GDAL 后导入完整 S-101 矢量图幅。`
    );
  }

  const ring = [
    [bbox[0], bbox[1]],
    [bbox[2], bbox[1]],
    [bbox[2], bbox[3]],
    [bbox[0], bbox[3]],
    [bbox[0], bbox[1]],
  ];

  const features: ParsedFeatureInput[] = [
    {
      layerCode: "DEPARE",
      featureUid: `${code}_COVERAGE`,
      name: `${code} S-101 图幅覆盖范围（需 GDAL 解码矢量）`,
      geometryType: "Polygon",
      geometry: { type: "Polygon", coordinates: [ring] },
      properties: {
        OBJL: "DEPARE",
        PRODUCT: "S-101",
        METADATA_ONLY: true,
        GDAL_REQUIRED: true,
        ISO8211_VALID: true,
      },
      minLon: bbox[0],
      minLat: bbox[1],
      maxLon: bbox[2],
      maxLat: bbox[3],
    },
  ];

  const s100Meta: S100CatalogMetadata = {
    productSpec: "INT.IHO.S-101.2.0",
    encoding: "ISO8211",
    featureCatalogueVersion: "2.0.0",
    portrayalCatalogueVersion: "2.0.0",
    horizontalDatum: "EPSG:4326",
    datasetFiles: [filename],
  };

  return {
    code,
    name: `S-101 电子海图 ${code}`,
    description: `IHO S-101 ISO/IEC 8211 电子海图数据集（Edition ${edition} / Update ${updateNumber}，比例尺 1:${compilationScale.toLocaleString()}，完整矢量解码需 GDAL 3.9+）。`,
    format: "S-101",
    scaleBand: inferScaleBand(compilationScale),
    compilationScale,
    crs: "EPSG:4326",
    bbox,
    minZoom: 6,
    maxZoom: 16,
    version: `${edition}.${updateNumber}.0`,
    edition,
    updateNumber,
    agency: "中国海事局 (S-101 ENC)",
    features,
    layerSummary: { DEPARE: 1 },
    s100Meta,
    parsedNotes: [
      `验证通过 ISO/IEC 8211 记录头，识别为 S-101 电子海图 ${code}`,
      `当前轻量环境未安装 GDAL 3.9+，仅保留真实地理范围元数据包络 · 比例尺 1:${compilationScale.toLocaleString()} · 版本 Ed.${edition}/Upd.${updateNumber}`,
    ],
  };
}

// ============================================================================
// 4. Real S-100 Exchange Set (.zip with CATALOG.XML) Parser (powered by jszip)
// ============================================================================

const ALLOWED_ZIP_DATA_EXTS = new Set([
  ".h5",
  ".hdf5",
  ".gml",
  ".xml",
  ".000",
  ".s101",
  ".geojson",
  ".json",
]);

function checkZipEntryMetadata(
  entry: JSZip.JSZipObject,
  runningTotal: number
): number {
  if (entry.name.includes("..") || path.isAbsolute(entry.name)) {
    throw new Error(`ZIP 压缩包包含非法路径遍历条目: ${entry.name}`);
  }
  const internal = (entry as unknown as {
    _data?: { uncompressedSize?: number; compressedSize?: number };
  })._data;
  const uncompressed = internal?.uncompressedSize ?? 0;
  const compressed = internal?.compressedSize ?? 0;
  if (uncompressed > MAX_ZIP_ENTRY_BYTES) {
    throw new Error(
      `ZIP 条目 "${entry.name}" 解压体积 (${Math.round(uncompressed / 1024 / 1024)} MB) 超过单文件上限 (50 MB)`
    );
  }
  if (compressed > 0 && uncompressed > 1024 * 1024 && uncompressed / compressed > MAX_ZIP_COMPRESSION_RATIO) {
    throw new Error(
      `ZIP 条目 "${entry.name}" 压缩比异常 (${Math.round(uncompressed / compressed)}:1)，疑似 ZIP 炸弹，已拒绝`
    );
  }
  const nextTotal = runningTotal + uncompressed;
  if (nextTotal > MAX_ZIP_TOTAL_BYTES) {
    throw new Error(`ZIP 交换集总解压体积超过安全上限 (${MAX_ZIP_TOTAL_BYTES / 1024 / 1024} MB)`);
  }
  return nextTotal;
}

export async function parseS100ExchangeSetZip(
  buffer: Buffer,
  filename: string
): Promise<ParsedDatasetResult> {
  // Check ZIP local file header magic: PK\x03\x04 or empty archive PK\x05\x06
  if (
    buffer.length < 4 ||
    buffer[0] !== 0x50 ||
    buffer[1] !== 0x4b ||
    (buffer[2] !== 0x03 && buffer[2] !== 0x05)
  ) {
    throw new Error(`文件 "${filename}" 不是有效的 ZIP 交换集压缩包`);
  }

  const zip = await JSZip.loadAsync(buffer);
  const allEntries = Object.values(zip.files).filter(f => !f.dir);
  if (allEntries.length > MAX_ZIP_ENTRIES) {
    throw new Error(`ZIP 交换集文件数量 (${allEntries.length}) 超过上限 (${MAX_ZIP_ENTRIES})`);
  }

  let totalExpandedBytes = 0;
  for (const entry of allEntries) {
    totalExpandedBytes = checkZipEntryMetadata(entry, totalExpandedBytes);
  }

  const catalogEntry = allEntries.find(
    f => path.basename(f.name).toUpperCase() === "CATALOG.XML"
  );

  let exchangeCatalogueId = sanitizeCode(filename, "S100EX");
  let productSpec = "S-100 Exchange Set";
  let fcVersion: string | undefined;
  let pcVersion: string | undefined;
  let producerCode: string | undefined;
  let issueDate: string | undefined;
  const catalogNotes: string[] = [];

  if (catalogEntry) {
    const catBuf = await catalogEntry.async("nodebuffer");
    if (catBuf.length > MAX_ZIP_ENTRY_BYTES) {
      throw new Error("CATALOG.XML 超过体积上限");
    }
    const catXml = catBuf.toString("utf-8");
    assertSafeXml(catXml, "CATALOG.XML");
    const catObj = xmlParser.parse(catXml) as Record<string, unknown>;
    const rootKey = Object.keys(catObj).find(k => !k.startsWith("?"));
    const catRoot = (rootKey ? catObj[rootKey] : {}) as Record<string, unknown>;

    const ident = (catRoot.identifier ?? {}) as Record<string, unknown>;
    if (ident.identifier) exchangeCatalogueId = String(ident.identifier);
    if (ident.dateTime) issueDate = String(ident.dateTime);

    const contact = (catRoot.contact ?? {}) as Record<string, unknown>;
    if (contact.organization) producerCode = String(contact.organization);

    const dsMetaBlock = (catRoot.datasetDiscoveryMetadata ?? {}) as Record<string, unknown>;
    const dsMetas = asArray(
      dsMetaBlock.S100_DatasetDiscoveryMetadata ??
        dsMetaBlock.DatasetDiscoveryMetadata ??
        dsMetaBlock
    ) as Record<string, unknown>[];
    for (const dm of dsMetas) {
      const ps = dm.productSpecification as Record<string, unknown> | undefined;
      if (ps?.name || ps?.productIdentifier) {
        productSpec = String(ps.productIdentifier ?? ps.name);
        if (ps.version) productSpec += ` v${ps.version}`;
        break;
      }
    }

    const catBlock = (catRoot.catalogueDiscoveryMetadata ?? {}) as Record<string, unknown>;
    const catEntries = asArray(
      catBlock.S100_CatalogueDiscoveryMetadata ?? catBlock.CatalogueDiscoveryMetadata
    ) as Record<string, unknown>[];
    for (const ce of catEntries) {
      const scope = String(ce.catalogueScope ?? ce.purpose ?? "").toLowerCase();
      const ver = ce.versionNumber ? String(ce.versionNumber) : undefined;
      if (scope.includes("feature")) fcVersion = ver ?? "1.0";
      if (scope.includes("portrayal")) pcVersion = ver ?? "1.0";
    }

    catalogNotes.push(
      `解析 CATALOG.XML 交换集清单：ID=${exchangeCatalogueId}，产品规范=${productSpec}`
    );
  } else {
    catalogNotes.push("ZIP 压缩包内未发现 CATALOG.XML，直接扫描内部 S-100 数据文件");
  }

  // Filter supported extensions BEFORE decompressing to avoid wasted CPU/RAM on non-data files
  const datasetFiles: string[] = [];
  const subResults: Array<{ sourceBase: string; result: ParsedDatasetResult }> = [];
  let actualReadBytes = 0;

  for (const entry of allEntries) {
    const base = path.basename(entry.name);
    const upper = base.toUpperCase();
    if (upper === "CATALOG.XML" || base.startsWith(".") || upper.endsWith(".SIGN")) continue;

    const ext = path.extname(base).toLowerCase();
    if (!ALLOWED_ZIP_DATA_EXTS.has(ext)) continue;
    if (ext === ".xml" && (upper.includes("CATALOG") || upper.includes("FC_") || upper.includes("PC_"))) {
      continue;
    }

    const content = await entry.async("nodebuffer");
    actualReadBytes += content.length;
    if (content.length > MAX_ZIP_ENTRY_BYTES || actualReadBytes > MAX_ZIP_TOTAL_BYTES) {
      throw new Error(`ZIP 交换集实际解压内容超过安全上限 (${MAX_ZIP_TOTAL_BYTES / 1024 / 1024} MB)`);
    }

    if (ext === ".h5" || ext === ".hdf5") {
      datasetFiles.push(entry.name);
      subResults.push({ sourceBase: base, result: await parseS100Hdf5Buffer(content, base) });
    } else if (ext === ".gml" || ext === ".xml") {
      try {
        const res = parseS100GmlBuffer(content, base);
        if (res.features.length > 0) {
          datasetFiles.push(entry.name);
          subResults.push({ sourceBase: base, result: res });
        }
      } catch (err) {
        // Re-throw security violations (XXE/DOCTYPE); ignore non-GML support XML files
        if (err instanceof Error && err.message.includes("DOCTYPE/ENTITY")) {
          throw err;
        }
      }
    } else if (ext === ".000" || ext === ".s101") {
      datasetFiles.push(entry.name);
      subResults.push({ sourceBase: base, result: parseS101Buffer(content, base) });
    } else if (ext === ".geojson" || ext === ".json") {
      datasetFiles.push(entry.name);
      subResults.push({ sourceBase: base, result: parseGeoJsonBuffer(content, base) });
    }
  }

  if (subResults.length === 0) {
    throw new Error(
      `S-100 交换集 "${filename}" 中未找到可解析的数据文件（支持 .h5 / .gml / .000 / .s101 / .geojson）`
    );
  }

  const primary = subResults[0].result;
  const mergedFeatures: ParsedFeatureInput[] = [];
  const mergedLayers: Record<string, number> = {};
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;

  for (let sIdx = 0; sIdx < subResults.length; sIdx++) {
    const { sourceBase, result: r } = subResults[sIdx];
    const uidPrefix = subResults.length > 1 ? `${sanitizeCode(sourceBase, `F${sIdx + 1}`)}:` : "";
    minLon = Math.min(minLon, r.bbox[0]);
    minLat = Math.min(minLat, r.bbox[1]);
    maxLon = Math.max(maxLon, r.bbox[2]);
    maxLat = Math.max(maxLat, r.bbox[3]);
    for (const f of r.features) {
      mergedFeatures.push({
        ...f,
        featureUid: `${uidPrefix}${f.featureUid}`.slice(0, 64),
      });
      mergedLayers[f.layerCode] = (mergedLayers[f.layerCode] ?? 0) + 1;
    }
  }

  const finalFormat =
    subResults.length === 1
      ? primary.format
      : detectS100FormatFromSpec(productSpec, filename);

  const s100Meta: S100CatalogMetadata = {
    productSpec,
    encoding: "EXCHANGE_SET",
    exchangeCatalogueId,
    featureCatalogueVersion: fcVersion ?? primary.s100Meta?.featureCatalogueVersion,
    portrayalCatalogueVersion: pcVersion ?? primary.s100Meta?.portrayalCatalogueVersion,
    verticalDatum: primary.s100Meta?.verticalDatum,
    horizontalDatum: primary.crs,
    gridDimensions: primary.s100Meta?.gridDimensions,
    datasetFiles,
    producerCode: producerCode ?? primary.agency,
    issueDate: issueDate ?? primary.s100Meta?.issueDate,
  };

  return {
    code: sanitizeCode(exchangeCatalogueId || primary.code, "S100"),
    name: `${finalFormat} 交换集 · ${filename.replace(/\.zip$/i, "")}`,
    description: `IHO S-100 标准交换集（包含 ${datasetFiles.length} 个数据文件，合并 ${mergedFeatures.length} 个海事要素），已通过 CATALOG.XML 自动入库。`,
    format: finalFormat,
    scaleBand: primary.scaleBand,
    compilationScale: primary.compilationScale,
    crs: primary.crs,
    bbox: [minLon, minLat, maxLon, maxLat],
    minZoom: primary.minZoom,
    maxZoom: primary.maxZoom,
    version: primary.version,
    edition: primary.edition,
    updateNumber: primary.updateNumber,
    agency: producerCode ?? primary.agency,
    features: mergedFeatures,
    layerSummary: mergedLayers,
    s100Meta,
    parsedNotes: [
      ...catalogNotes,
      `提取子数据集文件 (${datasetFiles.length})：${datasetFiles.join(", ")}`,
      ...subResults.flatMap(({ result: r }) => r.parsedNotes.slice(0, 1)),
    ],
  };
}
