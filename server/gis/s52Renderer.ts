import fs from "node:fs";
import path from "node:path";
import { renderAsync, Resvg } from "@resvg/resvg-js";

export const RENDERER_VERSION = "2.2";
import type { ChartFeature } from "../../drizzle/schema";
import type { S52Palette, S52RenderOptions } from "../../shared/nautical";
import { lonLatToMercator, type BBox } from "./projections";

interface PaletteColors {
  bg: string;
  deepWater: string;
  medDeep: string;
  medShallow: string;
  veryShallow: string;
  land: string;
  landStroke: string;
  coastline: string;
  contour: string;
  safetyContour: string;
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
  lightRed: string;
  lightGreen: string;
  lightYellow: string;
  lightMagenta: string;
  wreckColor: string;
  gridLine: string;
}

const PALETTES: Record<S52Palette, PaletteColors> = {
  day: {
    bg: "#eef7fc",
    deepWater: "#eaf5fc",
    medDeep: "#cbe7f8",
    medShallow: "#9ad0f0",
    veryShallow: "#6bb8e8",
    land: "#e4d5a7",
    landStroke: "#a4915e",
    coastline: "#635432",
    contour: "#4682a9",
    safetyContour: "#0c3c68",
    fairwayFill: "rgba(255, 255, 255, 0.35)",
    fairwayStroke: "#b8289e",
    anchorageFill: "rgba(184, 40, 158, 0.08)",
    anchorageStroke: "#b8289e",
    restrictedFill: "rgba(217, 70, 239, 0.12)",
    restrictedStroke: "#c026d3",
    soundingSafe: "#2e4b62",
    soundingShallow: "#0b1f33",
    textPrimary: "#11283d",
    textMuted: "#3f627d",
    lightRed: "#dc2626",
    lightGreen: "#16a34a",
    lightYellow: "#d97706",
    lightMagenta: "#c026d3",
    wreckColor: "#111827",
    gridLine: "rgba(15, 76, 129, 0.22)",
  },
  dusk: {
    bg: "#0e2436",
    deepWater: "#0e2436",
    medDeep: "#13334c",
    medShallow: "#1a4668",
    veryShallow: "#235c84",
    land: "#574d38",
    landStroke: "#807356",
    coastline: "#9e9071",
    contour: "#4987ad",
    safetyContour: "#38bdf8",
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
    lightRed: "#f87171",
    lightGreen: "#4ade80",
    lightYellow: "#fbbf24",
    lightMagenta: "#e879f9",
    wreckColor: "#fca5a5",
    gridLine: "rgba(125, 211, 252, 0.18)",
  },
  night: {
    bg: "#050d16",
    deepWater: "#050d16",
    medDeep: "#081726",
    medShallow: "#0c243a",
    veryShallow: "#123452",
    land: "#262218",
    landStroke: "#4d4531",
    coastline: "#695f46",
    contour: "#2c5f80",
    safetyContour: "#0ea5e9",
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
    lightRed: "#ef4444",
    lightGreen: "#22c55e",
    lightYellow: "#f59e0b",
    lightMagenta: "#e879f9",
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
  const { bbox4326, width, height, crs, transparent, features, datasetBbox, options } = req;
  const pal = PALETTES[options.palette] ?? PALETTES.day;
  const enabled = new Set(options.enabledLayers);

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

  const project = (lon: number, lat: number): [number, number] => {
    const [gx, gy] = crs === "EPSG:3857" ? lonLatToMercator(lon, lat) : [lon, lat];
    const px = ((gx - minX) / spanX) * width;
    const py = ((maxY - gy) / spanY) * height;
    return [px, py];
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
    if (!enabled.has(f.layerCode)) continue;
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

  // Background fill (within dataset bbox if transparent, or full canvas if opaque)
  if (!transparent) {
    parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="${pal.bg}"/>`);
  }

  // Draw dataset coverage sea tint inside datasetBbox so chart footprint is unmistakably crisp
  // Only paint sea tint when the dataset actually carries base-chart depth/land features;
  // thematic overlays (S-122 MPA, S-124 Warnings, S-111 Currents, S-104 Water Level) stay transparent.
  const hasDepare = (byLayer.get("DEPARE")?.length ?? 0) > 0;
  const hasLndare = (byLayer.get("LNDARE")?.length ?? 0) > 0;
  const hasBathyg = (byLayer.get("BATHYG")?.length ?? 0) > 0;
  const hasBaseChart = hasDepare || hasLndare || hasBathyg;
  const [dsX1, dsY1] = project(datasetBbox[0], datasetBbox[3]);
  const [dsX2, dsY2] = project(datasetBbox[2], datasetBbox[1]);
  const rx = Math.max(-4, Math.min(width + 4, dsX1));
  const ry = Math.max(-4, Math.min(height + 4, dsY1));
  const rw = Math.max(0, Math.min(width + 4, dsX2) - rx);
  const rh = Math.max(0, Math.min(height + 4, dsY2) - ry);
  if (rw > 0 && rh > 0 && enabled.has("DEPARE") && hasBaseChart) {
    parts.push(
      `<rect x="${rx.toFixed(1)}" y="${ry.toFixed(1)}" width="${rw.toFixed(1)}" height="${rh.toFixed(1)}" fill="${pal.deepWater}" fill-opacity="${transparent ? (hasBathyg ? "0.45" : "0.86") : "1"}" stroke="${pal.contour}" stroke-opacity="0.35" stroke-width="1"/>`
    );
  }

  // 0. S-102 BATHYG (High-Resolution Bathymetry Coverage color-ramped grid)
  for (const f of byLayer.get("BATHYG") ?? []) {
    const depth = Number(f.properties.DEPTH ?? f.properties.VALSOU ?? 12);
    const d = polyToPath(f.geometry);
    if (!d) continue;
    // Continuous S-102 bathymetric color ramp sensitive to safetyContour
    let cellFill = pal.deepWater;
    if (depth < options.shallowContour) {
      cellFill = options.palette === "day" ? "#4ea8de" : options.palette === "dusk" ? "#2d6a94" : "#1a4870";
    } else if (depth < options.safetyContour) {
      cellFill = options.palette === "day" ? "#72bce8" : options.palette === "dusk" ? "#21557a" : "#123859";
    } else if (depth < options.deepContour) {
      cellFill = options.palette === "day" ? "#a8d8f2" : options.palette === "dusk" ? "#16405e" : "#0b243b";
    } else {
      cellFill = options.palette === "day" ? "#d6eefb" : options.palette === "dusk" ? "#0f2c42" : "#061422";
    }
    parts.push(
      `<path d="${d}" fill="${cellFill}" fill-opacity="${transparent ? "0.9" : "1"}" stroke="${pal.contour}" stroke-width="0.35" stroke-opacity="0.35"/>`
    );
  }

  // 0b. S-104 WTRLVL (Water Level / Tide Elevation Grid)
  for (const f of byLayer.get("WTRLVL") ?? []) {
    const wl = Number(f.properties.WATER_LEVEL ?? 0);
    const d = polyToPath(f.geometry);
    if (!d) continue;
    const fill = wl >= 1.5 ? "#0ea5e9" : wl >= 0.5 ? "#38bdf8" : wl >= 0 ? "#7dd3fc" : "#f59e0b";
    parts.push(
      `<path d="${d}" fill="${fill}" fill-opacity="0.32" stroke="${fill}" stroke-width="0.7" stroke-opacity="0.65"/>`
    );
  }

  // 1. DEPARE (Depth Areas) sorted deepest to shallowest so shallow overlays deep cleanly
  const depAreas = [...(byLayer.get("DEPARE") ?? [])].sort((a, b) => {
    const da = Number(a.properties.DRVAL1 ?? 0);
    const db = Number(b.properties.DRVAL1 ?? 0);
    return db - da;
  });
  for (const f of depAreas) {
    const drval1 = Number(f.properties.DRVAL1 ?? 0);
    const drval2 = Number(f.properties.DRVAL2 ?? drval1 + 5);
    const midDepth = (drval1 + drval2) / 2;
    let fill = pal.deepWater;
    if (drval2 <= options.shallowContour || midDepth < options.shallowContour) {
      fill = pal.veryShallow;
    } else if (drval1 < options.safetyContour) {
      fill = pal.medShallow;
    } else if (drval1 < options.deepContour) {
      fill = pal.medDeep;
    }
    const d = polyToPath(f.geometry);
    if (d) {
      parts.push(
        `<path d="${d}" fill="${fill}" fill-opacity="${transparent ? "0.88" : "1"}" stroke="${pal.contour}" stroke-width="0.6" stroke-opacity="0.5"/>`
      );
    }
  }

  // 2. FAIRWY (Fairways & Deep Channels)
  for (const f of byLayer.get("FAIRWY") ?? []) {
    const d = polyToPath(f.geometry);
    if (d) {
      parts.push(
        `<path d="${d}" fill="${pal.fairwayFill}" stroke="${pal.fairwayStroke}" stroke-width="1.4" stroke-dasharray="7 4"/>`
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
        `<path d="${d}" fill="${pal.anchorageFill}" stroke="${pal.anchorageStroke}" stroke-width="1.3" stroke-dasharray="4 3"/>`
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
        `<path d="${d}" fill="url(#resHatch)" stroke="${pal.restrictedStroke}" stroke-width="1.5" stroke-dasharray="6 3 2 3"/>`
      );
    }
  }

  // 4b. S-122 MPAARE (Marine Protected Areas)
  const placedMpaLabels: Array<[number, number]> = [];
  for (const f of byLayer.get("MPAARE") ?? []) {
    const d = polyToPath(f.geometry);
    if (d) {
      parts.push(
        `<path d="${d}" fill="${pal.lightGreen}" fill-opacity="0.16" stroke="${pal.lightGreen}" stroke-width="1.6" stroke-dasharray="7 4" stroke-linejoin="round"/>`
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
            `<text x="${cx.toFixed(1)}" y="${cy.toFixed(1)}" fill="${pal.lightGreen}" stroke="${pal.bg}" stroke-width="2.4" paint-order="stroke" font-family="Liberation Sans, sans-serif" font-size="9" font-weight="bold" text-anchor="middle">MPA</text>`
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
        `<path d="${d}" fill="url(#navWarnHatch)" stroke="${pal.lightYellow}" stroke-width="2" stroke-dasharray="6 3"/>`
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
  for (const f of byLayer.get("CURRNT") ?? []) {
    if (f.geometry.type !== "Point") continue;
    const [lon, lat] = f.geometry.coordinates as [number, number];
    const [px, py] = project(lon, lat);
    if (px < -18 || px > width + 18 || py < -18 || py > height + 18) continue;
    // Thin dense current grids cleanly in screen space (~20px cell) so arrows stay legible at low zooms
    const cellKey = `${Math.floor(px / 20)}:${Math.floor(py / 20)}`;
    if (occupiedCurrentCells.has(cellKey)) continue;
    occupiedCurrentCells.add(cellKey);
    const speed = Number(f.properties.SPEED ?? 1.2);
    const dir = Number(f.properties.DIRECTION ?? 90);
    const arrowLen = Math.min(20, Math.max(9, 8 + speed * 3.5));
    const curColor =
      speed >= 2.5 ? pal.lightRed : speed >= 1.5 ? pal.lightYellow : pal.safetyContour;
    parts.push(
      `<g transform="translate(${px.toFixed(1)},${py.toFixed(1)}) rotate(${dir.toFixed(0)})">
        <line x1="0" y1="${(arrowLen / 2).toFixed(1)}" x2="0" y2="${(-arrowLen / 2).toFixed(1)}" stroke="${curColor}" stroke-width="1.7" stroke-linecap="round"/>
        <path d="M-3.2 ${(-arrowLen / 2 + 4.5).toFixed(1)} L0 ${(-arrowLen / 2).toFixed(1)} L3.2 ${(-arrowLen / 2 + 4.5).toFixed(1)}" fill="none" stroke="${curColor}" stroke-width="1.6"/>
      </g>`
    );
    if (options.showLabels && effectiveZoom >= 10) {
      parts.push(
        `<text x="${(px + 9).toFixed(1)}" y="${(py + 3).toFixed(1)}" fill="${curColor}" font-family="Liberation Sans, sans-serif" font-size="8">${speed.toFixed(1)}kn</text>`
      );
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

  for (const f of depcntFeatures) {
    if (f.geometry.type !== "LineString") continue;
    const valdco = Number(f.properties.VALDCO ?? 10);
    const isSafety = Math.abs(valdco - effectiveSafetyContour) < 1e-6;
    const ld = lineToPath(f.geometry.coordinates as number[][]);
    parts.push(
      `<path d="${ld}" fill="none" stroke="${isSafety ? pal.safetyContour : pal.contour}" stroke-width="${isSafety ? 2.2 : 1.0}" stroke-opacity="${isSafety ? 0.95 : 0.78}"/>`
    );
    if (options.showLabels && effectiveZoom >= 8) {
      const coords = f.geometry.coordinates as number[][];
      const mid = coords[Math.floor(coords.length / 2)];
      if (mid) {
        const [px, py] = project(mid[0], mid[1]);
        if (px > 12 && px < width - 12 && py > 10 && py < height - 10) {
          parts.push(
            `<text x="${px.toFixed(1)}" y="${(py - 2).toFixed(1)}" fill="${isSafety ? pal.safetyContour : pal.contour}" font-family="Liberation Sans, sans-serif" font-size="9" font-weight="${isSafety ? "bold" : "normal"}" text-anchor="middle">${valdco}m</text>`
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
    parts.push(
      `<g transform="translate(${px.toFixed(1)},${py.toFixed(1)})" stroke="${pal.wreckColor}" stroke-width="1.3" fill="none">
        <ellipse cx="0" cy="0" rx="8" ry="5" stroke="${pal.lightMagenta}" stroke-dasharray="2 2" stroke-width="1"/>
        <line x1="-6" y1="0" x2="6" y2="0"/>
        <line x1="0" y1="-4" x2="0" y2="4"/>
        <line x1="-3" y1="-2.5" x2="-3" y2="2.5"/>
        <line x1="3" y1="-2.5" x2="3" y2="2.5"/>
      </g>`
    );
  }

  // 9. SOUNDG (Depth Soundings)
  if (options.showSoundings && effectiveZoom >= 7) {
    // Grid-based collision avoidance (22px cells) + cap so dense 50k datasets never choke Resvg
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
      const cellKey = `${Math.floor(px / 22)}:${Math.floor(py / 18)}`;
      if (occupied.has(cellKey)) continue;
      occupied.add(cellKey);
      renderedSoundings += 1;
      const depth = Number(f.properties.VALSOU ?? 10);
      const isDrying = depth < 0;
      const isShallow = depth <= options.safetyContour;
      // Carry-safe tenth rounding (e.g. 12.96 -> 13.0, never 12.10)
      const absRounded10 = Math.round(Math.abs(depth) * 10);
      const whole = Math.floor(absRounded10 / 10);
      const frac = absRounded10 % 10;
      const textDecor = isDrying ? ` text-decoration="underline"` : "";
      parts.push(
        `<text x="${px.toFixed(1)}" y="${py.toFixed(1)}" fill="${isShallow ? pal.soundingShallow : pal.soundingSafe}" font-family="Liberation Sans, sans-serif" font-size="${isShallow ? 10.5 : 9.5}" font-weight="${isShallow ? "bold" : "normal"}" text-anchor="middle"${textDecor}>${whole}<tspan font-size="7.5" dy="2">${frac > 0 ? frac : ""}</tspan></text>`
      );
    }
  }

  // 10. BOYLAT (Lateral Buoys — IALA-A: Port=Red, Starboard=Green)
  for (const f of byLayer.get("BOYLAT") ?? []) {
    if (f.geometry.type !== "Point") continue;
    const [lon, lat] = f.geometry.coordinates as [number, number];
    const [px, py] = project(lon, lat);
    if (px < -12 || px > width + 12 || py < -12 || py > height + 12) continue;
    const cat = String(f.properties.CATLAM ?? "port").toLowerCase();
    const color =
      cat.includes("starboard") || String(f.properties.COLOUR ?? "").toLowerCase() === "green"
        ? pal.lightGreen
        : pal.lightRed;
    parts.push(
      `<g transform="translate(${px.toFixed(1)},${py.toFixed(1)})">
        <circle cx="0" cy="0" r="3.2" fill="${color}" stroke="${pal.bg}" stroke-width="0.9"/>
        <path d="M-2.5 -2 L0 -7 L2.5 -2 Z" fill="${color}"/>
      </g>`
    );
    if (options.showLabels && effectiveZoom >= 10 && f.properties.CODE) {
      parts.push(
        `<text x="${(px + 6).toFixed(1)}" y="${(py + 3).toFixed(1)}" fill="${pal.textMuted}" font-family="Liberation Sans, sans-serif" font-size="8.5">${formatMaritimeLabel(String(f.properties.CODE))}</text>`
      );
    }
  }

  // 11. LIGHTS (Lighthouses & Beacons with S-52 Teardrop Flare)
  for (const f of byLayer.get("LIGHTS") ?? []) {
    if (f.geometry.type !== "Point") continue;
    const [lon, lat] = f.geometry.coordinates as [number, number];
    const [px, py] = project(lon, lat);
    if (px < -20 || px > width + 20 || py < -20 || py > height + 20) continue;
    const colStr = String(f.properties.COLOUR ?? "yellow").toLowerCase();
    const flareColor =
      colStr === "red"
        ? pal.lightRed
        : colStr === "green"
          ? pal.lightGreen
          : colStr === "white"
            ? pal.lightYellow
            : pal.lightMagenta;
    parts.push(
      `<g transform="translate(${px.toFixed(1)},${py.toFixed(1)})">
        <path d="M0,0 L12,-9 A6,6 0 0,1 16,-3 Z" fill="${flareColor}" fill-opacity="0.82"/>
        <circle cx="0" cy="0" r="3.4" fill="${pal.textPrimary}" stroke="${flareColor}" stroke-width="1.3"/>
      </g>`
    );
    if (options.showLabels && effectiveZoom >= 8) {
      const charText = String(f.properties.LITCHR ?? "Fl(2) 10s");
      parts.push(
        `<text x="${(px + 10).toFixed(1)}" y="${(py + 10).toFixed(1)}" fill="${pal.textPrimary}" font-family="Liberation Sans, sans-serif" font-size="9" font-weight="bold">${formatMaritimeLabel(charText)}</text>`
      );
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
