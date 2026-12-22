import type { ChartFeature } from "../../drizzle/schema";

export const EARTH_RADIUS = 6378137;
export const MAX_MERCATOR = Math.PI * EARTH_RADIUS; // 20037508.342789244
export const MAX_LAT_3857 = 85.05112877980659;

export type BBox = [number, number, number, number]; // [minLon, minLat, maxLon, maxLat]

export function lonLatToMercator(lon: number, lat: number): [number, number] {
  const clampedLat = Math.max(-MAX_LAT_3857, Math.min(MAX_LAT_3857, lat));
  const x = (lon * MAX_MERCATOR) / 180;
  const rad = (clampedLat * Math.PI) / 180;
  const y = Math.log(Math.tan(Math.PI / 4 + rad / 2)) * EARTH_RADIUS;
  return [x, y];
}

export function mercatorToLonLat(x: number, y: number): [number, number] {
  const lon = (x / MAX_MERCATOR) * 180;
  const lat = (Math.atan(Math.sinh(y / EARTH_RADIUS)) * 180) / Math.PI;
  return [lon, lat];
}

// ============================================================================
// WGS84 UTM Forward & Inverse Transverse Mercator (USGS Snyder formulas)
// Supports EPSG:32601-32660 (North) and EPSG:32701-32760 (South)
// ============================================================================

const WGS84_A = 6378137.0;
const WGS84_F = 1 / 298.257223563;
const WGS84_E2 = 2 * WGS84_F - WGS84_F * WGS84_F;
const WGS84_EP2 = WGS84_E2 / (1 - WGS84_E2);
const UTM_K0 = 0.9996;

export function parseUtmEpsg(crs: string): { zone: number; northern: boolean } | null {
  const norm = crs.trim().toUpperCase();
  const m = norm.match(/^(?:EPSG:)?(326|327)(\d{2})$/);
  if (!m) return null;
  const zone = Number.parseInt(m[2], 10);
  if (!Number.isInteger(zone) || zone < 1 || zone > 60) return null;
  return { zone, northern: m[1] === "326" };
}

export function utmToLonLat(
  easting: number,
  northing: number,
  zone: number,
  northern: boolean
): [number, number] {
  const x = easting - 500000.0;
  const y = northern ? northing : northing - 10000000.0;
  const lonOrigin = ((zone - 1) * 6 - 180 + 3) * (Math.PI / 180);

  const e1 = (1 - Math.sqrt(1 - WGS84_E2)) / (1 + Math.sqrt(1 - WGS84_E2));
  const M = y / UTM_K0;
  const mu =
    M /
    (WGS84_A *
      (1 -
        WGS84_E2 / 4 -
        (3 * WGS84_E2 * WGS84_E2) / 64 -
        (5 * WGS84_E2 * WGS84_E2 * WGS84_E2) / 256));

  const phi1Rad =
    mu +
    ((3 * e1) / 2 - (27 * e1 * e1 * e1) / 32) * Math.sin(2 * mu) +
    ((21 * e1 * e1) / 16 - (55 * e1 * e1 * e1 * e1) / 32) * Math.sin(4 * mu) +
    ((151 * e1 * e1 * e1) / 96) * Math.sin(6 * mu) +
    ((1097 * e1 * e1 * e1 * e1) / 512) * Math.sin(8 * mu);

  const sinP = Math.sin(phi1Rad);
  const cosP = Math.cos(phi1Rad);
  const tanP = Math.tan(phi1Rad);

  const N1 = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinP * sinP);
  const T1 = tanP * tanP;
  const C1 = WGS84_EP2 * cosP * cosP;
  const R1 = (WGS84_A * (1 - WGS84_E2)) / Math.pow(1 - WGS84_E2 * sinP * sinP, 1.5);
  const D = x / (N1 * UTM_K0);

  const D2 = D * D;
  const D3 = D2 * D;
  const D4 = D3 * D;
  const D5 = D4 * D;
  const D6 = D5 * D;

  const latRad =
    phi1Rad -
    ((N1 * tanP) / R1) *
      (D2 / 2 -
        ((5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * WGS84_EP2) * D4) / 24 +
        ((61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * WGS84_EP2 - 3 * C1 * C1) * D6) / 720);

  const lonRad =
    lonOrigin +
    (D -
      ((1 + 2 * T1 + C1) * D3) / 6 +
      ((5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * WGS84_EP2 + 24 * T1 * T1) * D5) / 120) /
      cosP;

  return [(lonRad * 180) / Math.PI, (latRad * 180) / Math.PI];
}

