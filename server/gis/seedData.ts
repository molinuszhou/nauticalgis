import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import {
  apiKeys,
  auditLogs,
  chartDatasets,
  chartFeatures,
  gisServices,
  serviceMetrics,
  systemState,
  tileJobs,
} from "../../drizzle/schema";
import { ALL_S57_LAYER_CODES } from "../../shared/nautical";
import { getDb } from "../db";
import type { ParsedFeatureInput } from "./parsers";
import { computeGeometryBbox } from "./projections";

function makeFeature(
  layerCode: string,
  featureUid: string,
  name: string,
  geometryType: "Point" | "LineString" | "Polygon",
  coordinates: unknown,
  properties: Record<string, unknown>
): ParsedFeatureInput {
  const geom = { type: geometryType, coordinates };
  const bbox = computeGeometryBbox(geom);
  return {
    layerCode,
    featureUid,
    name,
    geometryType,
    geometry: geom,
    properties: { OBJL: layerCode, OBJNAM: name, ...properties },
    minLon: bbox[0],
    minLat: bbox[1],
    maxLon: bbox[2],
    maxLat: bbox[3],
  };
}

function buildShanghaiFeatures(): ParsedFeatureInput[] {
  const f: ParsedFeatureInput[] = [];
  // 1. Bathymetric Depth Areas (DEPARE)
  f.push(
    makeFeature("DEPARE", "SH_DEP_DEEP", "长江口外海深水区 (20m-45m)", "Polygon", [
      [
        [121.35, 30.85],
        [122.45, 30.85],
        [122.45, 31.55],
        [121.35, 31.55],
        [121.35, 30.85],
      ],
    ], { DRVAL1: 20, DRVAL2: 45, QUASOU: "depth known" }),
    makeFeature("DEPARE", "SH_DEP_MID", "长江口拦门沙外缘水域 (10m-20m)", "Polygon", [
      [
        [121.35, 30.88],
        [122.22, 30.9],
        [122.28, 31.18],
        [122.15, 31.48],
        [121.35, 31.52],
        [121.35, 30.88],
      ],
    ], { DRVAL1: 10, DRVAL2: 20, QUASOU: "depth known" }),
    makeFeature("DEPARE", "SH_DEP_SHALLOW_N", "崇明东滩与横沙浅水区 (2m-8m)", "Polygon", [
      [
        [121.75, 31.26],
        [122.14, 31.25],
        [122.12, 31.46],
        [121.76, 31.48],
        [121.75, 31.26],
      ],
    ], { DRVAL1: 2, DRVAL2: 8, QUASOU: "least depth known" }),
    makeFeature("DEPARE", "SH_DEP_JIUDUAN", "九段沙浅滩水域 (0.5m-4.5m)", "Polygon", [
      [
        [121.88, 31.11],
        [122.13, 31.08],
        [122.15, 31.17],
        [121.9, 31.2],
        [121.88, 31.11],
      ],
    ], { DRVAL1: 0.5, DRVAL2: 4.5, NATSUR: "sand/mud" }),
    makeFeature("DEPARE", "SH_DEP_NANHUI", "南汇东滩浅水区 (1m-6m)", "Polygon", [
      [
        [121.72, 30.86],
        [122.02, 30.88],
        [121.98, 31.04],
        [121.72, 31.05],
        [121.72, 30.86],
      ],
    ], { DRVAL1: 1, DRVAL2: 6, NATSUR: "mud" })
  );

  // 2. Land Areas (LNDARE) - Pudong, Chongming, Changxing, Hengsha
  f.push(
    makeFeature("LNDARE", "SH_LND_PUDONG", "浦东及吴淞港区陆域", "Polygon", [
      [
        [121.35, 30.85],
        [121.84, 30.85],
        [121.92, 30.96],
        [121.82, 31.15],
        [121.66, 31.34],
        [121.48, 31.41],
        [121.35, 31.43],
        [121.35, 30.85],
      ],
    ], { INFORM: "上海浦东新区及外高桥/临港岸线" }),
    makeFeature("LNDARE", "SH_LND_CHONGMING", "崇明岛东南段", "Polygon", [
      [
        [121.42, 31.55],
        [121.95, 31.55],
        [121.98, 31.47],
        [121.8, 31.41],
        [121.52, 31.48],
        [121.42, 31.55],
      ],
    ], { INFORM: "崇明岛东端岸线" }),
    makeFeature("LNDARE", "SH_LND_CHANGXING", "长兴岛", "Polygon", [
      [
        [121.63, 31.38],
        [121.79, 31.34],
        [121.82, 31.39],
        [121.68, 31.43],
        [121.63, 31.38],
      ],
    ], { INFORM: "长兴岛造船基地" }),
    makeFeature("LNDARE", "SH_LND_HENGSHA", "横沙岛", "Polygon", [
      [
        [121.82, 31.3],
        [121.92, 31.29],
        [121.93, 31.36],
        [121.83, 31.37],
        [121.82, 31.3],
      ],
    ], { INFORM: "横沙岛" })
  );

  // 3. Coastlines (COALNE)
  f.push(
    makeFeature("COALNE", "SH_COAST_PD", "浦东东海防波堤岸线", "LineString", [
      [121.48, 31.41],
      [121.66, 31.34],
      [121.82, 31.15],
      [121.92, 30.96],
      [121.84, 30.85],
    ], { CATCOA: "masonry/dyke" })
  );

  // 4. Deep-Water Fairways (FAIRWY)
  f.push(
    makeFeature("FAIRWY", "SH_FWY_NORTH", "长江口北槽 12.5m 深水航道", "Polygon", [
      [
        [121.76, 31.26],
        [122.02, 31.21],
        [122.28, 31.12],
        [122.26, 31.08],
        [122.0, 31.17],
        [121.74, 31.22],
        [121.76, 31.26],
      ],
    ], { DRVAL1: 12.5, ORIENT: 112, INFORM: "长江口 12.5 米深水航道双向主通道" }),
    makeFeature("FAIRWY", "SH_FWY_SOUTH", "长江口南槽进港航道", "Polygon", [
      [
        [121.84, 31.12],
        [122.06, 31.03],
        [122.24, 30.96],
        [122.22, 30.93],
        [122.04, 31.0],
        [121.82, 31.09],
        [121.84, 31.12],
      ],
    ], { DRVAL1: 8.5, ORIENT: 118, INFORM: "南槽辅航道" })
  );

  // 5. Depth Contours (DEPCNT)
  f.push(
    makeFeature("DEPCNT", "SH_CNT_5M", "5m 等深线", "LineString", [
      [121.85, 31.46],
      [122.04, 31.33],
      [122.02, 31.18],
      [122.06, 31.06],
      [121.97, 30.92],
    ], { VALDCO: 5 }),
    makeFeature("DEPCNT", "SH_CNT_10M", "10m 安全等深线", "LineString", [
      [122.02, 31.52],
      [122.17, 31.34],
      [122.19, 31.16],
      [122.18, 30.98],
      [122.09, 30.86],
    ], { VALDCO: 10 }),
    makeFeature("DEPCNT", "SH_CNT_20M", "20m 深水等深线", "LineString", [
      [122.18, 31.54],
      [122.31, 31.35],
      [122.34, 31.15],
      [122.3, 30.95],
      [122.24, 30.85],
    ], { VALDCO: 20 })
  );

  // 6. Anchorages (ACHARE) & Restricted Areas (RESARE)
  f.push(
    makeFeature("ACHARE", "SH_ACH_1", "长江口 1 号深水锚地", "Polygon", [
      [
        [122.26, 31.22],
        [122.38, 31.22],
        [122.38, 31.31],
        [122.26, 31.31],
        [122.26, 31.22],
      ],
    ], { CATACH: "deep water anchorage", DRVAL1: 18.5, INFORM: "10万吨级及以上船舶候潮锚地" }),
    makeFeature("ACHARE", "SH_ACH_2", "南槽口引航检疫锚地", "Polygon", [
      [
        [122.23, 30.98],
        [122.34, 30.98],
        [122.34, 31.05],
        [122.23, 31.05],
        [122.23, 30.98],
      ],
    ], { CATACH: "quarantine/pilot", DRVAL1: 14.0 }),
    makeFeature("RESARE", "SH_RES_CABLE", "东海国际海底光缆保护禁锚区", "Polygon", [
      [
        [122.08, 31.37],
        [122.28, 31.39],
        [122.27, 31.46],
        [122.07, 31.44],
        [122.08, 31.37],
      ],
    ], { RESTRN: "no anchoring / no trawling", INFORM: "禁止抛锚与底拖网作业" })
  );

  // 7. Lighthouses (LIGHTS)
  const lights: Array<[string, string, number, number, string, string, number]> = [
    ["SH_LT_SHESHAN", "佘山岛灯塔", 122.238, 31.422, "Fl(2) 12s 22M", "white", 22],
    ["SH_LT_NIUPIJIAO", "牛皮礁灯桩", 122.265, 31.148, "Fl G 4s 12M", "green", 12],
    ["SH_LT_DAJISHAN", "大戢山灯塔", 122.174, 30.862, "Fl(3) 15s 20M", "white", 20],
    ["SH_LT_HENGSHA", "横沙东导堤灯标", 122.082, 31.242, "Iso R 4s 10M", "red", 10],
    ["SH_LT_WAIGAOQIAO", "外高桥港区灯桩", 121.662, 31.345, "Fl R 5s 9M", "red", 9],
  ];
  for (const [uid, name, lon, lat, litchr, colour, range] of lights) {
    f.push(
      makeFeature("LIGHTS", uid, name, "Point", [lon, lat], {
        LITCHR: litchr,
        COLOUR: colour,
        VALNMR: range,
        SIGPER: 10,
      })
    );
  }

  // 8. Lateral Buoys (BOYLAT) along North Channel
  const buoys: Array<[string, string, number, number, string]> = [
    ["D1", "北槽 D1 号右舷浮标", 122.25, 31.135, "starboard"],
    ["D2", "北槽 D2 号左舷浮标", 122.24, 31.095, "port"],
    ["D7", "北槽 D7 号右舷浮标", 122.14, 31.175, "starboard"],
    ["D8", "北槽 D8 号左舷浮标", 122.12, 31.135, "port"],
    ["D15", "北槽 D15 号右舷浮标", 122.01, 31.215, "starboard"],
    ["D16", "北槽 D16 号左舷浮标", 121.99, 31.175, "port"],
    ["D24", "北槽 D24 号左舷浮标", 121.86, 31.21, "port"],
    ["D25", "北槽 D25 号右舷浮标", 121.88, 31.245, "starboard"],
  ];
  for (const [code, name, lon, lat, side] of buoys) {
    f.push(
      makeFeature("BOYLAT", `SH_BOY_${code}`, name, "Point", [lon, lat], {
        CODE: code,
        CATLAM: side,
        COLOUR: side === "starboard" ? "green" : "red",
        BOYSHP: side === "starboard" ? "conical" : "can",
      })
    );
  }

  // 9. Wrecks (WRECKS)
  f.push(
    makeFeature("WRECKS", "SH_WRK_1", "九段沙外沉船碍航物 (水深 6.4m)", "Point", [122.165, 31.072], {
      CATWRK: "dangerous wreck",
      VALSOU: 6.4,
      WATLEV: "always under water",
    }),
    makeFeature("WRECKS", "SH_WRK_2", "北槽北侧历史沉船 (水深 9.1m)", "Point", [122.205, 31.268], {
      CATWRK: "non-dangerous wreck",
      VALSOU: 9.1,
      WATLEV: "always under water",
    })
  );

  // 10. Soundings (SOUNDG)
  const soundings: Array<[number, number, number]> = [
    [121.92, 31.23, 12.8],
    [122.04, 31.19, 13.1],
    [122.16, 31.15, 13.4],
    [122.28, 31.11, 16.5],
    [122.36, 31.16, 24.2],
    [122.39, 31.34, 28.6],
    [122.32, 31.27, 19.4],
    [122.21, 31.36, 11.2],
    [122.05, 31.36, 6.3],
    [121.96, 31.32, 4.8],
    [121.98, 31.14, 3.2],
    [122.08, 31.11, 4.1],
    [122.02, 31.02, 8.9],
    [122.15, 30.97, 11.5],
    [122.29, 30.92, 21.8],
    [122.38, 30.99, 26.4],
    [121.89, 30.95, 5.4],
    [121.79, 31.25, 12.6],
    [121.71, 31.32, 11.8],
    [122.11, 31.47, 9.5],
    [122.28, 31.49, 22.1],
    [122.41, 31.44, 31.5],
  ];
  soundings.forEach(([lon, lat, val], i) => {
    f.push(
      makeFeature("SOUNDG", `SH_SND_${i + 1}`, `水深点 ${val}m`, "Point", [lon, lat], {
        VALSOU: val,
        QUASOU: "depth known",
      })
    );
  });

  return f;
}

