export type ChartFormat = "S-57" | "GeoTIFF" | "MBTiles" | "GeoJSON";
export type ScaleBand =
  | "overview"
  | "general"
  | "coastal"
  | "approach"
  | "harbour"
  | "berthing";
export type S52Palette = "day" | "dusk" | "night";
export type GisProtocol = "WMS" | "WMTS" | "XYZ" | "TMS" | "WFS" | "TileJSON";

export interface S57LayerDef {
  code: string;
  nameZh: string;
  nameEn: string;
  category: "bathymetry" | "land" | "aids" | "routing" | "hazards";
  defaultVisible: boolean;
  description: string;
}

export const S57_LAYERS: S57LayerDef[] = [
  {
    code: "DEPARE",
    nameZh: "水深区域",
    nameEn: "Depth Area",
    category: "bathymetry",
    defaultVisible: true,
    description: "按安全等深线阈值自动分色渲染的水深多边形区域",
  },
  {
    code: "DEPCNT",
    nameZh: "等深线",
    nameEn: "Depth Contour",
    category: "bathymetry",
    defaultVisible: true,
    description: "5m / 10m / 20m / 30m 等深线及安全等深线加粗标识",
  },
  {
    code: "SOUNDG",
    nameZh: "水深注记点",
    nameEn: "Sounding",
    category: "bathymetry",
    defaultVisible: true,
    description: "海图实测水深点位（米），浅于安全水深自动高亮警示",
  },
  {
    code: "LNDARE",
    nameZh: "陆地与岛屿",
    nameEn: "Land Area",
    category: "land",
    defaultVisible: true,
    description: "大陆岸线、海岛与人工港区陆域",
  },
  {
    code: "COALNE",
    nameZh: "海岸线",
    nameEn: "Coastline",
    category: "land",
    defaultVisible: true,
    description: "高潮线与防波堤岸线边界",
  },
  {
    code: "FAIRWY",
    nameZh: "深水航道",
    nameEn: "Fairway",
    category: "routing",
    defaultVisible: true,
    description: "主航道、疏浚槽及分道通航制（TSS）通道",
  },
  {
    code: "ACHARE",
    nameZh: "锚地区域",
    nameEn: "Anchorage Area",
    category: "routing",
    defaultVisible: true,
    description: "大型船舶深水锚地与引航检疫锚地",
  },
  {
    code: "RESARE",
    nameZh: "禁航与限航区",
    nameEn: "Restricted Area",
    category: "hazards",
    defaultVisible: true,
    description: "海底光缆保护区、桥区限航及军事禁航区",
  },
  {
    code: "LIGHTS",
    nameZh: "灯塔与灯桩",
    nameEn: "Lights",
    category: "aids",
    defaultVisible: true,
    description: "沿岸灯塔、导标灯质周期与发光扇区",
  },
  {
    code: "BOYLAT",
    nameZh: "航道侧标浮标",
    nameEn: "Lateral Buoy",
    category: "aids",
    defaultVisible: true,
    description: "IALA A区左红右绿侧面浮标与安全水域标",
  },
  {
    code: "WRECKS",
    nameZh: "沉船与碍航物",
    nameEn: "Wrecks & Obstructions",
    category: "hazards",
    defaultVisible: true,
    description: "水下沉船、暗礁与孤立危险物标识",
  },
];

export const ALL_S57_LAYER_CODES = S57_LAYERS.map(l => l.code);

export const SCALE_BAND_LABELS: Record<
  ScaleBand,
  { zh: string; range: string; usage: number }
> = {
  overview: { zh: "概图 (Overview)", range: "< 1:1,500,000", usage: 1 },
  general: { zh: "总图 (General)", range: "1:350,000 – 1:1,500,000", usage: 2 },
  coastal: { zh: "海岸图 (Coastal)", range: "1:90,000 – 1:350,000", usage: 3 },
  approach: { zh: "进港图 (Approach)", range: "1:22,000 – 1:90,000", usage: 4 },
  harbour: { zh: "港湾图 (Harbour)", range: "1:4,000 – 1:22,000", usage: 5 },
  berthing: { zh: "泊位图 (Berthing)", range: "> 1:4,000", usage: 6 },
};

export const S52_PALETTE_LABELS: Record<
  S52Palette,
  { zh: string; desc: string; swatch: string[] }
> = {
  day: {
    zh: "日间模式 (S-52 Day)",
    desc: "高亮度航海图配色，适合白天驾驶台及日常分析",
    swatch: ["#d8c593", "#8ecae6", "#bde0fe", "#ffffff", "#d946ef"],
  },
  dusk: {
    zh: "黄昏模式 (S-52 Dusk)",
    desc: "低眩光暮色配色，降低傍晚及弱光环境视疲劳",
    swatch: ["#594e36", "#1d4e6b", "#13354c", "#0c2233", "#c084fc"],
  },
  night: {
    zh: "夜间模式 (S-52 Night)",
    desc: "暗黑夜航护眼配色，保留红绿助航灯标高对比度",
    swatch: ["#232018", "#0c2233", "#071624", "#040d16", "#a855f7"],
  },
};

export interface S52RenderOptions {
  palette: S52Palette;
  safetyContour: number;
  shallowContour: number;
  deepContour: number;
  showSoundings: boolean;
  showLabels: boolean;
  showGrid: boolean;
  enabledLayers: string[];
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, idx);
  return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[idx]}`;
}

export function formatDMS(value: number, isLat: boolean): string {
  const hemi = isLat ? (value >= 0 ? "N" : "S") : value >= 0 ? "E" : "W";
  const abs = Math.abs(value);
  const deg = Math.floor(abs);
  const minFloat = (abs - deg) * 60;
  const min = Math.floor(minFloat);
  const sec = (minFloat - min) * 60;
  return `${String(deg).padStart(isLat ? 2 : 3, "0")}°${String(min).padStart(2, "0")}'${sec.toFixed(1).padStart(4, "0")}"${hemi}`;
}