export function lonLatToUtm(
  lon: number,
  lat: number,
  zone: number,
  northern: boolean
): [number, number] {
  const latRad = (lat * Math.PI) / 180;
  const lonRad = (lon * Math.PI) / 180;
  const lonOrigin = ((zone - 1) * 6 - 180 + 3) * (Math.PI / 180);

  const sinP = Math.sin(latRad);
  const cosP = Math.cos(latRad);
  const tanP = Math.tan(latRad);

  const N = WGS84_A / Math.sqrt(1 - WGS84_E2 * sinP * sinP);
  const T = tanP * tanP;
  const C = WGS84_EP2 * cosP * cosP;
  const A = cosP * (lonRad - lonOrigin);

  const e4 = WGS84_E2 * WGS84_E2;
  const e6 = e4 * WGS84_E2;
  const M =
    WGS84_A *
    ((1 - WGS84_E2 / 4 - (3 * e4) / 64 - (5 * e6) / 256) * latRad -
      ((3 * WGS84_E2) / 8 + (3 * e4) / 32 + (45 * e6) / 1024) * Math.sin(2 * latRad) +
      ((15 * e4) / 256 + (45 * e6) / 1024) * Math.sin(4 * latRad) -
      ((35 * e6) / 3072) * Math.sin(6 * latRad));

  const A2 = A * A;
  const A3 = A2 * A;
  const A4 = A3 * A;
  const A5 = A4 * A;
  const A6 = A5 * A;

  const easting =
    UTM_K0 *
      N *
      (A +
        ((1 - T + C) * A3) / 6 +
        ((5 - 18 * T + T * T + 72 * C - 58 * WGS84_EP2) * A5) / 120) +
    500000.0;

  let northing =
    UTM_K0 *
    (M +
      N *
        tanP *
        (A2 / 2 +
          ((5 - T + 9 * C + 4 * C * C) * A4) / 24 +
          ((61 - 58 * T + T * T + 600 * C - 330 * WGS84_EP2) * A6) / 720));
  if (!northern) {
    northing += 10000000.0;
  }

  return [easting, northing];
}

export function projectToWgs84(x: number, y: number, crs: string): [number, number] | null {
  const norm = crs.trim().toUpperCase();
  if (!norm || norm === "EPSG:4326" || norm === "CRS:84" || norm === "4326") {
    return [x, y];
  }
  if (norm === "EPSG:3857" || norm === "3857" || norm === "EPSG:900913") {
    return mercatorToLonLat(x, y);
  }
  const utm = parseUtmEpsg(norm);
  if (utm) {
    return utmToLonLat(x, y, utm.zone, utm.northern);
  }
  return null;
}

export function projectFromWgs84(lon: number, lat: number, crs: string): [number, number] | null {
  const norm = crs.trim().toUpperCase();
  if (!norm || norm === "EPSG:4326" || norm === "CRS:84" || norm === "4326") {
    return [lon, lat];
  }
  if (norm === "EPSG:3857" || norm === "3857" || norm === "EPSG:900913") {
    return lonLatToMercator(lon, lat);
  }
  const utm = parseUtmEpsg(norm);
  if (utm) {
    return lonLatToUtm(lon, lat, utm.zone, utm.northern);
  }
  return null;
}

export function tileXYZToBbox4326(z: number, x: number, y: number): BBox {
  const n = Math.pow(2, z);
  const minLon = (x / n) * 360 - 180;
  const maxLon = ((x + 1) / n) * 360 - 180;
  const maxLatRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n)));
  const minLatRad = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 1)) / n)));
  const maxLat = (maxLatRad * 180) / Math.PI;
  const minLat = (minLatRad * 180) / Math.PI;
  return [minLon, minLat, maxLon, maxLat];
}

export function tile4326ToBbox(z: number, x: number, y: number): BBox {
  // WorldCRS84Quad: at z=0, 2 cols x 1 row covering [-180, -90, 180, 90]
  const cols = Math.pow(2, z + 1);
  const rows = Math.pow(2, z);
  const lonStep = 360 / cols;
  const latStep = 180 / rows;
  const minLon = -180 + x * lonStep;
  const maxLon = minLon + lonStep;
  const maxLat = 90 - y * latStep;
  const minLat = maxLat - latStep;
  return [minLon, minLat, maxLon, maxLat];
}

export function tmsYToXyzY(z: number, tmsY: number): number {
  const n = Math.pow(2, z);
  return n - 1 - tmsY;
}