function buildZhoushanFeatures(): ParsedFeatureInput[] {
  const f: ParsedFeatureInput[] = [];
  f.push(
    makeFeature("DEPARE", "ZS_DEP_DEEP", "舟山外海深水区 (25m-65m)", "Polygon", [
      [
        [121.8, 29.65],
        [122.65, 29.65],
        [122.65, 30.25],
        [121.8, 30.25],
        [121.8, 29.65],
      ],
    ], { DRVAL1: 25, DRVAL2: 65 }),
    makeFeature("DEPARE", "ZS_DEP_MID", "舟山群岛海峡水道 (12m-25m)", "Polygon", [
      [
        [121.82, 29.72],
        [122.42, 29.75],
        [122.46, 30.18],
        [121.82, 30.2],
        [121.82, 29.72],
      ],
    ], { DRVAL1: 12, DRVAL2: 25 }),
    makeFeature("DEPARE", "ZS_DEP_SHALLOW", "北仑近岸浅水区 (3m-9m)", "Polygon", [
      [
        [121.8, 29.8],
        [122.05, 29.82],
        [122.02, 29.96],
        [121.8, 29.95],
        [121.8, 29.8],
      ],
    ], { DRVAL1: 3, DRVAL2: 9 }),
    makeFeature("LNDARE", "ZS_LND_BEILUN", "宁波北仑穿山半岛", "Polygon", [
      [
        [121.8, 29.65],
        [122.1, 29.65],
        [122.14, 29.86],
        [121.95, 29.94],
        [121.8, 29.92],
        [121.8, 29.65],
      ],
    ], { INFORM: "宁波舟山港北仑与穿山集装箱港区" }),
    makeFeature("LNDARE", "ZS_LND_ZHOUSHAN", "舟山本岛", "Polygon", [
      [
        [121.98, 30.01],
        [122.28, 29.96],
        [122.36, 30.08],
        [122.16, 30.18],
        [121.96, 30.12],
        [121.98, 30.01],
      ],
    ], { INFORM: "舟山定海/普陀主岛" }),
    makeFeature("LNDARE", "ZS_LND_LIUHENG", "六横岛", "Polygon", [
      [
        [122.08, 29.69],
        [122.24, 29.69],
        [122.27, 29.79],
        [122.12, 29.8],
        [122.08, 29.69],
      ],
    ], { INFORM: "六横岛深水泊位区" }),
    makeFeature("FAIRWY", "ZS_FWY_XIAZHIMEN", "虾峙门 30 万吨级超深水航道", "Polygon", [
      [
        [122.02, 29.94],
        [122.26, 29.86],
        [122.52, 29.74],
        [122.5, 29.7],
        [122.23, 29.82],
        [122.0, 29.9],
        [122.02, 29.94],
      ],
    ], { DRVAL1: 22.5, INFORM: "全球最大吞吐量深水矿石/原油进港主航道" }),
    makeFeature("DEPCNT", "ZS_CNT_10M", "10m 等深线", "LineString", [
      [121.96, 29.96],
      [122.22, 29.91],
      [122.39, 29.99],
      [122.42, 30.16],
    ], { VALDCO: 10 }),
    makeFeature("DEPCNT", "ZS_CNT_20M", "20m 等深线", "LineString", [
      [122.29, 29.66],
      [122.45, 29.84],
      [122.49, 30.05],
      [122.46, 30.24],
    ], { VALDCO: 20 }),
    makeFeature("ACHARE", "ZS_ACH_XZM", "虾峙门外大型油轮锚地", "Polygon", [
      [
        [122.46, 29.84],
        [122.6, 29.84],
        [122.6, 29.95],
        [122.46, 29.95],
        [122.46, 29.84],
      ],
    ], { CATACH: "VLCC anchorage", DRVAL1: 32.0 }),
    makeFeature("RESARE", "ZS_RES_CABLE", "舟山跨海电力海底电缆禁锚区", "Polygon", [
      [
        [121.92, 29.94],
        [122.02, 29.94],
        [122.02, 30.02],
        [121.92, 30.02],
        [121.92, 29.94],
      ],
    ], { RESTRN: "no anchoring" }),
    makeFeature("LIGHTS", "ZS_LT_XZM", "虾峙门灯塔", 122.312 as unknown as "Point", [122.312, 29.782], {
      LITCHR: "Fl(2) 10s 24M",
      COLOUR: "white",
      VALNMR: 24,
    }),
    makeFeature("LIGHTS", "ZS_LT_PUTUO", "洛迦山灯塔", "Point", [122.452, 29.974], {
      LITCHR: "Fl 8s 19M",
      COLOUR: "white",
      VALNMR: 19,
    }),
    makeFeature("BOYLAT", "ZS_BOY_1", "虾峙门 1 号绿浮", "Point", [122.44, 29.77], {
      CODE: "X1",
      CATLAM: "starboard",
      COLOUR: "green",
    }),
    makeFeature("BOYLAT", "ZS_BOY_2", "虾峙门 2 号红浮", "Point", [122.41, 29.74], {
      CODE: "X2",
      CATLAM: "port",
      COLOUR: "red",
    }),
    makeFeature("WRECKS", "ZS_WRK_1", "桃花岛东侧暗礁沉船 (8.2m)", "Point", [122.37, 29.82], {
      CATWRK: "dangerous wreck",
      VALSOU: 8.2,
    })
  );
  // Fix accidental geometryType above for ZS_LT_XZM cleanly
  const idx = f.findIndex(item => item.featureUid === "ZS_LT_XZM");
  if (idx >= 0) {
    f[idx] = makeFeature("LIGHTS", "ZS_LT_XZM", "虾峙门灯塔", "Point", [122.312, 29.782], {
      LITCHR: "Fl(2) 10s 24M",
      COLOUR: "white",
      VALNMR: 24,
    });
  }

  const soundings: Array<[number, number, number]> = [
    [122.14, 29.89, 24.5],
    [122.28, 29.83, 26.8],
    [122.42, 29.76, 31.2],
    [122.55, 29.89, 42.0],
    [122.52, 30.08, 36.4],
    [122.38, 30.16, 18.7],
    [122.16, 29.93, 19.2],
    [121.94, 29.88, 7.6],
    [122.32, 29.71, 28.4],
    [122.56, 29.71, 51.3],
  ];
  soundings.forEach(([lon, lat, val], i) => {
    f.push(
      makeFeature("SOUNDG", `ZS_SND_${i + 1}`, `水深点 ${val}m`, "Point", [lon, lat], {
        VALSOU: val,
      })
    );
  });

  return f;
}

