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