export function lonLatToTileXYZ(lon: number, lat: number, z: number): { x: number; y: number } {
  const n = Math.pow(2, z);
  const x = Math.floor(((lon + 180) / 360) * n);
  const clampedLat = Math.max(-MAX_LAT_3857, Math.min(MAX_LAT_3857, lat));
  const latRad = (clampedLat * Math.PI) / 180;
  const y = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
  );
  return {
    x: Math.max(0, Math.min(n - 1, x)),
    y: Math.max(0, Math.min(n - 1, y)),
  };
}

export function lonLatToTile4326(lon: number, lat: number, z: number): { x: number; y: number } {
  const cols = Math.pow(2, z + 1);
  const rows = Math.pow(2, z);
  const x = Math.floor(((lon + 180) / 360) * cols);
  const y = Math.floor(((90 - lat) / 180) * rows);
  return {
    x: Math.max(0, Math.min(cols - 1, x)),
    y: Math.max(0, Math.min(rows - 1, y)),
  };
}

export interface TileCoord {
  z: number;
  x: number;
  y: number;
}

export function enumerateTilesForBbox(
  bbox: BBox,
  minZoom: number,
  maxZoom: number,
  scheme: "EPSG:3857" | "EPSG:4326",
  maxTilesCap = 1200
): { tiles: TileCoord[]; totalEstimated: number; capped: boolean } {
  const [minLon, minLat, maxLon, maxLat] = bbox;
  let totalEstimated = 0;
  const tiles: TileCoord[] = [];
  let capped = false;

  for (let z = minZoom; z <= maxZoom; z++) {
    const tl =
      scheme === "EPSG:3857"
        ? lonLatToTileXYZ(minLon, maxLat, z)
        : lonLatToTile4326(minLon, maxLat, z);
    const br =
      scheme === "EPSG:3857"
        ? lonLatToTileXYZ(maxLon, minLat, z)
        : lonLatToTile4326(maxLon, minLat, z);

    const minX = Math.min(tl.x, br.x);
    const maxX = Math.max(tl.x, br.x);
    const minY = Math.min(tl.y, br.y);
    const maxY = Math.max(tl.y, br.y);

    totalEstimated += (maxX - minX + 1) * (maxY - minY + 1);

    if (tiles.length >= maxTilesCap) {
      capped = true;
      continue;
    }

    for (let x = minX; x <= maxX; x++) {
      if (tiles.length >= maxTilesCap) {
        capped = true;
        break;
      }
      for (let y = minY; y <= maxY; y++) {
        if (tiles.length < maxTilesCap) {
          tiles.push({ z, x, y });
        } else {
          capped = true;
          break;
        }
      }
    }
  }

  return { tiles, totalEstimated, capped };
}

/**
 * Parse OGC WMS BBOX parameter into WGS84 [minLon, minLat, maxLon, maxLat].
 * Handles EPSG:3857 / EPSG:900913 meters AND WMS 1.3.0 EPSG:4326 lat/lon axis order.
 */
export function parseWmsBboxTo4326(
  bboxStr: string,
  crs: string,
  version: string
): BBox | null {
  const rawParts = bboxStr.split(",").map(v => v.trim());
  if (rawParts.length !== 4 || rawParts.some(v => v.length === 0)) return null;
  const parts = rawParts.map(v => Number(v));
  if (parts.length !== 4 || parts.some(v => !Number.isFinite(v))) return null;

  const upperCrs = crs.toUpperCase();
  if (upperCrs === "EPSG:3857" || upperCrs === "EPSG:900913") {
    if (
      parts[0] >= parts[2] ||
      parts[1] >= parts[3] ||
      Math.abs(parts[0]) > MAX_MERCATOR * 1.05 ||
      Math.abs(parts[2]) > MAX_MERCATOR * 1.05 ||
      Math.abs(parts[1]) > MAX_MERCATOR * 1.05 ||
      Math.abs(parts[3]) > MAX_MERCATOR * 1.05
    ) {
      return null;
    }
    const [minLon, minLat] = mercatorToLonLat(parts[0], parts[1]);
    const [maxLon, maxLat] = mercatorToLonLat(parts[2], parts[3]);
    if (!Number.isFinite(minLon) || !Number.isFinite(minLat) || !Number.isFinite(maxLon) || !Number.isFinite(maxLat)) {
      return null;
    }
    return [minLon, minLat, maxLon, maxLat];
  }

  if (upperCrs === "EPSG:4326" && version.startsWith("1.3")) {
    // OGC WMS 1.3.0 specifies EPSG:4326 axis order as lat,lon (minY,minX,maxY,maxX)
    const [minLat, minLon, maxLat, maxLon] = parts;
    if (
      minLon >= maxLon ||
      minLat >= maxLat ||
      minLon < -180 ||
      maxLon > 180 ||
      minLat < -90 ||
      maxLat > 90
    ) {
      return null;
    }
    return [minLon, minLat, maxLon, maxLat];
  }

  if (upperCrs === "EPSG:4326" || upperCrs === "CRS:84" || upperCrs === "OGC:CRS84") {
    const [minLon, minLat, maxLon, maxLat] = parts;
    if (
      minLon >= maxLon ||
      minLat >= maxLat ||
      minLon < -180 ||
      maxLon > 180 ||
      minLat < -90 ||
      maxLat > 90
    ) {
      return null;
    }
    return [minLon, minLat, maxLon, maxLat];
  }

  // Reject unsupported CRS values instead of silently passing raw numbers through
  return null;
}

