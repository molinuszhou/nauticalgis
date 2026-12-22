import fs from "node:fs";
import path from "node:path";
import { renderAsync, Resvg } from "@resvg/resvg-js";

export const RENDERER_VERSION = "2.3";
import type { ChartFeature } from "../../drizzle/schema";
import type { S52Palette, S52RenderOptions } from "../../shared/nautical";
import { lonLatToMercator, type BBox } from "./projections";

interface PaletteColors {
  bg: string;
  deepWater: string;
  medDeep: string;
  medShallow: string;
  veryShallow: string;
  intertidal: string;
  land: string;
  landStroke: string;
  coastline: string;
  contour: string;
  safetyContour: string;
  dangerFill: string;
  fairwayFill: string;
  fairwayStroke: string;
  anchorageFill: string;
  anchorageStroke: string;
  restrictedFill: string;
  restrictedStroke: string;
  soundingSafe: string;
  soundingShallow: string;
  textPrimary: string;
  textMuted: string;
  textHalo: string;
  lightRed: string;
  lightGreen: string;
  lightYellow: string;
  lightMagenta: string;
  currentLow: string;
  currentMed: string;
  currentHigh: string;
  wreckColor: string;
  gridLine: string;
}

const PALETTES: Record<S52Palette, PaletteColors> = {
  day: {
    bg: "#f5fbff",
    deepWater: "#f5fbff",
    medDeep: "#d3ecfa",
    medShallow: "#9cd0f0",
    veryShallow: "#6ab6e6",
    intertidal: "#a3cfa0",
    land: "#e3d49e",
    landStroke: "#9c8a57",
    coastline: "#4d4129",
    contour: "#6c92ad",
    safetyContour: "#092c4d",
    dangerFill: "rgba(106, 182, 230, 0.72)",
    fairwayFill: "rgba(255, 255, 255, 0.32)",
    fairwayStroke: "#b8289e",
    anchorageFill: "rgba(184, 40, 158, 0.08)",
    anchorageStroke: "#b8289e",
    restrictedFill: "rgba(217, 70, 239, 0.12)",
    restrictedStroke: "#c026d3",
    soundingSafe: "#2e4b62",
    soundingShallow: "#0b1f33",
    textPrimary: "#11283d",
    textMuted: "#3f627d",
    textHalo: "rgba(245, 251, 255, 0.90)",
    lightRed: "#dc2626",
    lightGreen: "#16a34a",
    lightYellow: "#d97706",
    lightMagenta: "#c026d3",
    currentLow: "#0284c7",
    currentMed: "#d97706",
    currentHigh: "#dc2626",
    wreckColor: "#111827",
    gridLine: "rgba(15, 76, 129, 0.22)",
  },
  dusk: {
    bg: "#0b1e2e",
    deepWater: "#0b1e2e",
    medDeep: "#112d44",
    medShallow: "#184161",
    veryShallow: "#215880",
    intertidal: "#35533e",
    land: "#544a35",
    landStroke: "#7d6f52",
    coastline: "#9e9070",
    contour: "#487c9e",
    safetyContour: "#38bdf8",
    dangerFill: "rgba(33, 88, 128, 0.78)",
    fairwayFill: "rgba(56, 189, 248, 0.08)",
    fairwayStroke: "#d946ef",
    anchorageFill: "rgba(217, 70, 239, 0.12)",
    anchorageStroke: "#e879f9",
    restrictedFill: "rgba(232, 121, 249, 0.14)",
    restrictedStroke: "#f0abfc",
    soundingSafe: "#89b7d6",
    soundingShallow: "#f8fafc",
    textPrimary: "#e2f1fc",
    textMuted: "#8cb4d1",
    textHalo: "rgba(11, 30, 46, 0.90)",
    lightRed: "#f87171",
    lightGreen: "#4ade80",
    lightYellow: "#fbbf24",
    lightMagenta: "#e879f9",
    currentLow: "#38bdf8",
    currentMed: "#fbbf24",
    currentHigh: "#f87171",
    wreckColor: "#fca5a5",
    gridLine: "rgba(125, 211, 252, 0.18)",
  },
  night: {
    bg: "#040b14",
    deepWater: "#040b14",
    medDeep: "#071524",
    medShallow: "#0c2338",
    veryShallow: "#123452",
    intertidal: "#1b3022",
    land: "#242016",
    landStroke: "#4a422f",
    coastline: "#6b6046",
    contour: "#295878",
    safetyContour: "#0ea5e9",
    dangerFill: "rgba(18, 52, 82, 0.82)",
    fairwayFill: "rgba(14, 165, 233, 0.08)",
    fairwayStroke: "#c026d3",
    anchorageFill: "rgba(192, 38, 211, 0.12)",
    anchorageStroke: "#d946ef",
    restrictedFill: "rgba(217, 70, 239, 0.14)",
    restrictedStroke: "#e879f9",
    soundingSafe: "#5a8eb3",
    soundingShallow: "#bae6fd",
    textPrimary: "#cce6f8",
    textMuted: "#6895b8",
    textHalo: "rgba(4, 11, 20, 0.92)",
    lightRed: "#ef4444",
    lightGreen: "#22c55e",
    lightYellow: "#f59e0b",
    lightMagenta: "#e879f9",
    currentLow: "#0ea5e9",
    currentMed: "#f59e0b",
    currentHigh: "#ef4444",
    wreckColor: "#f87171",
    gridLine: "rgba(56, 189, 248, 0.14)",
  },
};

// Locate bundled LiberationSans font for portable rendering in both Sandbox and Docker
const FONT_CANDIDATES = [
  path.resolve(process.cwd(), "server/assets/fonts/LiberationSans-Regular.ttf"),
  "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
];