function buildGbaFeatures(): ParsedFeatureInput[] {
  const f: ParsedFeatureInput[] = [];
  f.push(
    makeFeature("DEPARE", "GBA_DEP_DEEP", "万山群岛外海深水区 (20m-40m)", "Polygon", [
      [
        [113.35, 21.95],
        [114.45, 21.95],
        [114.45, 22.85],
        [113.35, 22.85],
        [113.35, 21.95],
      ],
    ], { DRVAL1: 20, DRVAL2: 40 }),
    makeFeature("DEPARE", "GBA_DEP_LINGDING", "伶仃洋主水域 (8m-18m)", "Polygon", [
      [
        [113.52, 22.15],
        [114.08, 22.15],
        [114.05, 22.78],
        [113.55, 22.78],
        [113.52, 22.15],
      ],
    ], { DRVAL1: 8, DRVAL2: 18 }),
    makeFeature("DEPARE", "GBA_DEP_WEST", "伶仃洋西浅滩 (2m-6m)", "Polygon", [
      [
        [113.55, 22.28],
        [113.78, 22.3],
        [113.75, 22.62],
        [113.56, 22.6],
        [113.55, 22.28],
      ],
    ], { DRVAL1: 2, DRVAL2: 6 }),
    makeFeature("LNDARE", "GBA_LND_ZHUHAI", "珠海及中山西岸陆域", "Polygon", [
      [
        [113.35, 22.1],
        [113.58, 22.18],
        [113.62, 22.55],
        [113.52, 22.85],
        [113.35, 22.85],
        [113.35, 22.1],
      ],
    ], { INFORM: "珠江口西岸" }),
    makeFeature("LNDARE", "GBA_LND_SZ_HK", "深圳前海与香港新界", "Polygon", [
      [
        [113.84, 22.85],
        [114.45, 22.85],
        [114.45, 22.24],
        [114.12, 22.26],
        [113.94, 22.42],
        [113.82, 22.65],
        [113.84, 22.85],
      ],
    ], { INFORM: "深圳及香港港区" }),
    makeFeature("LNDARE", "GBA_LND_LANTAU", "大屿山", "Polygon", [
      [
        [113.84, 22.2],
        [114.04, 22.24],
        [114.02, 22.34],
        [113.86, 22.29],
        [113.84, 22.2],
      ],
    ], { INFORM: "香港大屿山" }),
    makeFeature("FAIRWY", "GBA_FWY_LINGDING", "伶仃航道 17m 深水主航槽", "Polygon", [
      [
        [113.73, 22.74],
        [113.83, 22.46],
        [113.84, 22.16],
        [113.79, 22.16],
        [113.78, 22.46],
        [113.68, 22.74],
        [113.73, 22.74],
      ],
    ], { DRVAL1: 17.0, INFORM: "广州南沙与深圳西部港区共用主航道" }),
    makeFeature("RESARE", "GBA_RES_HZMB", "港珠澳大桥桥梁航道限高限速区", "Polygon", [
      [
        [113.59, 22.25],
        [113.92, 22.28],
        [113.92, 22.32],
        [113.59, 22.29],
        [113.59, 22.25],
      ],
    ], { RESTRN: "bridge clearance / speed limit 10kt", INFORM: "青州航道桥/海底隧道通航控制区" }),
    makeFeature("ACHARE", "GBA_ACH_GUISHAN", "桂山岛大型深水锚地", "Polygon", [
      [
        [113.72, 22.08],
        [113.82, 22.08],
        [113.82, 22.15],
        [113.72, 22.15],
        [113.72, 22.08],
      ],
    ], { CATACH: "deep water anchorage", DRVAL1: 16.5 }),
    makeFeature("DEPCNT", "GBA_CNT_10M", "10m 等深线", "LineString", [
      [113.74, 22.65],
      [113.79, 22.42],
      [113.76, 22.18],
      [113.92, 22.09],
    ], { VALDCO: 10 }),
    makeFeature("DEPCNT", "GBA_CNT_20M", "20m 等深线", "LineString", [
      [113.52, 22.02],
      [113.85, 22.04],
      [114.18, 22.1],
      [114.4, 22.18],
    ], { VALDCO: 20 }),
    makeFeature("LIGHTS", "GBA_LT_GUISHAN", "桂山岛灯塔", "Point", [113.816, 22.135], {
      LITCHR: "Fl(2) 10s 18M",
      COLOUR: "white",
      VALNMR: 18,
    }),
    makeFeature("LIGHTS", "GBA_LT_NEILINGDING", "内伶仃岛灯桩", "Point", [113.802, 22.412], {
      LITCHR: "Fl R 6s 12M",
      COLOUR: "red",
      VALNMR: 12,
    }),
    makeFeature("BOYLAT", "GBA_BOY_1", "伶仃 1 号绿浮", "Point", [113.83, 22.34], {
      CODE: "L1",
      CATLAM: "starboard",
      COLOUR: "green",
    }),
    makeFeature("BOYLAT", "GBA_BOY_2", "伶仃 2 号红浮", "Point", [113.78, 22.34], {
      CODE: "L2",
      CATLAM: "port",
      COLOUR: "red",
    })
  );

  const soundings: Array<[number, number, number]> = [
    [113.71, 22.66, 17.2],
    [113.8, 22.48, 17.5],
    [113.81, 22.22, 16.8],
    [113.66, 22.44, 4.6],
    [113.95, 22.14, 21.4],
    [114.22, 22.14, 26.8],
    [113.76, 22.02, 24.1],
    [114.08, 22.02, 29.5],
  ];
  soundings.forEach(([lon, lat, val], i) => {
    f.push(
      makeFeature("SOUNDG", `GBA_SND_${i + 1}`, `水深点 ${val}m`, "Point", [lon, lat], {
        VALSOU: val,
      })
    );
  });

  return f;
}

