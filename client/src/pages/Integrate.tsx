import { AppShell } from "@/components/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { trpc } from "@/lib/trpc";
import { AlertTriangle, Check, Code2, Copy, KeyRound, Play, RefreshCw, Terminal } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

type DebugOp =
  | "wms_capabilities"
  | "wms_getmap"
  | "wms_getfeatureinfo"
  | "wmts_capabilities"
  | "wmts_gettile"
  | "xyz_tile"
  | "tms_tile"
  | "tilejson"
  | "wfs_getfeature";

function lonLatToTile(lon: number, lat: number, z: number) {
  const n = Math.pow(2, z);
  const x = Math.floor(((lon + 180) / 360) * n);
  const latRad = (lat * Math.PI) / 180;
  const y = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n
  );
  return { x, y, tmsY: n - 1 - y };
}

export default function Integrate() {
  const { data: services, isError, refetch } = trpc.services.list.useQuery();
  const initialSlug = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get("service") ?? "";
  }, []);

  const [selectedCode, setSelectedCode] = useState(initialSlug);
  const [apiKey, setApiKey] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Online Debugger State
  const [debugOp, setDebugOp] = useState<DebugOp>("wms_getmap");
  const [debugStyle, setDebugStyle] = useState("day");
  const [debugSafety, setDebugSafety] = useState("10");
  const [debugZoom, setDebugZoom] = useState("9");
  const [debugLoading, setDebugLoading] = useState(false);
  const [debugResult, setDebugResult] = useState<{
    url: string;
    status: number;
    latencyMs: number;
    contentType: string;
    cacheHeader: string;
    renderHeader: string;
    rateRemaining: string;
    isImage: boolean;
    imageUrl?: string;
    textBody?: string;
  } | null>(null);
  const lastObjectUrlRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      if (lastObjectUrlRef.current) {
        URL.revokeObjectURL(lastObjectUrlRef.current);
        lastObjectUrlRef.current = null;
      }
    };
  }, []);

  const activeService = useMemo(() => {
    if (!services || services.length === 0) return null;
    return services.find(s => s.serviceCode === selectedCode) ?? services[0];
  }, [services, selectedCode]);

  useEffect(() => {
    if (activeService && selectedCode !== activeService.serviceCode) {
      setSelectedCode(activeService.serviceCode);
    }
  }, [activeService?.serviceCode]);

  const origin = typeof window !== "undefined" ? window.location.origin : "https://your-host";
  const keyParam = apiKey.trim() ? `api_key=${encodeURIComponent(apiKey.trim())}` : "";
  const withKey = (url: string) => {
    if (!keyParam) return url;
    return url.includes("?") ? `${url}&${keyParam}` : `${url}?${keyParam}`;
  };

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      toast.success("已复制到剪贴板");
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      toast.error("浏览器未授予剪贴板权限，请手动选中复制");
    }
  };

  const endpoints = useMemo(() => {
    if (!activeService) return [];
    const code = activeService.serviceCode;
    return [
      {
        id: "wms-cap",
        protocol: "WMS 1.3.0",
        label: "OGC WMS GetCapabilities",
        url: withKey(`${origin}/api/gis/wms/${code}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetCapabilities`),
      },
      {
        id: "wmts-cap",
        protocol: "WMTS 1.0.0",
        label: "OGC WMTS GetCapabilities",
        url: withKey(`${origin}/api/gis/wmts/${code}?SERVICE=WMTS&REQUEST=GetCapabilities`),
      },
      {
        id: "wmts-rest",
        protocol: "WMTS REST",
        label: "WMTS RESTful 瓦片模板",
        url: withKey(`${origin}/api/gis/wmts/${code}/WebMercatorQuad/{z}/{y}/{x}.png`),
      },
      {
        id: "xyz",
        protocol: "XYZ",
        label: "XYZ 瓦片金字塔模板",
        url: withKey(`${origin}/api/gis/xyz/${code}/{z}/{x}/{y}.png`),
      },
      {
        id: "tms",
        protocol: "TMS",
        label: "OSGeo TMS 瓦片模板 (Y轴翻转)",
        url: withKey(`${origin}/api/gis/tms/${code}/{z}/{x}/{y}.png`),
      },
      {
        id: "tilejson",
        protocol: "TileJSON",
        label: "TileJSON 3.0 元数据",
        url: withKey(`${origin}/api/gis/tilejson/${code}.json`),
      },
      {
        id: "wfs",
        protocol: "WFS 2.0",
        label: "OGC WFS GetFeature (GeoJSON)",
        url: withKey(`${origin}/api/gis/wfs/${code}?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature`),
      },
    ];
  }, [activeService, origin, keyParam]);

  const snippets = useMemo(() => {
    const code = activeService?.serviceCode ?? "shanghai-enc";
    const ds = activeService?.dataset;
    const centerLat = ds ? ((ds.bboxMinLat + ds.bboxMaxLat) / 2).toFixed(4) : "31.1800";
    const centerLon = ds ? ((ds.bboxMinLon + ds.bboxMaxLon) / 2).toFixed(4) : "121.9500";
    const xyzUrl = withKey(`${origin}/api/gis/xyz/${code}/{z}/{x}/{y}.png`);
    const wmsBase = `${origin}/api/gis/wms/${code}`;
    const tileJsonUrl = withKey(`${origin}/api/gis/tilejson/${code}.json`);
    const safeKeyLiteral = apiKey.trim() ? JSON.stringify(apiKey.trim()) : "";

    return {
      leaflet: `import L from "leaflet";

const map = L.map("map").setView([${centerLat}, ${centerLon}], 10);

// 方式 1：接入标准 OGC WMS 动态渲染服务（支持 S-52 配色与安全等深线参数）
const encWms = L.tileLayer.wms("${wmsBase}", {
  layers: "${code}",
  styles: "${activeService?.s52Palette ?? "day"}",
  format: "image/png",
  transparent: true,
  version: "1.3.0",
  safety_contour: "${activeService?.safetyContour ?? 10}",${safeKeyLiteral ? `\n  api_key: ${safeKeyLiteral},` : ""}
}).addTo(map);

// 方式 2：接入高性能 XYZ 瓦片金字塔
const encXyz = L.tileLayer("${xyzUrl}", {
  minZoom: ${activeService?.minZoom ?? 6},
  maxZoom: ${activeService?.maxZoom ?? 16},
  attribution: "Nautical Chart Hub ENC",
});`,

      openlayers: `import Map from "ol/Map";
import View from "ol/View";
import TileLayer from "ol/layer/Tile";
import XYZ from "ol/source/XYZ";
import TileWMS from "ol/source/TileWMS";
import { fromLonLat } from "ol/proj";

const map = new Map({
  target: "map",
  layers: [
    // XYZ 瓦片金字塔图层
    new TileLayer({
      source: new XYZ({
        url: "${xyzUrl}",
        maxZoom: ${activeService?.maxZoom ?? 16},
      }),
    }),
    // 或使用 OGC WMS 图层
    new TileLayer({
      visible: false,
      source: new TileWMS({
        url: "${wmsBase}",
        params: {
          LAYERS: "${code}",
          STYLES: "${activeService?.s52Palette ?? "day"}",
          TILED: true,${safeKeyLiteral ? `\n          API_KEY: ${safeKeyLiteral},` : ""}
        },
      }),
    }),
  ],
  view: new View({
    center: fromLonLat([${centerLon}, ${centerLat}]),
    zoom: 10,
  }),
});`,

      maplibre: `import maplibregl from "maplibre-gl";

const map = new maplibregl.Map({
  container: "map",
  center: [${centerLon}, ${centerLat}],
  zoom: 10,
  style: {
    version: 8,
    sources: {
      "nautical-chart": {
        type: "raster",
        url: "${tileJsonUrl}",
        tileSize: 256,
      },
    },
    layers: [
      {
        id: "nautical-chart-layer",
        type: "raster",
        source: "nautical-chart",
      },
    ],
  },
});`,

      cesium: `import * as Cesium from "cesium";

const viewer = new Cesium.Viewer("cesiumContainer");

// 方式 1：接入 OGC WMTS / XYZ 瓦片金字塔叠加至三维地球
const encProvider = new Cesium.UrlTemplateImageryProvider({
  url: "${xyzUrl}",
  minimumLevel: ${activeService?.minZoom ?? 6},
  maximumLevel: ${activeService?.maxZoom ?? 16},
  rectangle: Cesium.Rectangle.fromDegrees(
    ${ds?.bboxMinLon ?? 121.35},
    ${ds?.bboxMinLat ?? 30.85},
    ${ds?.bboxMaxLon ?? 122.45},
    ${ds?.bboxMaxLat ?? 31.55}
  ),
});
viewer.imageryLayers.addImageryProvider(encProvider);

// 方式 2：接入 OGC WMS 1.3.0
const wmsProvider = new Cesium.WebMapServiceImageryProvider({
  url: "${wmsBase}",
  layers: "${code}",
  parameters: {
    transparent: true,
    format: "image/png",
    styles: "${activeService?.s52Palette ?? "day"}",${safeKeyLiteral ? `\n    api_key: ${safeKeyLiteral},` : ""}
  },
});`,

      qgis: `# QGIS 3.x 桌面端直接接入指引

1. 接入标准 WMS / WMTS 服务：
   - 打开 QGIS -> 数据源管理器 -> WMS/WMTS -> 新建连接
   - 名称：Nautical Chart Hub - ${activeService?.title ?? code}
   - URL (WMS)：${withKey(`${origin}/api/gis/wms/${code}?SERVICE=WMS&REQUEST=GetCapabilities`)}
   - URL (WMTS)：${withKey(`${origin}/api/gis/wmts/${code}?SERVICE=WMTS&REQUEST=GetCapabilities`)}
   - 点击「连接」后即可勾选全图层或单个 S-57 物标子图层（DEPARE / LIGHTS / BOYLAT / SOUNDG 等）直接加载并支持点选查询！

2. 接入 XYZ Tiles 瓦片金字塔：
   - 浏览器面板 -> XYZ Tiles -> 右键「新建连接」
   - URL：${xyzUrl}
   - 最小缩放级别：${activeService?.minZoom ?? 6}，最大缩放级别：${activeService?.maxZoom ?? 16}

3. 接入 OGC WFS 矢量要素：
   - 数据源管理器 -> WFS / OGC API - Features -> 新建连接
   - URL：${withKey(`${origin}/api/gis/wfs/${code}`)}`,
    };
  }, [activeService, origin, keyParam, apiKey]);

  const buildDebugUrl = (): string => {
    if (!activeService || !activeService.dataset) return "";
    const code = activeService.serviceCode;
    const ds = activeService.dataset;
    const bbox = `${ds.bboxMinLon},${ds.bboxMinLat},${ds.bboxMaxLon},${ds.bboxMaxLat}`;
    const cLon = (ds.bboxMinLon + ds.bboxMaxLon) / 2;
    const cLat = (ds.bboxMinLat + ds.bboxMaxLat) / 2;
    const parsedZ = Number.parseInt(debugZoom, 10);
    const z = Number.isNaN(parsedZ) ? 9 : Math.max(0, Math.min(18, parsedZ));
    const tile = lonLatToTile(cLon, cLat, z);

    let url = "";
    switch (debugOp) {
      case "wms_capabilities":
        url = `/api/gis/wms/${code}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetCapabilities`;
        break;
      case "wms_getmap":
        url = `/api/gis/wms/${code}?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&SRS=EPSG:4326&BBOX=${bbox}&WIDTH=512&HEIGHT=320&FORMAT=image/png&TRANSPARENT=false&STYLES=${debugStyle}&SAFETY_CONTOUR=${debugSafety}`;
        break;
      case "wms_getfeatureinfo":
        url = `/api/gis/wms/${code}?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetFeatureInfo&SRS=EPSG:4326&BBOX=${bbox}&WIDTH=512&HEIGHT=320&X=256&Y=160&INFO_FORMAT=application/json`;
        break;
      case "wmts_capabilities":
        url = `/api/gis/wmts/${code}?SERVICE=WMTS&REQUEST=GetCapabilities`;
        break;
      case "wmts_gettile":
        url = `/api/gis/wmts/${code}?SERVICE=WMTS&REQUEST=GetTile&TILEMATRIXSET=WebMercatorQuad&TILEMATRIX=${z}&TILEROW=${tile.y}&TILECOL=${tile.x}&STYLE=${debugStyle}&SAFETY_CONTOUR=${debugSafety}`;
        break;
      case "xyz_tile":
        url = `/api/gis/xyz/${code}/${z}/${tile.x}/${tile.y}.png?style=${debugStyle}&safety_contour=${debugSafety}`;
        break;
      case "tms_tile":
        url = `/api/gis/tms/${code}/${z}/${tile.x}/${tile.tmsY}.png?style=${debugStyle}&safety_contour=${debugSafety}`;
        break;
      case "tilejson":
        url = `/api/gis/tilejson/${code}.json`;
        break;
      case "wfs_getfeature":
        url = `/api/gis/wfs/${code}?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature&COUNT=20`;
        break;
    }
    return withKey(url);
  };

  const runLiveTest = async () => {
    const url = buildDebugUrl();
    if (!url) return;
    setDebugLoading(true);
    const t0 = performance.now();
    try {
      const headers: Record<string, string> = {};
      if (apiKey.trim()) {
        headers["X-API-Key"] = apiKey.trim();
      }
      const resp = await fetch(url, { headers });
      const latencyMs = Math.round(performance.now() - t0);
      const contentType = resp.headers.get("content-type") ?? "unknown";
      const cacheHeader = resp.headers.get("x-tile-cache") ?? "N/A";
      const renderHeader = resp.headers.get("x-render-time-ms") ?? "—";
      const rateRemaining = resp.headers.get("x-ratelimit-remaining") ?? "无限制";

      if (lastObjectUrlRef.current) {
        URL.revokeObjectURL(lastObjectUrlRef.current);
        lastObjectUrlRef.current = null;
      }
      if (contentType.startsWith("image/")) {
        const blob = await resp.blob();
        const imageUrl = URL.createObjectURL(blob);
        lastObjectUrlRef.current = imageUrl;
        setDebugResult({
          url,
          status: resp.status,
          latencyMs,
          contentType,
          cacheHeader,
          renderHeader,
          rateRemaining,
          isImage: true,
          imageUrl,
        });
      } else {
        const textBody = await resp.text();
        setDebugResult({
          url,
          status: resp.status,
          latencyMs,
          contentType,
          cacheHeader,
          renderHeader,
          rateRemaining,
          isImage: false,
          textBody,
        });
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "请求发送失败");
    } finally {
      setDebugLoading(false);
    }
  };

  return (
    <AppShell>
      <div className="space-y-5 max-w-[1600px] mx-auto">
        {isError && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 flex items-center justify-between text-xs text-rose-200">
            <span className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-400" />
              加载海图服务列表失败，请重试。
            </span>
            <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => void refetch()}>
              <RefreshCw className="w-3 h-3 mr-1" /> 重试
            </Button>
          </div>
        )}
        {/* Service Selector & Optional API Key Bar */}
        <Card className="bg-card/90 border-border">
          <CardContent className="p-4 flex flex-col md:flex-row md:items-end gap-4">
            <div className="space-y-1.5 flex-1">
              <Label className="text-xs">选择目标海图发布服务</Label>
              <Select value={selectedCode} onValueChange={setSelectedCode}>
                <SelectTrigger className="bg-background border-border text-xs">
                  <SelectValue placeholder="选择海图服务" />
                </SelectTrigger>
                <SelectContent>
                  {services?.map(s => (
                    <SelectItem key={s.id} value={s.serviceCode}>
                      {s.serviceCode} · {s.title} ({s.accessMode === "private" ? "私有鉴权" : "公开"})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5 flex-1">
              <Label className="text-xs flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-amber-400" />
                注入 API Key（私有服务必填，自动拼装至所有端点与代码）
              </Label>
              <Input
                value={apiKey}
                onChange={e => setApiKey(e.target.value)}
                placeholder="可选，例如：cp_live_..."
                className="bg-background border-border text-xs font-mono"
              />
            </div>
          </CardContent>
        </Card>

        {/* Endpoints + Live Debugger Grid */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
          {/* Standard Endpoint URLs */}
          <Card className="xl:col-span-6 bg-card/90 border-border">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-semibold">标准 WebGIS 服务端点速查</CardTitle>
              <CardDescription className="text-xs">
                所有端点已默认启用 CORS 跨域头，可直接供浏览器 WebGIS 及桌面 GIS 软件挂载
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2.5">
              {endpoints.map(ep => (
                <div
                  key={ep.id}
                  className="rounded-lg border border-border/80 bg-secondary/35 p-2.5 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Badge className="bg-sky-500/15 text-sky-300 border-sky-500/35 font-mono text-[10px]">
                        {ep.protocol}
                      </Badge>
                      <span className="text-xs font-medium">{ep.label}</span>
                    </div>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void copyText(ep.id, ep.url)}
                      className="h-6 px-2 text-[11px] text-cyan-300"
                    >
                      {copiedId === ep.id ? (
                        <Check className="w-3 h-3 mr-1" />
                      ) : (
                        <Copy className="w-3 h-3 mr-1" />
                      )}
                      复制
                    </Button>
                  </div>
                  <div className="font-mono text-[11px] text-muted-foreground break-all bg-background/80 rounded px-2 py-1 border border-border/50">
                    {ep.url}
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>

          {/* Live OGC API Playground */}
          <Card className="xl:col-span-6 bg-card/90 border-border flex flex-col">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-semibold flex items-center gap-2">
                <Terminal className="w-4 h-4 text-cyan-400" />
                在线 OGC 协议调试器 (Live Playground)
              </CardTitle>
              <CardDescription className="text-xs">
                向本机 OGC 服务发送真实 HTTP 请求，查验状态码、瓦片缓存命中头与实时出图/XML/JSON 响应
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3.5 flex-1 flex flex-col">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="col-span-2 space-y-1">
                  <Label className="text-[11px]">测试协议与操作</Label>
                  <Select value={debugOp} onValueChange={v => setDebugOp(v as DebugOp)}>
                    <SelectTrigger className="bg-background border-border text-xs font-mono">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="wms_getmap">WMS GetMap (PNG 出图)</SelectItem>
                      <SelectItem value="wms_capabilities">WMS GetCapabilities (XML)</SelectItem>
                      <SelectItem value="wms_getfeatureinfo">WMS GetFeatureInfo (拾取)</SelectItem>
                      <SelectItem value="wmts_capabilities">WMTS GetCapabilities (XML)</SelectItem>
                      <SelectItem value="wmts_gettile">WMTS GetTile (KVP 瓦片)</SelectItem>
                      <SelectItem value="xyz_tile">XYZ Tile (256px 瓦片)</SelectItem>
                      <SelectItem value="tms_tile">TMS Tile (Y翻转瓦片)</SelectItem>
                      <SelectItem value="tilejson">TileJSON 3.0 元数据</SelectItem>
                      <SelectItem value="wfs_getfeature">WFS GetFeature (GeoJSON)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1">
                  <Label className="text-[11px]">S-52 配色</Label>
                  <Select value={debugStyle} onValueChange={setDebugStyle}>
                    <SelectTrigger className="bg-background border-border text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="day">day</SelectItem>
                      <SelectItem value="dusk">dusk</SelectItem>
                      <SelectItem value="night">night</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1">
                  <Label className="text-[11px]">安全水深 / 层级 Z</Label>
                  <div className="flex gap-1">
                    <Input
                      value={debugSafety}
                      onChange={e => setDebugSafety(e.target.value)}
                      className="bg-background border-border text-xs font-mono px-2"
                      title="安全等深线(m)"
                    />
                    <Input
                      value={debugZoom}
                      onChange={e => setDebugZoom(e.target.value)}
                      className="bg-background border-border text-xs font-mono px-2"
                      title="缩放层级Z"
                    />
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <div className="flex-1 font-mono text-[11px] bg-background border border-border rounded-md px-2.5 py-2 truncate text-sky-300">
                  GET {buildDebugUrl()}
                </div>
                <Button
                  size="sm"
                  disabled={debugLoading || !activeService}
                  onClick={() => void runLiveTest()}
                  className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs shrink-0"
                >
                  <Play className="w-3.5 h-3.5 mr-1" />
                  {debugLoading ? "请求中..." : "发送请求"}
                </Button>
              </div>

              {/* Response Panel */}
              {debugResult ? (
                <div className="flex-1 rounded-lg border border-border bg-[#050d17] overflow-hidden flex flex-col">
                  <div className="px-3 py-2 bg-secondary/70 border-b border-border flex flex-wrap items-center gap-3 text-[11px] font-mono">
                    <Badge
                      className={
                        debugResult.status < 300
                          ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/40"
                          : "bg-destructive/20 text-destructive border-destructive/40"
                      }
                    >
                      HTTP {debugResult.status}
                    </Badge>
                    <span className="text-cyan-300">耗时 {debugResult.latencyMs} ms</span>
                    <span className="text-muted-foreground">Cache: {debugResult.cacheHeader}</span>
                    <span className="text-muted-foreground">Render: {debugResult.renderHeader} ms</span>
                    <span className="text-amber-300">限流剩余: {debugResult.rateRemaining}</span>
                  </div>

                  {debugResult.isImage && debugResult.imageUrl ? (
                    <div className="p-4 flex items-center justify-center min-h-[260px]">
                      <img
                        src={debugResult.imageUrl}
                        alt="Live GIS Response"
                        className="max-h-[300px] border border-border rounded shadow-lg"
                      />
                    </div>
                  ) : (
                    <pre className="p-3 text-[11px] font-mono text-sky-100/90 overflow-auto max-h-[320px] whitespace-pre-wrap break-all">
                      {debugResult.textBody}
                    </pre>
                  )}
                </div>
              ) : (
                <div className="flex-1 min-h-[220px] rounded-lg border border-dashed border-border flex items-center justify-center text-xs text-muted-foreground">
                  选择上方协议操作并点击「发送请求」，即时查验服务端真实响应
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Multi-Client SDK Code Snippets */}
        <Card className="bg-card/90 border-border">
          <CardHeader className="pb-3">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <Code2 className="w-4 h-4 text-sky-400" />
              多端 WebGIS 接入代码示例
            </CardTitle>
            <CardDescription className="text-xs">
              自动生成适用于 Leaflet、OpenLayers、MapLibre GL、CesiumJS 与 QGIS 的完整接入代码
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Tabs defaultValue="leaflet" className="w-full">
              <TabsList className="bg-secondary/70 border border-border">
                <TabsTrigger value="leaflet" className="text-xs">Leaflet</TabsTrigger>
                <TabsTrigger value="openlayers" className="text-xs">OpenLayers</TabsTrigger>
                <TabsTrigger value="maplibre" className="text-xs">MapLibre GL</TabsTrigger>
                <TabsTrigger value="cesium" className="text-xs">CesiumJS (3D)</TabsTrigger>
                <TabsTrigger value="qgis" className="text-xs">QGIS 桌面端</TabsTrigger>
              </TabsList>

              {(["leaflet", "openlayers", "maplibre", "cesium", "qgis"] as const).map(tab => (
                <TabsContent key={tab} value={tab} className="mt-3">
                  <div className="relative rounded-lg border border-border bg-[#050d17] overflow-hidden">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void copyText(`code-${tab}`, snippets[tab])}
                      className="absolute top-2.5 right-2.5 h-7 text-xs bg-card/90 border-border"
                    >
                      {copiedId === `code-${tab}` ? (
                        <Check className="w-3.5 h-3.5 mr-1 text-emerald-400" />
                      ) : (
                        <Copy className="w-3.5 h-3.5 mr-1" />
                      )}
                      复制代码
                    </Button>
                    <pre className="p-4 text-xs font-mono text-sky-100/90 overflow-x-auto leading-relaxed">
                      {snippets[tab]}
                    </pre>
                  </div>
                </TabsContent>
              ))}
            </Tabs>
          </CardContent>
        </Card>
      </div>
    </AppShell>
  );
}