export function bboxesIntersect(a: BBox, b: BBox): boolean {
  return !(a[2] < b[0] || a[0] > b[2] || a[3] < b[1] || a[1] > b[3]);
}

export function pointInRing(lon: number, lat: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect =
      yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function pointInPolygonRings(lon: number, lat: number, rings: number[][][]): boolean {
  if (rings.length === 0 || !pointInRing(lon, lat, rings[0])) return false;
  // Exclude interior rings (holes)
  for (let i = 1; i < rings.length; i++) {
    if (pointInRing(lon, lat, rings[i])) return false;
  }
  return true;
}

export function distancePointToSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function queryFeaturesAtPoint(
  features: ChartFeature[],
  lon: number,
  lat: number,
  toleranceDeg: number,
  maxFeatures = 12
): ChartFeature[] {
  const pointHits: Array<{ feature: ChartFeature; dist: number }> = [];
  const lineHits: Array<{ feature: ChartFeature; dist: number }> = [];
  const polyHits: ChartFeature[] = [];

  for (const f of features) {
    // Quick bbox filter
    if (
      lon < f.minLon - toleranceDeg ||
      lon > f.maxLon + toleranceDeg ||
      lat < f.minLat - toleranceDeg ||
      lat > f.maxLat + toleranceDeg
    ) {
      continue;
    }

    const geom = f.geometry;
    if (geom.type === "Point") {
      const [fx, fy] = geom.coordinates as [number, number];
      const dist = Math.hypot(lon - fx, lat - fy);
      if (dist <= toleranceDeg * 1.8) {
        pointHits.push({ feature: f, dist });
      }
    } else if (geom.type === "LineString") {
      const coords = geom.coordinates as number[][];
      let minDist = Infinity;
      for (let i = 0; i < coords.length - 1; i++) {
        const d = distancePointToSegment(
          lon,
          lat,
          coords[i][0],
          coords[i][1],
          coords[i + 1][0],
          coords[i + 1][1]
        );
        if (d < minDist) minDist = d;
      }
      if (minDist <= toleranceDeg * 1.4) {
        lineHits.push({ feature: f, dist: minDist });
      }
    } else if (geom.type === "Polygon") {
      const rings = geom.coordinates as number[][][];
      if (pointInPolygonRings(lon, lat, rings)) {
        polyHits.push(f);
      }
    } else if (geom.type === "MultiPolygon") {
      const polys = geom.coordinates as number[][][][];
      for (const poly of polys) {
        if (pointInPolygonRings(lon, lat, poly)) {
          polyHits.push(f);
          break;
        }
      }
    }
  }

  pointHits.sort((a, b) => a.dist - b.dist);
  lineHits.sort((a, b) => a.dist - b.dist);

  // Return prioritized hits: navigational aids/soundings/wrecks first, then lines, then polygons
  return [
    ...pointHits.map(h => h.feature),
    ...lineHits.map(h => h.feature),
    ...polyHits,
  ].slice(0, Math.max(1, Math.min(100, Math.floor(maxFeatures))));
}

export function computeGeometryBbox(geometry: {
  type: string;
  coordinates: unknown;
}): BBox {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;

  const visit = (c: unknown, depth: number) => {
    if (depth > 16) return;
    if (!Array.isArray(c)) return;
    if (typeof c[0] === "number" && typeof c[1] === "number") {
      if (Number.isFinite(c[0]) && Number.isFinite(c[1])) {
        if (c[0] < minLon) minLon = c[0];
        if (c[0] > maxLon) maxLon = c[0];
        if (c[1] < minLat) minLat = c[1];
        if (c[1] > maxLat) maxLat = c[1];
      }
    } else {
      for (const item of c) visit(item, depth + 1);
    }
  };

  visit(geometry.coordinates, 0);
  if (!Number.isFinite(minLon)) return [0, 0, 0, 0];
  return [minLon, minLat, maxLon, maxLat];
}