function buildBohaiFeatures(): ParsedFeatureInput[] {
  const f: ParsedFeatureInput[] = [];
  f.push(
    makeFeature("DEPARE", "BH_DEP_DEEP", "老铁山水道深水区 (25m-60m)", "Polygon", [
      [
        [120.65, 38.05],
        [122.15, 38.05],
        [122.15, 39.25],
        [120.65, 39.25],
        [120.65, 38.05],
      ],
    ], { DRVAL1: 25, DRVAL2: 60 }),
    makeFeature("DEPARE", "BH_DEP_MID", "大连湾进港水域 (12m-24m)", "Polygon", [
      [
        [121.3, 38.65],
        [122.05, 38.68],
        [122.05, 39.15],
        [121.3, 39.15],
        [121.3, 38.65],
      ],
    ], { DRVAL1: 12, DRVAL2: 24 }),
    makeFeature("LNDARE", "BH_LND_LIAODONG", "辽东半岛南端及大连港区", "Polygon", [
      [
        [121.1, 38.73],
        [121.75, 38.86],
        [121.95, 39.08],
        [121.75, 39.25],
        [121.1, 39.25],
        [121.1, 38.73],
      ],
    ], { INFORM: "大连港及旅顺老铁山半岛" }),
    makeFeature("FAIRWY", "BH_FWY_LAOTIESHAN", "老铁山分道通航主航路 (TSS)", "Polygon", [
      [
        [120.78, 38.48],
        [121.55, 38.58],
        [122.05, 38.65],
        [122.04, 38.55],
        [121.55, 38.48],
        [120.79, 38.38],
        [120.78, 38.48],
      ],
    ], { DRVAL1: 35.0, INFORM: "渤海海峡国际分道通航制" }),
    makeFeature("ACHARE", "BH_ACH_DL", "大连湾外 30 万吨原油锚地", "Polygon", [
      [
        [121.72, 38.75],
        [121.92, 38.75],
        [121.92, 38.86],
        [121.72, 38.86],
        [121.72, 38.75],
      ],
    ], { CATACH: "deep water anchorage", DRVAL1: 26.0 }),
    makeFeature("DEPCNT", "BH_CNT_20M", "20m 等深线", "LineString", [
      [121.12, 38.68],
      [121.65, 38.72],
      [122.02, 38.9],
    ], { VALDCO: 20 }),
    makeFeature("LIGHTS", "BH_LT_LAOTIESHAN", "老铁山百年灯塔", "Point", [121.136, 38.727], {
      LITCHR: "Fl(2) 30s 25M",
      COLOUR: "white",
      VALNMR: 25,
    }),
    makeFeature("WRECKS", "BH_WRK_1", "老铁山水道沉船标记 (18.4m)", "Point", [121.28, 38.53], {
      CATWRK: "submerged wreck",
      VALSOU: 18.4,
    })
  );
  const soundings: Array<[number, number, number]> = [
    [121.05, 38.45, 48.2],
    [121.45, 38.52, 42.6],
    [121.82, 38.6, 34.5],
    [121.82, 38.8, 25.4],
    [121.58, 38.79, 17.8],
  ];
  soundings.forEach(([lon, lat, val], i) => {
    f.push(
      makeFeature("SOUNDG", `BH_SND_${i + 1}`, `水深点 ${val}m`, "Point", [lon, lat], {
        VALSOU: val,
      })
    );
  });
  return f;
}

function summarizeLayers(features: ParsedFeatureInput[]): Record<string, number> {
  const map: Record<string, number> = {};
  for (const f of features) {
    map[f.layerCode] = (map[f.layerCode] ?? 0) + 1;
  }
  return map;
}

let seedPromise: Promise<void> | null = null;

export function ensureSeedData(): Promise<void> {
  if (!seedPromise) {
    seedPromise = runSeedInternal().catch(err => {
      console.error("[Seed] Error during initialization:", err);
      seedPromise = null;
    });
  }
  return seedPromise;
}