let resolvedFontFiles: string[] | null = null;
function getFontFiles(): string[] {
  if (resolvedFontFiles !== null) return resolvedFontFiles;
  resolvedFontFiles = FONT_CANDIDATES.filter(p => {
    try {
      return fs.existsSync(p);
    } catch {
      return false;
    }
  });
  return resolvedFontFiles;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Filter label to ASCII/safe characters if system CJK fonts aren't available;
 * in Sandbox system CJK fonts are available, and we prefer concise maritime codes/numbers.
 */
function formatMaritimeLabel(raw: string | null | undefined): string {
  if (!raw) return "";
  return escapeXml(raw.slice(0, 28));
}

const S57_LITCHR_MAP: Record<number, string> = {
  1: "F",
  2: "Fl",
  3: "LFl",
  4: "Q",
  5: "VQ",
  6: "UQ",
  7: "Iso",
  8: "Oc",
  9: "IQ",
  10: "IVQ",
  11: "IUQ",
  12: "Mo",
  13: "FFl",
  14: "Fl+LFl",
  15: "OcFl",
  17: "Al.Oc",
  18: "Al.LFl",
  19: "Al.Fl",
  25: "Q+LFl",
  26: "VQ+LFl",
  28: "Al",
};

function mapSingleS57Color(
  token: string,
  pal: PaletteColors
): { color: string; abbr: string } | null {
  const t = token.trim().toLowerCase();
  if (!t) return null;
  if (t === "1" || t === "white") return { color: pal.lightYellow, abbr: "W" };
  if (t === "2" || t === "black") return { color: pal.textPrimary, abbr: "B" };
  if (t === "3" || t === "red") return { color: pal.lightRed, abbr: "R" };
  if (t === "4" || t === "green") return { color: pal.lightGreen, abbr: "G" };
  if (t === "5" || t === "blue") return { color: pal.safetyContour, abbr: "Bu" };
  if (t === "6" || t === "yellow") return { color: pal.lightYellow, abbr: "Y" };
  if (t === "9" || t === "amber" || t === "11" || t === "orange") {
    return { color: pal.lightYellow, abbr: "Or" };
  }
  if (t === "10" || t === "violet" || t === "12" || t === "magenta") {
    return { color: pal.lightMagenta, abbr: "M" };
  }
  return null;
}

export function decodeS57Color(
  raw: unknown,
  pal: PaletteColors,
  fallback?: string
): { primary: string; secondary?: string; abbr?: string } {
  const str = raw === null || raw === undefined ? "" : String(raw).trim();
  if (str) {
    const tokens = str
      .split(",")
      .map(s => mapSingleS57Color(s, pal))
      .filter((x): x is { color: string; abbr: string } => x !== null);
    if (tokens.length > 0) {
      const secondary = tokens.find(t => t.color !== tokens[0].color)?.color;
      return {
        primary: tokens[0].color,
        secondary,
        abbr: tokens[0].abbr,
      };
    }
  }
  return {
    primary: fallback ?? pal.lightRed,
    secondary: undefined,
    abbr: undefined,
  };
}

export function formatLightCharacteristic(props: Record<string, unknown>): string {
  const rawChar = props.LITCHR;
  if (rawChar === null || rawChar === undefined || String(rawChar).trim() === "") {
    return "";
  }
  const strChar = String(rawChar).trim();
  const numericChar = Number(strChar);
  const isNumeric = /^\d+$/.test(strChar) && Number.isFinite(numericChar);
  if (!isNumeric) {
    return strChar;
  }

  const charCode = S57_LITCHR_MAP[numericChar];
  if (!charCode) return "";

  const sigGrpRaw = props.SIGGRP === null || props.SIGGRP === undefined ? "" : String(props.SIGGRP).trim();
  const sigGrpClean = sigGrpRaw && sigGrpRaw !== "(1)" ? sigGrpRaw : "";

  const colorToken = String(props.COLOUR ?? "").split(",")[0]?.trim().toLowerCase() ?? "";
  let colorLetter = "";
  if (colorToken === "3" || colorToken === "red") colorLetter = "R";
  else if (colorToken === "4" || colorToken === "green") colorLetter = "G";
  else if (colorToken === "6" || colorToken === "yellow" || colorToken === "9" || colorToken === "amber") {
    colorLetter = "Y";
  } else if ((colorToken === "1" || colorToken === "white") && charCode === "F") {
    colorLetter = "W";
  }

  const sigPerNum = Number(props.SIGPER);
  const sigPerPart = Number.isFinite(sigPerNum) && sigPerNum > 0 ? `${sigPerNum}s` : "";

  const valNmrNum = Number(props.VALNMR);
  const valNmrPart = Number.isFinite(valNmrNum) && valNmrNum > 0 ? `${valNmrNum}M` : "";

  return [`${charCode}${sigGrpClean}`, colorLetter, sigPerPart, valNmrPart].filter(Boolean).join(" ");
}

function formatSoundingValue(depth: number): { whole: number; frac: number; isDrying: boolean } {
  const isDrying = depth < 0;
  // Carry-safe tenth rounding (e.g. 12.96 -> 13.0, never 12.10)
  const absRounded10 = Math.round(Math.abs(depth) * 10);
  return {
    whole: Math.floor(absRounded10 / 10),
    frac: absRounded10 % 10,
    isDrying,
  };
}

function extractShortAidLabel(props: Record<string, unknown>): string {
  if (props.CODE) return String(props.CODE);
  const objnam = String(props.OBJNAM ?? "").trim();
  if (!objnam) return "";
  const m = objnam.match(/(?:Buoy|Light|Beacon|Mark)\s+([A-Z0-9-]+)$/i);
  return m ? m[1] : "";
}

export interface RenderRequest {
  bbox4326: BBox;
  width: number;
  height: number;
  crs: "EPSG:3857" | "EPSG:4326";
  transparent: boolean;
  features: ChartFeature[];
  datasetBbox: BBox;
  options: S52RenderOptions;
  zoomHint?: number;
}

export function renderChartSvg(req: RenderRequest): string {
  const { bbox4326, width, height, crs, transparent, features, options } = req;
  const pal = PALETTES[options.palette] ?? PALETTES.day;
  const enabled = new Set(options.enabledLayers);
  // Keep BCNLAT visible for existing persisted services that still hold the legacy 16-layer list
  const bcnlatEnabled =
    enabled.has("BCNLAT") ||
    (enabled.has("BOYLAT") && enabled.has("LIGHTS") && enabled.size === 16);

  // Coordinate projector (lon, lat) -> (px, py)
  let minX: number;
  let minY: number;
  let maxX: number;
  let maxY: number;

  if (crs === "EPSG:3857") {
    [minX, minY] = lonLatToMercator(bbox4326[0], bbox4326[1]);
    [maxX, maxY] = lonLatToMercator(bbox4326[2], bbox4326[3]);
  } else {
    [minX, minY, maxX, maxY] = bbox4326;
  }

  const spanX = Math.max(1e-9, maxX - minX);
  const spanY = Math.max(1e-9, maxY - minY);
  const pxPerUnitX = width / spanX;
  const pxPerUnitY = height / spanY;

  const project = (lon: number, lat: number): [number, number] => {
    const [gx, gy] = crs === "EPSG:3857" ? lonLatToMercator(lon, lat) : [lon, lat];
    const px = (gx - minX) * pxPerUnitX;
    const py = (maxY - gy) * pxPerUnitY;
    return [px, py];
  };

  // World-space pixel grid cell key so thinning density is identical across adjacent tiles
  const worldCellKey = (lon: number, lat: number, cellW: number, cellH: number): string => {
    const [gx, gy] = crs === "EPSG:3857" ? lonLatToMercator(lon, lat) : [lon, lat];
    return `${Math.floor((gx * pxPerUnitX) / cellW)}:${Math.floor((-gy * pxPerUnitY) / cellH)}`;
  };

  const drawHaloText = (
    x: number,
    y: number,
    content: string,
    opts: {
      fill: string;
      fontSize: number;
      fontWeight?: "normal" | "bold";
      textAnchor?: "start" | "middle" | "end";
      haloWidth?: number;
      isRawXml?: boolean;
      underline?: boolean;
    }
  ): string => {
    const anchor = opts.textAnchor ?? "start";
    const weight = opts.fontWeight ?? "normal";
    const haloW = opts.haloWidth ?? 2.4;
    const body = opts.isRawXml ? content : escapeXml(content);
    const decor = opts.underline ? ` text-decoration="underline"` : "";
    const common = `x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-family="Liberation Sans, sans-serif" font-size="${opts.fontSize}" font-weight="${weight}" text-anchor="${anchor}"${decor}`;
    return `<text ${common} fill="none" stroke="${pal.textHalo}" stroke-width="${haloW}" stroke-linejoin="round">${body}</text><text ${common} fill="${opts.fill}">${body}</text>`;
  };

  const ringToPath = (ring: number[][]): string => {
    if (!ring.length) return "";
    let d = "";
    for (let i = 0; i < ring.length; i++) {
      const [px, py] = project(ring[i][0], ring[i][1]);
      d += `${i === 0 ? "M" : "L"}${px.toFixed(1)} ${py.toFixed(1)} `;
    }
    return d + "Z";
  };

  const lineToPath = (coords: number[][]): string => {
    if (!coords.length) return "";
    let d = "";
    for (let i = 0; i < coords.length; i++) {
      const [px, py] = project(coords[i][0], coords[i][1]);
      d += `${i === 0 ? "M" : "L"}${px.toFixed(1)} ${py.toFixed(1)} `;
    }
    return d;
  };

  const polyToPath = (geom: ChartFeature["geometry"]): string => {
    if (geom.type === "Polygon") {
      return (geom.coordinates as number[][][]).map(ringToPath).join(" ");
    }
    if (geom.type === "MultiPolygon") {
      return (geom.coordinates as number[][][][])
        .map(poly => poly.map(ringToPath).join(" "))
        .join(" ");
    }
    return "";
  };

  // Estimate effective zoom level from longitudinal span
  const lonSpan = Math.max(0.0001, bbox4326[2] - bbox4326[0]);
  const effectiveZoom =
    req.zoomHint ?? Math.round(Math.log2((360 / lonSpan) * (width / 256)));

  // Group features by S-57 layer for strict maritime display order
  const byLayer = new Map<string, ChartFeature[]>();
  for (const f of features) {
    const layerEnabled = f.layerCode === "BCNLAT" ? bcnlatEnabled : enabled.has(f.layerCode);
    if (!layerEnabled) continue;
    const arr = byLayer.get(f.layerCode);
    if (arr) arr.push(f);
    else byLayer.set(f.layerCode, [f]);
  }

  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
  );

  // Hatching pattern for restricted areas
  parts.push(`<defs>
    <pattern id="resHatch" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <line x1="0" y1="0" x2="0" y2="10" stroke="${pal.restrictedStroke}" stroke-width="1.2" stroke-opacity="0.45"/>
    </pattern>
    <pattern id="navWarnHatch" width="10" height="10" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
      <line x1="0" y1="0" x2="0" y2="10" stroke="${pal.lightYellow}" stroke-width="1.4" stroke-opacity="0.55"/>
    </pattern>
  </defs>`);

  // Background fill only for opaque renders; transparent overlays rely strictly on real feature geometry
  if (!transparent) {
    parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="${pal.bg}"/>`);
  }

  // 0. S-102 BATHYG (High-Resolution Bathymetry Coverage color-ramped grid)
  for (const f of byLayer.get("BATHYG") ?? []) {
    const depth = Number(f.properties.DEPTH ?? f.properties.VALSOU ?? 12);
    const d = polyToPath(f.geometry);
    if (!d) continue;
    // Continuous S-102 bathymetric color ramp sensitive to safetyContour and drying heights
    let cellFill = pal.deepWater;
    if (depth <= 0) {
      cellFill = pal.intertidal;
    } else if (depth < options.shallowContour) {
      cellFill = pal.veryShallow;
    } else if (depth < options.safetyContour) {
      cellFill = pal.medShallow;
    } else if (depth < options.deepContour) {
      cellFill = pal.medDeep;
    } else {
      cellFill = pal.deepWater;
    }
    parts.push(
      `<path d="${d}" fill="${cellFill}" fill-rule="evenodd" fill-opacity="${transparent ? "0.9" : "1"}" stroke="${cellFill}" stroke-width="0.35"/>`
    );
  }

  // 0b. S-104 WTRLVL (Water Level / Tide Elevation Grid)
  for (const f of byLayer.get("WTRLVL") ?? []) {
    const wl = Number(f.properties.WATER_LEVEL ?? 0);
    const d = polyToPath(f.geometry);
    if (!d) continue;
    const fill = wl >= 1.5 ? "#0ea5e9" : wl >= 0.5 ? "#38bdf8" : wl >= 0 ? "#7dd3fc" : "#f59e0b";
    parts.push(
      `<path d="${d}" fill="${fill}" fill-rule="evenodd" fill-opacity="0.32" stroke="${fill}" stroke-width="0.7" stroke-opacity="0.65"/>`
    );
  }

  // 1. DEPARE (Depth Areas) sorted deepest to shallowest so intertidal/shallow overlay deep cleanly
  const depAreas = [...(byLayer.get("DEPARE") ?? [])].sort((a, b) => {
    const d2a = Number(a.properties.DRVAL2 ?? Number(a.properties.DRVAL1 ?? 0) + 5);
    const d2b = Number(b.properties.DRVAL2 ?? Number(b.properties.DRVAL1 ?? 0) + 5);
    if (d2b !== d2a) return d2b - d2a;
    const d1a = Number(a.properties.DRVAL1 ?? 0);
    const d1b = Number(b.properties.DRVAL1 ?? 0);
    return d1b - d1a;
  });
  for (const f of depAreas) {
    const drval1 = Number(f.properties.DRVAL1 ?? 0);
    const drval2 = Number(f.properties.DRVAL2 ?? drval1 + 5);
    let fill = pal.deepWater;
    if (drval2 <= 0) {
      fill = pal.intertidal;
    } else if (drval2 <= options.shallowContour || drval1 < options.shallowContour) {
      fill = pal.veryShallow;
    } else if (drval1 < options.safetyContour) {
      fill = pal.medShallow;
    } else if (drval1 < options.deepContour) {
      fill = pal.medDeep;
    }
    const d = polyToPath(f.geometry);
    if (d) {
      parts.push(
        `<path d="${d}" fill="${fill}" fill-rule="evenodd" fill-opacity="${transparent ? "0.9" : "1"}" stroke="${fill}" stroke-width="0.4" stroke-linejoin="round"/>`
      );
    }
  }

  // 2. FAIRWY (Fairways & Deep Channels)
  for (const f of byLayer.get("FAIRWY") ?? []) {
    const d = polyToPath(f.geometry);
    if (d) {
      parts.push(
        `<path d="${d}" fill="${pal.fairwayFill}" fill-rule="evenodd" stroke="${pal.fairwayStroke}" stroke-width="1.4" stroke-dasharray="7 4"/>`
      );
    } else if (f.geometry.type === "LineString") {
      const ld = lineToPath(f.geometry.coordinates as number[][]);
      parts.push(
        `<path d="${ld}" fill="none" stroke="${pal.fairwayStroke}" stroke-width="2.2" stroke-dasharray="10 5" stroke-opacity="0.85"/>`
      );
    }
  }

  // 3. ACHARE (Anchorage Areas)
  for (const f of byLayer.get("ACHARE") ?? []) {
    const d = polyToPath(f.geometry);
    if (d) {
      parts.push(
        `<path d="${d}" fill="${pal.anchorageFill}" fill-rule="evenodd" stroke="${pal.anchorageStroke}" stroke-width="1.3" stroke-dasharray="4 3"/>`
      );
      // Draw classic nautical anchor icon at centroid
      const [cx, cy] = project((f.minLon + f.maxLon) / 2, (f.minLat + f.maxLat) / 2);
      if (cx >= -20 && cx <= width + 20 && cy >= -20 && cy <= height + 20) {
        parts.push(
          `<g transform="translate(${cx.toFixed(1)},${cy.toFixed(1)})" stroke="${pal.anchorageStroke}" fill="none" stroke-width="1.3">
            <circle cx="0" cy="-5" r="2"/>
            <line x1="0" y1="-3" x2="0" y2="6"/>
            <line x1="-4" y1="-1" x2="4" y2="-1"/>
            <path d="M-5 3 Q0 8 5 3"/>
          </g>`
        );
      }
    }
  }

  // 4. RESARE (Restricted / Caution Zones)
  for (const f of byLayer.get("RESARE") ?? []) {
    const d = polyToPath(f.geometry);
    if (d) {
      parts.push(
        `<path d="${d}" fill="url(#resHatch)" fill-rule="evenodd" stroke="${pal.restrictedStroke}" stroke-width="1.5" stroke-dasharray="6 3 2 3"/>`
      );
    }
  }

  // 4b. S-122 MPAARE (Marine Protected Areas)
  const placedMpaLabels: Array<[number, number]> = [];
  for (const f of byLayer.get("MPAARE") ?? []) {
    const d = polyToPath(f.geometry);
    if (d) {
      parts.push(
        `<path d="${d}" fill="${pal.lightGreen}" fill-rule="evenodd" fill-opacity="0.16" stroke="${pal.lightGreen}" stroke-width="1.6" stroke-dasharray="7 4" stroke-linejoin="round"/>`
      );
      if (options.showLabels && effectiveZoom >= 7) {
        const [x1, y1] = project(f.minLon, f.maxLat);
        const [x2, y2] = project(f.maxLon, f.minLat);
        const polyW = Math.abs(x2 - x1);
        const polyH = Math.abs(y2 - y1);
        const cx = (x1 + x2) / 2;
        const cy = (y1 + y2) / 2;
        const overlaps = placedMpaLabels.some(
          ([lx, ly]) => Math.abs(lx - cx) < 38 && Math.abs(ly - cy) < 16
        );
        if (
          polyW >= 34 &&
          polyH >= 18 &&
          !overlaps &&
          cx > 16 &&
          cx < width - 16 &&
          cy > 14 &&
          cy < height - 14
        ) {
          placedMpaLabels.push([cx, cy]);
          parts.push(
            drawHaloText(cx, cy, "MPA", {
              fill: pal.lightGreen,
              fontSize: 9,
              fontWeight: "bold",
              textAnchor: "middle",
              haloWidth: 2.8,
            })
          );
        }
      }
    }
  }

  // 4c. S-124 NAVWNG (Navigational Warning Zones & Point Alerts)
  for (const f of byLayer.get("NAVWNG") ?? []) {
    const d = polyToPath(f.geometry);
    if (d) {
      parts.push(
        `<path d="${d}" fill="url(#navWarnHatch)" fill-rule="evenodd" stroke="${pal.lightYellow}" stroke-width="2" stroke-dasharray="6 3"/>`
      );
    } else if (f.geometry.type === "LineString") {
      const ld = lineToPath(f.geometry.coordinates as number[][]);
      parts.push(
        `<path d="${ld}" fill="none" stroke="${pal.lightYellow}" stroke-width="2.4" stroke-dasharray="6 3"/>`
      );
    }
    const [cx, cy] =
      f.geometry.type === "Point"
        ? project(
            (f.geometry.coordinates as [number, number])[0],
            (f.geometry.coordinates as [number, number])[1]
          )
        : project((f.minLon + f.maxLon) / 2, (f.minLat + f.maxLat) / 2);
    if (cx >= -16 && cx <= width + 16 && cy >= -16 && cy <= height + 16) {
      parts.push(
        `<g transform="translate(${cx.toFixed(1)},${cy.toFixed(1)})">
          <path d="M0 -8 L7.5 6 L-7.5 6 Z" fill="${pal.lightYellow}" stroke="${pal.bg}" stroke-width="1"/>
          <line x1="0" y1="-3" x2="0" y2="1.8" stroke="${pal.bg}" stroke-width="1.5"/>
          <circle cx="0" cy="4" r="0.9" fill="${pal.bg}"/>
        </g>`
      );
    }
  }

  // 4d. S-111 CURRNT (Surface Current Velocity Arrows)
  const occupiedCurrentCells = new Set<string>();
  const placedCurrentLabels: Array<[number, number]> = [];
  for (const f of byLayer.get("CURRNT") ?? []) {
    if (f.geometry.type !== "Point") continue;
    const [lon, lat] = f.geometry.coordinates as [number, number];
    const [px, py] = project(lon, lat);
    if (px < -18 || px > width + 18 || py < -18 || py > height + 18) continue;
    // Thin dense current grids seamlessly in world pixel space (~28px cell)
    const cellKey = worldCellKey(lon, lat, 28, 28);
    if (occupiedCurrentCells.has(cellKey)) continue;
    occupiedCurrentCells.add(cellKey);
    const speed = Number(f.properties.SPEED ?? 1.2);
    const dir = Number(f.properties.DIRECTION ?? 90);
    const arrowLen = Math.min(20, Math.max(10, 8.5 + speed * 3.8));
    const shaftW = Math.min(2.4, Math.max(1.5, 1.3 + speed * 0.25));
    const curColor =
      speed >= 2.5 ? pal.currentHigh : speed >= 1.5 ? pal.currentMed : pal.currentLow;
    const topY = -arrowLen / 2;
    const botY = arrowLen / 2;
    parts.push(
      `<g transform="translate(${px.toFixed(1)},${py.toFixed(1)}) rotate(${dir.toFixed(0)})">
        <line x1="0" y1="${botY.toFixed(1)}" x2="0" y2="${(topY + 4).toFixed(1)}" stroke="${curColor}" stroke-width="${shaftW.toFixed(1)}" stroke-linecap="round"/>
        <polygon points="0,${topY.toFixed(1)} -3.4,${(topY + 5.8).toFixed(1)} 3.4,${(topY + 5.8).toFixed(1)}" fill="${curColor}"/>
      </g>`
    );
    if (
      options.showLabels &&
      effectiveZoom >= 10 &&
      speed >= 0.1 &&
      px > 12 &&
      px < width - 36 &&
      py > 10 &&
      py < height - 10
    ) {
      const lx = px;
      const ly = py + arrowLen / 2 + 8;
      const overlaps = placedCurrentLabels.some(
        ([ox, oy]) => Math.abs(ox - lx) < 58 && Math.abs(oy - ly) < 34
      );
      if (!overlaps) {
        placedCurrentLabels.push([lx, ly]);
        parts.push(
          drawHaloText(lx, ly, `${speed.toFixed(1)}kn`, {
            fill: curColor,
            fontSize: 7.8,
            fontWeight: "bold",
            textAnchor: "middle",
            haloWidth: 2.2,
          })
        );
      }
    }
  }

  // 5. DEPCNT (Depth Contours)
  const depcntFeatures = byLayer.get("DEPCNT") ?? [];
  // S-52 rule: select exact safety contour if present, otherwise next deeper available contour
  const availableContours = Array.from(
    new Set(
      depcntFeatures
        .map(f => Number(f.properties.VALDCO))
        .filter(v => Number.isFinite(v))
    )
  ).sort((a, b) => a - b);
  const effectiveSafetyContour =
    availableContours.find(v => v >= options.safetyContour - 1e-6) ?? options.safetyContour;

  const placedContourLabels: Array<[number, number]> = [];
  for (const f of depcntFeatures) {
    if (f.geometry.type !== "LineString") continue;
    const valdco = Number(f.properties.VALDCO ?? 10);
    const isSafety = Math.abs(valdco - effectiveSafetyContour) < 1e-6;
    const ld = lineToPath(f.geometry.coordinates as number[][]);
    parts.push(
      `<path d="${ld}" fill="none" stroke="${isSafety ? pal.safetyContour : pal.contour}" stroke-width="${isSafety ? 2.3 : 0.95}" stroke-opacity="${isSafety ? 0.96 : 0.78}"/>`
    );
    if (options.showLabels && effectiveZoom >= 8) {
      const coords = f.geometry.coordinates as number[][];
      const mid = coords[Math.floor(coords.length / 2)];
      if (mid) {
        const [px, py] = project(mid[0], mid[1]);
        const overlaps = placedContourLabels.some(
          ([ox, oy]) => Math.abs(ox - px) < 44 && Math.abs(oy - py) < 18
        );
        if (!overlaps && px > 14 && px < width - 14 && py > 12 && py < height - 12) {
          placedContourLabels.push([px, py]);
          parts.push(
            drawHaloText(px, py - 2, `${valdco}m`, {
              fill: isSafety ? pal.safetyContour : pal.contour,
              fontSize: 8.5,
              fontWeight: isSafety ? "bold" : "normal",
              textAnchor: "middle",
              haloWidth: 2.4,
            })
          );
        }
      }
    }
  }

  // 6. LNDARE (Land Areas & Islands)
  for (const f of byLayer.get("LNDARE") ?? []) {
    const d = polyToPath(f.geometry);
    if (d) {
      parts.push(
        `<path d="${d}" fill="${pal.land}" fill-rule="evenodd" stroke="${pal.landStroke}" stroke-width="1.1"/>`
      );
    }
  }

  // 7. COALNE (Coastlines & Breakwaters)
  for (const f of byLayer.get("COALNE") ?? []) {
    if (f.geometry.type === "LineString") {
      const ld = lineToPath(f.geometry.coordinates as number[][]);
      parts.push(
        `<path d="${ld}" fill="none" stroke="${pal.coastline}" stroke-width="1.6" stroke-linecap="round"/>`
      );
    }
  }

  // 8. WRECKS (Submerged Wrecks & Obstructions)
  for (const f of byLayer.get("WRECKS") ?? []) {
    if (f.geometry.type !== "Point") continue;
    const [lon, lat] = f.geometry.coordinates as [number, number];
    const [px, py] = project(lon, lat);
    if (px < -15 || px > width + 15 || py < -15 || py > height + 15) continue;
    const rawValSou = f.properties.VALSOU;
    const valSou =
      rawValSou !== null && rawValSou !== undefined && rawValSou !== "" && Number.isFinite(Number(rawValSou))
        ? Number(rawValSou)
        : null;
    const catwrk = String(f.properties.CATWRK ?? "").toLowerCase();
    const showsHull = catwrk.includes("hull") || catwrk.includes("showing");
    const isDangerous =
      !showsHull && ((valSou !== null && valSou <= options.safetyContour) || catwrk.includes("dangerous"));

    if (showsHull) {
      parts.push(
        `<g transform="translate(${px.toFixed(1)},${py.toFixed(1)})">
          <path d="M-7 2 L-5 -2 L6 -2 L7 2 Z" fill="${pal.wreckColor}" stroke="${pal.textHalo}" stroke-width="0.6"/>
          <line x1="0" y1="-2" x2="0" y2="-7" stroke="${pal.wreckColor}" stroke-width="1.4"/>
          <line x1="-2.5" y1="-4.5" x2="2.5" y2="-4.5" stroke="${pal.wreckColor}" stroke-width="1.1"/>
        </g>`
      );
    } else if (valSou !== null) {
      const { whole, frac, isDrying } = formatSoundingValue(valSou);
      const ovalFill = isDangerous ? pal.dangerFill : "none";
      const labelXml = `${whole}${frac > 0 ? `<tspan font-size="6.8" dy="1.8">${frac}</tspan>` : ""}`;
      parts.push(
        `<ellipse cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" rx="10" ry="7" fill="${ovalFill}" stroke="${pal.contour}" stroke-width="1.1" stroke-dasharray="2 2"/>`
      );
      parts.push(
        drawHaloText(px, py + 3, labelXml, {
          fill: pal.wreckColor,
          fontSize: 9,
          fontWeight: "bold",
          textAnchor: "middle",
          haloWidth: 1.6,
          isRawXml: true,
          underline: isDrying,
        })
      );
    } else {
      parts.push(
        `<g transform="translate(${px.toFixed(1)},${py.toFixed(1)})" stroke="${pal.wreckColor}" stroke-width="1.3" fill="none">
          <ellipse cx="0" cy="0" rx="8.5" ry="5.5" fill="${isDangerous ? pal.dangerFill : "none"}" stroke="${pal.lightMagenta}" stroke-dasharray="2 2" stroke-width="1"/>
          <line x1="-6" y1="0" x2="6" y2="0"/>
          <line x1="0" y1="-4" x2="0" y2="4"/>
          <line x1="-3" y1="-2.5" x2="-3" y2="2.5"/>
          <line x1="3" y1="-2.5" x2="3" y2="2.5"/>
        </g>`
      );
    }
  }

  // 9. SOUNDG (Depth Soundings)
  if (options.showSoundings && effectiveZoom >= 7) {
    // Seamless world-pixel collision avoidance (24x18px cells) + cap for 50k datasets
    const occupied = new Set<string>();
    const MAX_SOUNDINGS_PER_TILE = 320;
    let renderedSoundings = 0;
    const sortedSoundings = [...(byLayer.get("SOUNDG") ?? [])].sort(
      (a, b) => Number(a.properties.VALSOU ?? 999) - Number(b.properties.VALSOU ?? 999)
    );
    for (const f of sortedSoundings) {
      if (renderedSoundings >= MAX_SOUNDINGS_PER_TILE) break;
      if (f.geometry.type !== "Point") continue;
      const [lon, lat] = f.geometry.coordinates as [number, number];
      const [px, py] = project(lon, lat);
      if (px < 6 || px > width - 6 || py < 6 || py > height - 6) continue;
      const cellKey = worldCellKey(lon, lat, 24, 18);
      if (occupied.has(cellKey)) continue;
      occupied.add(cellKey);
      renderedSoundings += 1;
      const depth = Number(f.properties.VALSOU ?? 10);
      const { whole, frac, isDrying } = formatSoundingValue(depth);
      const isShallow = depth <= options.safetyContour;
      const labelXml = `${whole}<tspan font-size="7.2" dy="1.8">${frac > 0 ? frac : ""}</tspan>`;
      parts.push(
        drawHaloText(px, py, labelXml, {
          fill: isShallow ? pal.soundingShallow : pal.soundingSafe,
          fontSize: isShallow ? 10 : 9.2,
          fontWeight: isShallow ? "bold" : "normal",
          textAnchor: "middle",
          haloWidth: 2.0,
          isRawXml: true,
          underline: isDrying,
        })
      );
    }
  }

  // Shared collision guard for aid-to-navigation labels
  const occupiedAidLabels: Array<[number, number]> = [];

  // 10. BOYLAT (Lateral Buoys — respects S-57 numeric COLOUR codes & shapes)
  for (const f of byLayer.get("BOYLAT") ?? []) {
    if (f.geometry.type !== "Point") continue;
    const [lon, lat] = f.geometry.coordinates as [number, number];
    const [px, py] = project(lon, lat);
    if (px < -12 || px > width + 12 || py < -12 || py > height + 12) continue;

    const catRaw = String(f.properties.CATLAM ?? "").trim().toLowerCase();
    const fallbackColor =
      catRaw === "2" || catRaw.includes("starboard") ? pal.lightGreen : pal.lightRed;
    const { primary: color, secondary } = decodeS57Color(f.properties.COLOUR, pal, fallbackColor);
    const shape = String(f.properties.BOYSHP ?? "").trim().toLowerCase();

    if (shape === "can" || shape === "2" || shape === "cylindrical") {
      parts.push(
        `<g transform="translate(${px.toFixed(1)},${py.toFixed(1)})">
          <rect x="-3.4" y="-7.5" width="6.8" height="6.8" rx="0.6" fill="${color}" stroke="${pal.textPrimary}" stroke-width="0.8"/>
          ${secondary ? `<rect x="-3.0" y="-5.1" width="6.0" height="2.2" fill="${secondary}"/>` : ""}
          <circle cx="0" cy="0" r="1.8" fill="${pal.textHalo}" stroke="${pal.textPrimary}" stroke-width="0.9"/>
        </g>`
      );
    } else if (shape === "conical" || shape === "1") {
      parts.push(
        `<g transform="translate(${px.toFixed(1)},${py.toFixed(1)})">
          <path d="M-4.2 -0.6 L0 -8.5 L4.2 -0.6 Z" fill="${color}" stroke="${pal.textPrimary}" stroke-width="0.8" stroke-linejoin="round"/>
          ${secondary ? `<line x1="-2.6" y1="-3.4" x2="2.6" y2="-3.4" stroke="${secondary}" stroke-width="1.8"/>` : ""}
          <circle cx="0" cy="0" r="1.8" fill="${pal.textHalo}" stroke="${pal.textPrimary}" stroke-width="0.9"/>
        </g>`
      );
    } else {
      parts.push(
        `<g transform="translate(${px.toFixed(1)},${py.toFixed(1)})">
          <path d="M-3 -0.6 L-1.6 -8.5 L1.6 -8.5 L3 -0.6 Z" fill="${color}" stroke="${pal.textPrimary}" stroke-width="0.75" stroke-linejoin="round"/>
          ${secondary ? `<line x1="-2.2" y1="-4.5" x2="2.2" y2="-4.5" stroke="${secondary}" stroke-width="1.8"/>` : ""}
          <circle cx="0" cy="0" r="2" fill="${pal.textHalo}" stroke="${pal.textPrimary}" stroke-width="0.9"/>
        </g>`
      );
    }

    if (options.showLabels && effectiveZoom >= 11) {
      const aidLabel = extractShortAidLabel(f.properties);
      if (aidLabel) {
        const lx = px + 6;
        const ly = py + 2;
        const overlaps = occupiedAidLabels.some(
          ([ox, oy]) => Math.abs(ox - lx) < 28 && Math.abs(oy - ly) < 12
        );
        if (!overlaps && lx > 4 && lx < width - 16 && ly > 8 && ly < height - 4) {
          occupiedAidLabels.push([lx, ly]);
          parts.push(
            drawHaloText(lx, ly, formatMaritimeLabel(aidLabel), {
              fill: pal.textMuted,
              fontSize: 8.2,
              fontWeight: "bold",
              haloWidth: 2.2,
              isRawXml: true,
            })
          );
        }
      }
    }
  }

  // 10b. BCNLAT (Fixed Lateral Beacons)
  for (const f of byLayer.get("BCNLAT") ?? []) {
    if (f.geometry.type !== "Point") continue;
    const [lon, lat] = f.geometry.coordinates as [number, number];
    const [px, py] = project(lon, lat);
    if (px < -12 || px > width + 12 || py < -12 || py > height + 12) continue;

    const catRaw = String(f.properties.CATLAM ?? "").trim().toLowerCase();
    const isStarboard = catRaw === "2" || catRaw.includes("starboard");
    const fallbackColor = isStarboard ? pal.lightGreen : pal.lightRed;
    const { primary: color, secondary } = decodeS57Color(f.properties.COLOUR, pal, fallbackColor);
    const useTriangle = isStarboard || color === pal.lightGreen;

    parts.push(
      `<g transform="translate(${px.toFixed(1)},${py.toFixed(1)})">
        <line x1="-4.5" y1="2" x2="4.5" y2="2" stroke="${pal.textPrimary}" stroke-width="1.4" stroke-linecap="round"/>
        <line x1="0" y1="2" x2="0" y2="-4.2" stroke="${pal.textPrimary}" stroke-width="1.6"/>
        ${
          useTriangle
            ? `<path d="M-3.8 -3.6 L0 -10.2 L3.8 -3.6 Z" fill="${color}" stroke="${pal.textPrimary}" stroke-width="0.75" stroke-linejoin="round"/>`
            : `<rect x="-3.3" y="-9.6" width="6.6" height="5.8" rx="0.4" fill="${color}" stroke="${pal.textPrimary}" stroke-width="0.75"/>`
        }
        ${secondary ? `<line x1="-2.4" y1="-6.6" x2="2.4" y2="-6.6" stroke="${secondary}" stroke-width="1.6"/>` : ""}
      </g>`
    );

    if (options.showLabels && effectiveZoom >= 11) {
      const aidLabel = extractShortAidLabel(f.properties);
      if (aidLabel) {
        const lx = px + 6;
        const ly = py - 2;
        const overlaps = occupiedAidLabels.some(
          ([ox, oy]) => Math.abs(ox - lx) < 28 && Math.abs(oy - ly) < 12
        );
        if (!overlaps && lx > 4 && lx < width - 16 && ly > 8 && ly < height - 4) {
          occupiedAidLabels.push([lx, ly]);
          parts.push(
            drawHaloText(lx, ly, formatMaritimeLabel(aidLabel), {
              fill: pal.textPrimary,
              fontSize: 8.2,
              fontWeight: "bold",
              haloWidth: 2.2,
              isRawXml: true,
            })
          );
        }
      }
    }
  }

  // 11. LIGHTS (Lighthouses & Beacons with S-52 Teardrop Flare & decoded characteristics)
  const lightFeatures = byLayer.get("LIGHTS") ?? [];
  const lightLabelMinZoom = lightFeatures.length < 15 ? 8 : 9;
  const occupiedLightLabels: Array<[number, number]> = [];
  for (const f of lightFeatures) {
    if (f.geometry.type !== "Point") continue;
    const [lon, lat] = f.geometry.coordinates as [number, number];
    const [px, py] = project(lon, lat);
    if (px < -20 || px > width + 20 || py < -20 || py > height + 20) continue;

    const { primary: flareColor } = decodeS57Color(f.properties.COLOUR, pal, pal.lightYellow);
    parts.push(
      `<g transform="translate(${px.toFixed(1)},${py.toFixed(1)})">
        <path d="M0,0 L12,-9 A6,6 0 0,1 16,-3 Z" fill="${flareColor}" fill-opacity="0.86" stroke="${pal.textHalo}" stroke-width="0.5"/>
        <circle cx="0" cy="0" r="3.2" fill="${pal.textPrimary}" stroke="${flareColor}" stroke-width="1.4"/>
      </g>`
    );
    if (options.showLabels && effectiveZoom >= lightLabelMinZoom) {
      const charText = formatLightCharacteristic(f.properties);
      if (charText) {
        const lx = px + 9;
        const ly = py + 10;
        const overlaps = occupiedLightLabels.some(
          ([ox, oy]) => Math.abs(ox - lx) < 52 && Math.abs(oy - ly) < 15
        );
        if (!overlaps && lx > 2 && lx < width - 24 && ly > 8 && ly < height - 4) {
          occupiedLightLabels.push([lx, ly]);
          parts.push(
            drawHaloText(lx, ly, formatMaritimeLabel(charText), {
              fill: pal.textPrimary,
              fontSize: 8.6,
              fontWeight: "bold",
              haloWidth: 2.6,
              isRawXml: true,
            })
          );
        }
      }
    }
  }

  // 12. Optional Lat/Lon Graticule
  if (options.showGrid) {
    const clampedMinLon = Math.max(-180, Math.min(180, bbox4326[0]));
    const clampedMaxLon = Math.max(-180, Math.min(180, bbox4326[2]));
    const clampedMinLat = Math.max(-90, Math.min(90, bbox4326[1]));
    const clampedMaxLat = Math.max(-90, Math.min(90, bbox4326[3]));
    const safeLonSpan = Math.max(1e-6, clampedMaxLon - clampedMinLon);
    const safeLatSpan = Math.max(1e-6, clampedMaxLat - clampedMinLat);
    const MAX_GRID_LINES = 48;
    const baseStep = safeLonSpan > 20 ? 5 : safeLonSpan > 2 ? 0.5 : safeLonSpan > 0.5 ? 0.1 : 0.05;
    const lonStep = Math.max(baseStep, safeLonSpan / MAX_GRID_LINES);
    const latStep = Math.max(baseStep, safeLatSpan / MAX_GRID_LINES);

    const startLon = Math.ceil(clampedMinLon / lonStep) * lonStep;
    const lonCount = Math.min(MAX_GRID_LINES, Math.floor((clampedMaxLon - startLon) / lonStep) + 1);
    for (let i = 0; i < lonCount; i++) {
      const lon = startLon + i * lonStep;
      if (lon >= clampedMaxLon) break;
      const [px] = project(lon, clampedMinLat);
      parts.push(
        `<line x1="${px.toFixed(1)}" y1="0" x2="${px.toFixed(1)}" y2="${height}" stroke="${pal.gridLine}" stroke-width="0.8" stroke-dasharray="3 3"/>`
      );
    }
    const startLat = Math.ceil(clampedMinLat / latStep) * latStep;
    const latCount = Math.min(MAX_GRID_LINES, Math.floor((clampedMaxLat - startLat) / latStep) + 1);
    for (let i = 0; i < latCount; i++) {
      const lat = startLat + i * latStep;
      if (lat >= clampedMaxLat) break;
      const [, py] = project(clampedMinLon, lat);
      parts.push(
        `<line x1="0" y1="${py.toFixed(1)}" x2="${width}" y2="${py.toFixed(1)}" stroke="${pal.gridLine}" stroke-width="0.8" stroke-dasharray="3 3"/>`
      );
    }
  }

  parts.push(`</svg>`);
  return parts.join("");
}

export function renderChartPng(req: RenderRequest): Buffer {
  const svg = renderChartSvg(req);
  const resvg = new Resvg(svg, {
    fitTo: {
      mode: "width",
      value: req.width,
    },
    font: {
      fontFiles: getFontFiles(),
      loadSystemFonts: true,
      defaultFontFamily: "Liberation Sans",
    },
  });
  const rendered = resvg.render();
  return Buffer.from(rendered.asPng());
}

/**
 * Non-blocking PNG rasterization using libuv worker thread pool via @resvg/resvg-js renderAsync.
 */
export async function renderChartPngAsync(req: RenderRequest): Promise<Buffer> {
  const svg = renderChartSvg(req);
  const rendered = await renderAsync(svg, {
    fitTo: {
      mode: "width",
      value: req.width,
    },
    font: {
      fontFiles: getFontFiles(),
      loadSystemFonts: true,
      defaultFontFamily: "Liberation Sans",
    },
  });
  return Buffer.from(rendered.asPng());
}