async function runSeedInternal(): Promise<void> {
  const db = await getDb();
  if (!db) return;

  const done = await db
    .select()
    .from(systemState)
    .where(eq(systemState.key, "seed_v1_complete"))
    .limit(1);
  if (done.length > 0) {
    await ensureS100SeedData(db);
    return;
  }

  // Insert 4 datasets
  const shFeatures = buildShanghaiFeatures();
  const zsFeatures = buildZhoushanFeatures();
  const gbaFeatures = buildGbaFeatures();
  const bhFeatures = buildBohaiFeatures();

  const datasetsDef = [
    {
      code: "CN402101",
      name: "长江口及上海港深水航道电子海图",
      description:
        "涵盖长江口北槽 12.5m 深水航道、南槽航道、横沙/九段沙浅滩、外高桥与洋山进港水域的标准 IHO S-57 电子航海图（ENC）。",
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
      version: "4.2.0",
      edition: 4,
      updateNumber: 2,
      fileSizeBytes: 18_450_240,
      agency: "中国海事局东海航海保障中心",
      features: shFeatures,
    },
    {
      code: "CN403208",
      name: "宁波舟山港核心港区及虾峙门航道海图",
      description:
        "覆盖北仑、穿山、六横港区与虾峙门 30 万吨级超深水航道及 VLCC 锚地的高精度港湾电子海图。",
      format: "S-57" as const,
      scaleBand: "harbour" as const,
      compilationScale: 25000,
      crs: "EPSG:4326",
      bboxMinLon: 121.8,
      bboxMinLat: 29.65,
      bboxMaxLon: 122.65,
      bboxMaxLat: 30.25,
      minZoom: 7,
      maxZoom: 17,
      version: "3.1.0",
      edition: 3,
      updateNumber: 1,
      fileSizeBytes: 14_280_960,
      agency: "中国海事局东海航海保障中心",
      features: zsFeatures,
    },
    {
      code: "CN305104",
      name: "珠江口与粤港澳大湾区航路海图",
      description:
        "涵盖伶仃洋主航道、港珠澳大桥通航桥区、桂山岛锚地及深圳/香港/南沙港群的高分栅格矢量融合海图。",
      format: "GeoTIFF" as const,
      scaleBand: "coastal" as const,
      compilationScale: 100000,
      crs: "EPSG:4326",
      bboxMinLon: 113.35,
      bboxMinLat: 21.95,
      bboxMaxLon: 114.45,
      bboxMaxLat: 22.85,
      minZoom: 6,
      maxZoom: 15,
      version: "2.4.0",
      edition: 2,
      updateNumber: 4,
      fileSizeBytes: 42_910_000,
      agency: "中国海事局南海航海保障中心",
      features: gbaFeatures,
    },
    {
      code: "CN501802",
      name: "渤海海峡与大连港锚地综合水深海图",
      description:
        "覆盖老铁山分道通航制（TSS）航路、大连湾外大型原油锚地与旅顺口水深地形的预切 MBTiles 瓦片数据包。",
      format: "MBTiles" as const,
      scaleBand: "coastal" as const,
      compilationScale: 150000,
      crs: "EPSG:3857",
      bboxMinLon: 120.65,
      bboxMinLat: 38.05,
      bboxMaxLon: 122.15,
      bboxMaxLat: 39.25,
      minZoom: 5,
      maxZoom: 14,
      version: "1.3.0",
      edition: 1,
      updateNumber: 3,
      fileSizeBytes: 68_420_500,
      agency: "中国海事局北海航海保障中心",
      features: bhFeatures,
    },
  ];

  const insertedIds: Record<string, number> = {};

  for (const ds of datasetsDef) {
    const existing = await db
      .select()
      .from(chartDatasets)
      .where(eq(chartDatasets.code, ds.code))
      .limit(1);

    let datasetId: number;
    if (existing.length > 0) {
      datasetId = existing[0].id;
    } else {
      const [res] = await db.insert(chartDatasets).values({
        code: ds.code,
        name: ds.name,
        description: ds.description,
        format: ds.format,
        scaleBand: ds.scaleBand,
        compilationScale: ds.compilationScale,
        crs: ds.crs,
        bboxMinLon: ds.bboxMinLon,
        bboxMinLat: ds.bboxMinLat,
        bboxMaxLon: ds.bboxMaxLon,
        bboxMaxLat: ds.bboxMaxLat,
        minZoom: ds.minZoom,
        maxZoom: ds.maxZoom,
        version: ds.version,
        edition: ds.edition,
        updateNumber: ds.updateNumber,
        fileSizeBytes: ds.fileSizeBytes,
        featureCount: ds.features.length,
        layerSummary: summarizeLayers(ds.features),
        status: "ready",
        agency: ds.agency,
      });
      datasetId = Number(res.insertId);

      if (ds.features.length > 0) {
        await db.insert(chartFeatures).values(
          ds.features.map(ft => ({
            datasetId,
            layerCode: ft.layerCode,
            featureUid: ft.featureUid,
            name: ft.name,
            geometryType: ft.geometryType,
            geometry: ft.geometry,
            properties: ft.properties,
            minLon: ft.minLon,
            minLat: ft.minLat,
            maxLon: ft.maxLon,
            maxLat: ft.maxLat,
          }))
        );
      }
    }
    insertedIds[ds.code] = datasetId;
  }

  // Publish 3 live WebGIS services
  const servicesDef = [
    {
      datasetCode: "CN402101",
      serviceCode: "shanghai-enc",
      title: "长江口与上海港标准电子海图服务",
      abstract:
        "提供长江口深水航道 OGC WMS 1.3.0、WMTS 1.0.0、XYZ/TMS 瓦片金字塔及 WFS 矢量要素查询服务。",
      status: "running" as const,
      accessMode: "public" as const,
      s52Palette: "day" as const,
      safetyContour: 10,
      shallowContour: 5,
      deepContour: 20,
      minZoom: 6,
      maxZoom: 16,
      totalRequests: 14820,
    },
    {
      datasetCode: "CN403208",
      serviceCode: "zhoushan-enc",
      title: "宁波舟山港虾峙门超深水海图服务",
      abstract:
        "支持 30 万吨级深水泊位调度与引航监测的高精度海图服务，默认启用 S-52 黄昏护眼配色。",
      status: "running" as const,
      accessMode: "public" as const,
      s52Palette: "dusk" as const,
      safetyContour: 15,
      shallowContour: 8,
      deepContour: 25,
      minZoom: 7,
      maxZoom: 17,
      totalRequests: 9340,
    },
    {
      datasetCode: "CN305104",
      serviceCode: "gba-maritime",
      title: "珠江口及粤港澳大湾区航路海图服务",
      abstract:
        "覆盖伶仃洋航道与港珠澳大桥限航水域，面向大湾区智慧海事系统提供多协议瓦片与要素服务。",
      status: "running" as const,
      accessMode: "public" as const,
      s52Palette: "night" as const,
      safetyContour: 10,
      shallowContour: 5,
      deepContour: 20,
      minZoom: 6,
      maxZoom: 15,
      totalRequests: 6180,
    },
  ];

  const serviceIds: number[] = [];
  for (const s of servicesDef) {
    const existing = await db
      .select()
      .from(gisServices)
      .where(eq(gisServices.serviceCode, s.serviceCode))
      .limit(1);
    if (existing.length > 0) {
      serviceIds.push(existing[0].id);
    } else {
      const [res] = await db.insert(gisServices).values({
        datasetId: insertedIds[s.datasetCode],
        serviceCode: s.serviceCode,
        title: s.title,
        abstract: s.abstract,
        status: s.status,
        accessMode: s.accessMode,
        enableWms: true,
        enableWmts: true,
        enableXyz: true,
        enableTms: true,
        enableWfs: true,
        enableTileJson: true,
        supportedCrs: ["EPSG:3857", "EPSG:4326"],
        minZoom: s.minZoom,
        maxZoom: s.maxZoom,
        tileSize: 256,
        tileFormat: "png",
        s52Palette: s.s52Palette,
        safetyContour: s.safetyContour,
        shallowContour: s.shallowContour,
        deepContour: s.deepContour,
        showSoundings: true,
        showLabels: true,
        showGrid: false,
        enabledLayers: ALL_S57_LAYER_CODES,
        cachedTileCount: 0,
        cacheSizeBytes: 0,
        totalRequests: s.totalRequests,
      });
      serviceIds.push(Number(res.insertId));
    }
  }

  // Seed 2 initial API Keys
  const demoKey1 = "cp_live_shanghai_demo_key_2026a1b2";
  const demoKey2 = "cp_live_vts_dispatch_key_90f4e8c1";
  const hashKey = (k: string) => crypto.createHash("sha256").update(k).digest("hex");

  await db
    .insert(apiKeys)
    .values([
      {
        name: "海事 VTS 监控大屏生产密钥",
        keyPrefix: demoKey1.slice(0, 14),
        keyHash: hashKey(demoKey1),
        keyMasked: `${demoKey1.slice(0, 14)}••••••••${demoKey1.slice(-4)}`,
        status: "active",
        serviceIds: [],
        allowedDomains: [],
        rateLimitPerMin: 600,
        requestCount: 18420,
        lastUsedAt: new Date(Date.now() - 120_000),
      },
      {
        name: "第三方港口调度 GIS 接入密钥",
        keyPrefix: demoKey2.slice(0, 14),
        keyHash: hashKey(demoKey2),
        keyMasked: `${demoKey2.slice(0, 14)}••••••••${demoKey2.slice(-4)}`,
        status: "active",
        serviceIds: serviceIds.slice(0, 2),
        allowedDomains: ["localhost", "*.port-dispatch.cn"],
        rateLimitPerMin: 180,
        requestCount: 5910,
        lastUsedAt: new Date(Date.now() - 900_000),
      },
    ])
    .onDuplicateKeyUpdate({ set: { status: "active" } });

  // Seed completed historical tile job so Tile Pyramid page shows rich history
  if (serviceIds.length > 0) {
    await db.insert(tileJobs).values([
      {
        serviceId: serviceIds[0],
        jobType: "full",
        scheme: "EPSG:3857",
        minZoom: 6,
        maxZoom: 10,
        bbox: [121.35, 30.85, 122.45, 31.55],
        status: "completed",
        totalTiles: 42,
        processedTiles: 42,
        generatedBytes: 492_544,
        startedAt: new Date(Date.now() - 3600_000 * 3),
        completedAt: new Date(Date.now() - 3600_000 * 3 + 18_400),
      },
      {
        serviceId: serviceIds[1] ?? serviceIds[0],
        jobType: "incremental",
        scheme: "EPSG:3857",
        minZoom: 7,
        maxZoom: 11,
        bbox: [121.8, 29.65, 122.65, 30.25],
        status: "completed",
        totalTiles: 68,
        processedTiles: 68,
        generatedBytes: 764_928,
        startedAt: new Date(Date.now() - 3600_000),
        completedAt: new Date(Date.now() - 3600_000 + 24_200),
      },
    ]);

    // Seed 24h realistic protocol telemetry samples
    const protocols = ["WMS", "WMTS", "XYZ", "TMS", "WFS", "TileJSON"] as const;
    const ops: Record<(typeof protocols)[number], string> = {
      WMS: "GetMap",
      WMTS: "GetTile",
      XYZ: "GetTile",
      TMS: "GetTile",
      WFS: "GetFeature",
      TileJSON: "GetMetadata",
    };
    const metricBatch = [];
    const now = Date.now();
    for (let h = 23; h >= 0; h--) {
      for (const p of protocols) {
        const countForSlot = p === "XYZ" ? 4 : p === "WMS" || p === "WMTS" ? 3 : 1;
        for (let k = 0; k < countForSlot; k++) {
          const isTile = p === "XYZ" || p === "WMTS" || p === "TMS";
          const cacheHit = isTile && (h + k) % 4 !== 0;
          metricBatch.push({
            serviceId: serviceIds[(h + k) % serviceIds.length],
            protocol: p,
            operation: ops[p],
            statusCode: 200,
            latencyMs: cacheHit ? 8 + ((h * 7 + k * 3) % 14) : 28 + ((h * 11 + k * 5) % 45),
            cacheHit,
            responseBytes: isTile ? 9200 + ((h * 313) % 6400) : 18400 + ((h * 521) % 12000),
            clientIp: "10.24.18.42",
            createdAt: new Date(now - h * 3600_000 + k * 420_000),
          });
        }
      }
    }
    await db.insert(serviceMetrics).values(metricBatch);
  }

  // Seed initial audit logs
  await db.insert(auditLogs).values([
    {
      actor: "海图数据管理员",
      action: "DATASET_UPLOAD",
      targetType: "dataset",
      targetName: "CN402101 · 长江口及上海港深水航道电子海图",
      details: "S-57 ENC v4.2.0 入库校验通过，解析 10 类物标图层与水深拓扑",
      createdAt: new Date(Date.now() - 3600_000 * 5),
    },
    {
      actor: "海图数据管理员",
      action: "SERVICE_PUBLISH",
      targetType: "service",
      targetName: "shanghai-enc",
      details: "发布 OGC WMS 1.3.0 / WMTS 1.0.0 / XYZ / TMS / WFS / TileJSON 全协议服务",
      createdAt: new Date(Date.now() - 3600_000 * 4),
    },
    {
      actor: "海图数据管理员",
      action: "TILE_SEED_START",
      targetType: "tile_job",
      targetName: "shanghai-enc (EPSG:3857 Z6–Z10)",
      details: "触发全量瓦片金字塔构建任务，共生成 42 张 S-52 瓦片缓存",
      createdAt: new Date(Date.now() - 3600_000 * 3),
    },
    {
      actor: "安全合规审计员",
      action: "API_KEY_CREATE",
      targetType: "api_key",
      targetName: "海事 VTS 监控大屏生产密钥",
      details: "签发全局只读访问密钥，分钟级限流阈值 600 req/min",
      createdAt: new Date(Date.now() - 3600_000 * 2),
    },
    {
      actor: "海图数据管理员",
      action: "STYLE_UPDATE",
      targetType: "service",
      targetName: "zhoushan-enc",
      details: "切换 S-52 配色至黄昏模式 (Dusk)，调整安全等深线阈值至 15.0m",
      createdAt: new Date(Date.now() - 3600_000),
    },
  ]);

  await db
    .insert(systemState)
    .values({ key: "seed_v1_complete", value: "true" })
    .onDuplicateKeyUpdate({ set: { value: "true" } });

  await ensureS100SeedData(db);
}

/**
 * Idempotently seed IHO S-100 demonstration datasets (S-102 HDF5 Bathymetry + S-124 GML Warnings)
 * and their live multi-protocol OGC WebGIS services.
 */
async function ensureS100SeedData(db: NonNullable<Awaited<ReturnType<typeof getDb>>>) {
  const s100Done = await db
    .select()
    .from(systemState)
    .where(eq(systemState.key, "seed_s100_v1_complete"))
    .limit(1);
  if (s100Done.length > 0) return;

  const mkPoly = (
    layerCode: string,
    uid: string,
    name: string,
    ring: number[][],
    props: Record<string, unknown>
  ) => makeFeature(layerCode, uid, name, "Polygon", [ring], props);
  const mkPoint = (
    layerCode: string,
    uid: string,
    name: string,
    lon: number,
    lat: number,
    props: Record<string, unknown>
  ) => makeFeature(layerCode, uid, name, "Point", [lon, lat], props);

  // 1. S-102 High-Resolution Bathymetric Coverage + S-111 Surface Currents (Yangtze North Passage)
  const s102Features: ParsedFeatureInput[] = [];
  const minLon = 121.82;
  const maxLon = 122.34;
  const minLat = 31.02;
  const maxLat = 31.34;
  const rows = 8;
  const cols = 10;
  const dLon = (maxLon - minLon) / cols;
  const dLat = (maxLat - minLat) / rows;

  let cellIdx = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      cellIdx++;
      const x0 = minLon + c * dLon;
      const y0 = minLat + r * dLat;
      const x1 = x0 + dLon;
      const y1 = y0 + dLat;
      const cx = (x0 + x1) / 2;
      const cy = (y0 + y1) / 2;
      // Simulated deep dredged channel running NW-SE through Yangtze North Passage
      const channelCenterLat = 31.26 - (c / cols) * 0.14;
      const distFromAxis = Math.abs(cy - channelCenterLat);
      const depth = Number(
        Math.max(2.8, Math.min(28.5, 16.5 + (c / cols) * 7.5 - distFromAxis * 95)).toFixed(1)
      );
      s102Features.push(
        mkPoly(
          "BATHYG",
          `S102_SH_C${cellIdx}`,
          `S-102 水深格网 ${depth}m`,
          [
            [x0, y0],
            [x1, y0],
            [x1, y1],
            [x0, y1],
            [x0, y0],
          ],
          {
            PRODUCT: "S-102",
            DEPTH: depth,
            UNCERTAINTY: Number((0.15 + distFromAxis * 0.8).toFixed(2)),
            VDATUM: "Theoretical Lowest Tide (CN)",
            GRID_RC: `${r},${c}`,
          }
        )
      );
      if ((r + c) % 2 === 0) {
        s102Features.push(
          mkPoint("SOUNDG", `S102_SND_${cellIdx}`, `${depth}m`, cx, cy, {
            PRODUCT: "S-102",
            VALSOU: depth,
          })
        );
      }
      if (r % 2 === 1 && c % 2 === 1) {
        const speed = Number((1.1 + (c / cols) * 1.4).toFixed(1));
        const dir = Math.round(115 + (r - 4) * 5);
        s102Features.push(
          mkPoint("CURRNT", `S111_CUR_${cellIdx}`, `表层海流 ${speed}kn / ${dir}°`, cx, cy, {
            PRODUCT: "S-111",
            SPEED: speed,
            DIRECTION: dir,
            UNIT: "kn",
          })
        );
      }
    }
  }

  // 2. S-124 Navigational Warnings + S-122 Marine Protected Areas (East China Sea)
  const s124Features: ParsedFeatureInput[] = [
    mkPoly(
      "NAVWNG",
      "S124_ES_2026_018",
      "沪航警 018/26 · 长江口外海底光缆抢修施工区",
      [
        [122.15, 31.18],
        [122.42, 31.18],
        [122.42, 31.34],
        [122.15, 31.34],
        [122.15, 31.18],
      ],
      {
        PRODUCT: "S-124",
        warningNumber: "CN-ES-2026-018",
        warningType: "Submarine Cable Operations",
        information: "铺缆船作业中，无关船舶请保持 1 海里安全距离并谨慎驾驶。",
        publicationTime: "2026-12-08T00:00:00Z",
      }
    ),
    mkPoly(
      "NAVWNG",
      "S124_ES_2026_024",
      "浙航警 024/26 · 舟山外海风机吊装警戒区",
      [
        [122.48, 30.22],
        [122.76, 30.22],
        [122.76, 30.46],
        [122.48, 30.46],
        [122.48, 30.22],
      ],
      {
        PRODUCT: "S-124",
        warningNumber: "CN-ES-2026-024",
        warningType: "Offshore Wind Construction",
        information: "大型起重船进行海上风电基础施工，禁止进入施工警戒区。",
        publicationTime: "2026-12-08T06:00:00Z",
      }
    ),
    mkPoint("NAVWNG", "S124_ES_SHOAL_01", "航行警告：九段沙东缘水深变浅至 6.4m", 122.08, 31.14, {
      PRODUCT: "S-124",
      warningNumber: "CN-ES-2026-031",
      warningType: "Uncharted Shoal",
      reportedDepth: 6.4,
    }),
    mkPoint("NAVWNG", "S124_ES_BUOY_02", "航行警告：洋山北航道 #14 灯浮标熄灭", 122.12, 30.69, {
      PRODUCT: "S-124",
      warningNumber: "CN-ES-2026-033",
      warningType: "Aids to Navigation Unlit",
    }),
    mkPoly(
      "MPAARE",
      "S122_MPA_MAAN",
      "S-122 马鞍列岛海洋特别保护区 (MPA)",
      [
        [122.58, 30.64],
        [122.92, 30.64],
        [122.92, 30.86],
        [122.58, 30.86],
        [122.58, 30.64],
      ],
      {
        PRODUCT: "S-122",
        categoryOfMarineProtectedArea: "Ecological Reserve",
        restriction: "禁止抛锚与排放压载水，航速不超过 12 节",
      }
    ),
    mkPoly(
      "MPAARE",
      "S122_MPA_SHENGSI",
      "S-122 嵊泗列岛渔业种质资源保护区",
      [
        [122.26, 30.72],
        [122.52, 30.72],
        [122.52, 30.92],
        [122.26, 30.92],
        [122.26, 30.72],
      ],
      {
        PRODUCT: "S-122",
        categoryOfMarineProtectedArea: "Marine Sanctuary",
        restriction: "核心保育区禁止底拖网作业与非必要锚泊",
      }
    ),
  ];

  const s100Datasets = [
    {
      code: "102CN00SH01",
      name: "S-102 长江口北槽高精度水深格网与海流场",
      description:
        "符合 IHO S-102 Ed.2.2 HDF5 规范的高分辨率水深覆盖格网，叠加 S-111 表层海流矢量场，支持安全等深线动态分色与 WebGIS 瓦片发布。",
      format: "S-102" as const,
      scaleBand: "harbour" as const,
      compilationScale: 10000,
      crs: "EPSG:4326",
      bboxMinLon: minLon,
      bboxMinLat: minLat,
      bboxMaxLon: maxLon,
      bboxMaxLat: maxLat,
      minZoom: 8,
      maxZoom: 18,
      version: "2.2.0",
      edition: 2,
      updateNumber: 2,
      fileSizeBytes: 24_180_400,
      agency: "东海航海保障中心 · IHO S-100 试验室",
      s100Meta: {
        productSpec: "INT.IHO.S-102.2.2",
        encoding: "HDF5" as const,
        featureCatalogueVersion: "2.2.0",
        portrayalCatalogueVersion: "2.2.0",
        verticalDatum: "Theoretical Lowest Tide (CN)",
        horizontalDatum: "EPSG:4326",
        gridDimensions: { rows, cols, resolutionDeg: Number(dLon.toFixed(5)) },
        datasetFiles: ["102CN00SH01.h5"],
        producerCode: "CNMSA-S100",
        issueDate: "2026-12-01",
      },
      features: s102Features,
    },
    {
      code: "124CN00ES01",
      name: "S-124 东海实时航行警告与 S-122 海洋保护区",
      description:
        "符合 IHO S-124 / S-122 GML 规范的动态海事安全信息交换集，包含海上施工警戒区、浅滩变化通报及马鞍列岛海洋保护区边界。",
      format: "S-124" as const,
      scaleBand: "coastal" as const,
      compilationScale: 100000,
      crs: "EPSG:4326",
      bboxMinLon: 121.95,
      bboxMinLat: 30.15,
      bboxMaxLon: 123.0,
      bboxMaxLat: 31.42,
      minZoom: 6,
      maxZoom: 16,
      version: "1.0.4",
      edition: 1,
      updateNumber: 4,
      fileSizeBytes: 1_240_960,
      agency: "中国海事局海上安全信息中心 (MSI)",
      s100Meta: {
        productSpec: "INT.IHO.S-124.1.0",
        encoding: "GML" as const,
        exchangeCatalogueId: "S100_CN_ES_MSI_20261208",
        featureCatalogueVersion: "1.0.0",
        portrayalCatalogueVersion: "1.0.0",
        horizontalDatum: "EPSG:4326",
        datasetFiles: ["124CN00ES01.gml", "CATALOG.XML"],
        producerCode: "CNMSA-MSI",
        issueDate: "2026-12-08",
      },
      features: s124Features,
    },
  ];

  const dsIds: Record<string, number> = {};
  for (const ds of s100Datasets) {
    const existing = await db
      .select()
      .from(chartDatasets)
      .where(eq(chartDatasets.code, ds.code))
      .limit(1);
    if (existing.length > 0) {
      dsIds[ds.code] = existing[0].id;
      continue;
    }
    const layerSummary: Record<string, number> = {};
    for (const f of ds.features) {
      layerSummary[f.layerCode] = (layerSummary[f.layerCode] ?? 0) + 1;
    }
    const [res] = await db.insert(chartDatasets).values({
      code: ds.code,
      name: ds.name,
      description: ds.description,
      format: ds.format,
      scaleBand: ds.scaleBand,
      compilationScale: ds.compilationScale,
      crs: ds.crs,
      bboxMinLon: ds.bboxMinLon,
      bboxMinLat: ds.bboxMinLat,
      bboxMaxLon: ds.bboxMaxLon,
      bboxMaxLat: ds.bboxMaxLat,
      minZoom: ds.minZoom,
      maxZoom: ds.maxZoom,
      version: ds.version,
      edition: ds.edition,
      updateNumber: ds.updateNumber,
      fileSizeBytes: ds.fileSizeBytes,
      featureCount: ds.features.length,
      layerSummary,
      s100Meta: ds.s100Meta,
      status: "ready",
      agency: ds.agency,
    });
    const id = Number(res.insertId);
    dsIds[ds.code] = id;

    for (let i = 0; i < ds.features.length; i += 100) {
      const chunk = ds.features.slice(i, i + 100);
      await db.insert(chartFeatures).values(
        chunk.map(ft => ({
          datasetId: id,
          layerCode: ft.layerCode,
          featureUid: ft.featureUid,
          name: ft.name,
          geometryType: ft.geometryType,
          geometry: ft.geometry,
          properties: ft.properties,
          minLon: ft.minLon,
          minLat: ft.minLat,
          maxLon: ft.maxLon,
          maxLat: ft.maxLat,
        }))
      );
    }
  }

  const s100Services = [
    {
      datasetCode: "102CN00SH01",
      serviceCode: "shanghai-s102-bathy",
      title: "S-102 长江口高精度水深格网与海流服务",
      abstract:
        "IHO S-102 HDF5 水深格网与 S-111 表层海流矢量 OGC WMS/WMTS/XYZ/WFS 服务，支持动态安全等深线分级渲染。",
      s52Palette: "day" as const,
      safetyContour: 12,
      shallowContour: 6,
      deepContour: 20,
      minZoom: 8,
      maxZoom: 18,
      totalRequests: 3240,
    },
    {
      datasetCode: "124CN00ES01",
      serviceCode: "eastsea-s124-warnings",
      title: "S-124 东海航行警告与 S-122 海洋保护区服务",
      abstract:
        "IHO S-124 航行警告（GML）与 S-122 海洋保护区实时发布服务，可直接叠加至任意电子海图 WebGIS 客户端。",
      s52Palette: "dusk" as const,
      safetyContour: 10,
      shallowContour: 5,
      deepContour: 20,
      minZoom: 6,
      maxZoom: 16,
      totalRequests: 1860,
    },
  ];

  for (const s of s100Services) {
    const dsId = dsIds[s.datasetCode];
    if (!dsId) continue;
    const existing = await db
      .select()
      .from(gisServices)
      .where(eq(gisServices.serviceCode, s.serviceCode))
      .limit(1);
    if (existing.length > 0) continue;
    await db.insert(gisServices).values({
      datasetId: dsId,
      serviceCode: s.serviceCode,
      title: s.title,
      abstract: s.abstract,
      status: "running",
      accessMode: "public",
      enableWms: true,
      enableWmts: true,
      enableXyz: true,
      enableTms: true,
      enableWfs: true,
      enableTileJson: true,
      supportedCrs: ["EPSG:3857", "EPSG:4326"],
      minZoom: s.minZoom,
      maxZoom: s.maxZoom,
      tileSize: 256,
      tileFormat: "png",
      s52Palette: s.s52Palette,
      safetyContour: s.safetyContour,
      shallowContour: s.shallowContour,
      deepContour: s.deepContour,
      showSoundings: true,
      showLabels: true,
      showGrid: false,
      enabledLayers: ALL_S57_LAYER_CODES,
      cachedTileCount: 0,
      cacheSizeBytes: 0,
      totalRequests: s.totalRequests,
    });
  }

  await db.insert(auditLogs).values({
    actor: "海图数据管理员",
    action: "S100_ENGINE_ENABLE",
    targetType: "dataset",
    targetName: "102CN00SH01 & 124CN00ES01",
    details: "启用 IHO S-100 多编码解析引擎（HDF5/GML/ISO8211/CATALOG.XML）并发布 S-102/S-124 标准服务",
  });

  await db
    .insert(systemState)
    .values({ key: "seed_s100_v1_complete", value: "true" })
    .onDuplicateKeyUpdate({ set: { value: "true" } });
}
