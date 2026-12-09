import { AppShell } from "@/components/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { trpc } from "@/lib/trpc";
import { formatDMS, type S52Palette } from "@shared/nautical";
import L from "leaflet";
import {
  Compass,
  Crosshair,
  Eye,
  Info,
  Layers,
  Loader2,
  LocateFixed,
  SplitSquareHorizontal,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

type PreviewProtocol = "WMS" | "WMTS" | "XYZ" | "TMS";
type BaseMapKind = "carto-dark" | "osm" | "none";

interface FeatureInfoResponse {
  queryPoint: { lon: number; lat: number };
  serviceCode: string;
  totalFeatures: number;
  features: Array<{
    id: string;
    layer: string;
    name: string;
    properties: Record<string, unknown>;
  }>;
}

export default function Preview() {
  const { data: services, isLoading } = trpc.services.list.useQuery();

  // Parse optional ?service=... query param
  const initialSlug = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get("service") ?? "";
  }, []);

  const [selectedCode, setSelectedCode] = useState<string>(initialSlug);
  const [protocol, setProtocol] = useState<PreviewProtocol>("WMS");
  const [baseMap, setBaseMap] = useState<BaseMapKind>("carto-dark");
  const [opacity, setOpacity] = useState(0.92);
  const [palette, setPalette] = useState<S52Palette>("day");
  const [safetyContour, setSafetyContour] = useState(10);
  const [showGrid, setShowGrid] = useState(false);
  const [showWfsOverlay, setShowWfsOverlay] = useState(false);
  const [previewApiKey, setPreviewApiKey] = useState("");

  // Split-Screen Swipe Comparison state
  const [swipeEnabled, setSwipeEnabled] = useState(false);
  const [swipePos, setSwipePos] = useState(50);
  const swipePosRef = useRef(50);
  const [rightPalette, setRightPalette] = useState<S52Palette>("night");
  const [draggingSwipe, setDraggingSwipe] = useState(false);

  // Live coordinate & scale HUD
  const [cursorCoords, setCursorCoords] = useState<{ lat: number; lon: number }>({
    lat: 31.18,
    lon: 121.95,
  });
  const [zoomLevel, setZoomLevel] = useState(10);

  // WMS GetFeatureInfo Inspector
  const [pickingInfo, setPickingInfo] = useState(false);
  const [featureInfo, setFeatureInfo] = useState<FeatureInfoResponse | null>(null);

  // Leaflet refs
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const baseLayerRef = useRef<L.TileLayer | null>(null);
  const primaryLayerRef = useRef<L.Layer | null>(null);
  const rightLayerRef = useRef<L.Layer | null>(null);
  const wfsLayerRef = useRef<L.GeoJSON | null>(null);
  const clickMarkerRef = useRef<L.CircleMarker | null>(null);

  const runningServices = useMemo(
    () => (services ?? []).filter(s => s.status === "running"),
    [services]
  );

  const activeService = useMemo(() => {
    if (!runningServices.length) return null;
    return runningServices.find(s => s.serviceCode === selectedCode) ?? runningServices[0];
  }, [runningServices, selectedCode]);

  // Sync defaults when switching active service
  useEffect(() => {
    if (!activeService) return;
    if (selectedCode !== activeService.serviceCode) {
      setSelectedCode(activeService.serviceCode);
    }
    setPalette(activeService.s52Palette);
    setSafetyContour(activeService.safetyContour);
    setRightPalette(activeService.s52Palette === "night" ? "day" : "night");
  }, [activeService?.id]);

  // Initialize Leaflet Map once
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;
    const map = L.map(mapContainerRef.current, {
      center: [31.18, 121.95],
      zoom: 10,
      minZoom: 3,
      maxZoom: 18,
      zoomControl: false,
    });
    L.control.zoom({ position: "topright" }).addTo(map);
    L.control.scale({ position: "bottomright", metric: true, imperial: true }).addTo(map);

    map.on("mousemove", e => {
      setCursorCoords({ lat: e.latlng.lat, lon: e.latlng.lng });
    });
    map.on("zoomend", () => {
      setZoomLevel(map.getZoom());
    });

    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Fit bounds when active service changes
  const flyToServiceBounds = () => {
    const map = mapRef.current;
    const ds = activeService?.dataset;
    if (!map || !ds) return;
    map.fitBounds(
      [
        [ds.bboxMinLat, ds.bboxMinLon],
        [ds.bboxMaxLat, ds.bboxMaxLon],
      ],
      { padding: [24, 24] }
    );
  };

  useEffect(() => {
    flyToServiceBounds();
  }, [activeService?.id]);

  // Manage Base Map Layer
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (baseLayerRef.current) {
      map.removeLayer(baseLayerRef.current);
      baseLayerRef.current = null;
    }
    if (baseMap === "carto-dark") {
      baseLayerRef.current = L.tileLayer(
        "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png",
        {
          attribution: "&copy; OpenStreetMap &copy; CARTO",
          maxZoom: 19,
        }
      ).addTo(map);
      baseLayerRef.current.setZIndex(1);
    } else if (baseMap === "osm") {
      baseLayerRef.current = L.tileLayer(
        "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
        {
          attribution: "&copy; OpenStreetMap contributors",
          maxZoom: 19,
        }
      ).addTo(map);
      baseLayerRef.current.setZIndex(1);
    }
  }, [baseMap]);

  // Helper to construct a Leaflet chart layer for any protocol + palette
  const createChartLayer = (
    svcCode: string,
    proto: PreviewProtocol,
    pal: S52Palette,
    sc: number,
    grid: boolean,
    op: number,
    zIndex: number,
    apiKey: string
  ): L.TileLayer => {
    const trimmedKey = apiKey.trim();
    const keyAmp = trimmedKey ? `&api_key=${encodeURIComponent(trimmedKey)}` : "";
    const querySuffix = `?style=${pal}&safety_contour=${sc}&grid=${grid ? "1" : "0"}${keyAmp}`;
    if (proto === "WMS") {
      return L.tileLayer.wms(`/api/gis/wms/${svcCode}`, {
        layers: svcCode,
        styles: pal,
        format: "image/png",
        transparent: true,
        version: "1.3.0",
        opacity: op,
        zIndex,
        // Custom S-52 params forwarded automatically by Leaflet WMS
        ...({
          safety_contour: String(sc),
          grid: grid ? "1" : "0",
          ...(trimmedKey ? { api_key: trimmedKey } : {}),
        } as Record<string, string>),
      });
    }
    if (proto === "WMTS") {
      return L.tileLayer(
        `/api/gis/wmts/${svcCode}/WebMercatorQuad/{z}/{y}/{x}.png${querySuffix}`,
        { opacity: op, maxZoom: 18, zIndex }
      );
    }
    if (proto === "TMS") {
      return L.tileLayer(`/api/gis/tms/${svcCode}/{z}/{x}/{y}.png${querySuffix}`, {
        tms: true,
        opacity: op,
        maxZoom: 18,
        zIndex,
      });
    }
    return L.tileLayer(`/api/gis/xyz/${svcCode}/{z}/{x}/{y}.png${querySuffix}`, {
      opacity: op,
      maxZoom: 18,
      zIndex,
    });
  };

  // Mount / update Primary Nautical Chart Layer
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !activeService) return;
    if (primaryLayerRef.current) {
      map.removeLayer(primaryLayerRef.current);
      primaryLayerRef.current = null;
    }

    const layer = createChartLayer(
      activeService.serviceCode,
      protocol,
      palette,
      safetyContour,
      showGrid,
      opacity,
      10,
      previewApiKey
    );
    layer.addTo(map);
    primaryLayerRef.current = layer;
  }, [activeService?.serviceCode, protocol, palette, safetyContour, showGrid, opacity, previewApiKey]);

  const applySwipeClip = () => {
    const map = mapRef.current;
    const rightLayer = rightLayerRef.current as L.TileLayer | null;
    if (!map || !rightLayer) return;
    const container = rightLayer.getContainer();
    if (!container) return;
    const size = map.getSize();
    const nw = map.containerPointToLayerPoint([0, 0]);
    const se = map.containerPointToLayerPoint(size);
    const clipX = nw.x + (size.x * swipePosRef.current) / 100;
    container.style.clip = `rect(${nw.y}px, ${se.x}px, ${se.y}px, ${clipX}px)`;
  };

  // Mount / update Right-Side Swipe Comparison Layer (does NOT recreate on swipePos drag)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !activeService) return;
    if (rightLayerRef.current) {
      map.removeLayer(rightLayerRef.current);
      rightLayerRef.current = null;
    }
    if (!swipeEnabled) return;

    const rightLayer = createChartLayer(
      activeService.serviceCode,
      "XYZ",
      rightPalette,
      safetyContour,
      showGrid,
      opacity,
      20,
      previewApiKey
    );
    rightLayer.addTo(map);
    rightLayerRef.current = rightLayer;

    applySwipeClip();
    map.on("move zoom resize", applySwipeClip);
    return () => {
      map.off("move zoom resize", applySwipeClip);
    };
  }, [swipeEnabled, rightPalette, activeService?.serviceCode, safetyContour, showGrid, opacity, previewApiKey]);

  // Smoothly clip right-side comparison layer on swipe drag without reloading tiles
  useEffect(() => {
    swipePosRef.current = swipePos;
    if (swipeEnabled) {
      applySwipeClip();
    }
  }, [swipePos, swipeEnabled]);

  // Mount / update WFS GeoJSON Vector Overlay
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !activeService) return;
    if (wfsLayerRef.current) {
      map.removeLayer(wfsLayerRef.current);
      wfsLayerRef.current = null;
    }
    if (!showWfsOverlay) return;

    let cancelled = false;
    const keyQuery = previewApiKey.trim()
      ? `?api_key=${encodeURIComponent(previewApiKey.trim())}`
      : "";
    void fetch(`/api/gis/geojson/${activeService.serviceCode}${keyQuery}`)
      .then(r => r.json())
      .then(geojson => {
        if (cancelled || !mapRef.current) return;
        const layer = L.geoJSON(geojson, {
          style: feature => {
            const code = feature?.properties?.layerCode;
            if (code === "FAIRWY") return { color: "#22d3ee", weight: 2.2, fillOpacity: 0.14 };
            if (code === "RESARE") return { color: "#f43f5e", weight: 2, dashArray: "5 4", fillOpacity: 0.12 };
            if (code === "ACHARE") return { color: "#f59e0b", weight: 1.8, dashArray: "4 3", fillOpacity: 0.1 };
            if (code === "NAVWNG") return { color: "#fbbf24", weight: 2.2, dashArray: "6 3", fillOpacity: 0.18 };
            if (code === "MPAARE") return { color: "#10b981", weight: 2, dashArray: "7 4", fillOpacity: 0.14 };
            if (code === "BATHYG") return { color: "#38bdf8", weight: 0.8, fillOpacity: 0.15 };
            if (code === "WTRLVL") return { color: "#6366f1", weight: 1, fillOpacity: 0.15 };
            return { color: "#38bdf8", weight: 1.2, fillOpacity: 0.04 };
          },
          pointToLayer: (feature, latlng) => {
            const code = feature?.properties?.layerCode;
            const color =
              code === "LIGHTS"
                ? "#fbbf24"
                : code === "WRECKS"
                  ? "#ef4444"
                  : code === "NAVWNG"
                    ? "#f59e0b"
                    : code === "CURRNT"
                      ? "#22d3ee"
                  : code === "BOYLAT"
                    ? "#22c55e"
                    : "#38bdf8";
            return L.circleMarker(latlng, {
              radius: code === "SOUNDG" ? 3 : 5,
              color,
              fillColor: color,
              fillOpacity: 0.85,
              weight: 1.5,
            });
          },
          onEachFeature: (feature, lyr) => {
            const p = feature.properties || {};
            lyr.bindTooltip(
              `<div style="font-size:11px"><b>[${p.layerCode || "OBJ"}]</b> ${p.name || p.OBJNAM || ""}</div>`,
              { sticky: true }
            );
          },
        }).addTo(mapRef.current);
        layer.setZIndex?.(30);
        wfsLayerRef.current = layer;
      })
      .catch(() => {
        toast.error("加载 WFS GeoJSON 矢量叠加层失败");
      });

    return () => {
      cancelled = true;
    };
  }, [showWfsOverlay, activeService?.serviceCode, previewApiKey]);

  // Handle Map Click -> Real WMS GetFeatureInfo Query
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !activeService) return;

    const handleClick = async (e: L.LeafletMouseEvent) => {
      const size = map.getSize();
      const bounds = map.getBounds();
      const point = map.latLngToContainerPoint(e.latlng);
      // Use EPSG:3857 projected meters matching Leaflet's map projection for exact click latitude
      const swM = L.CRS.EPSG3857.project(bounds.getSouthWest());
      const neM = L.CRS.EPSG3857.project(bounds.getNorthEast());
      const bbox = `${swM.x},${swM.y},${neM.x},${neM.y}`;

      if (clickMarkerRef.current) {
        map.removeLayer(clickMarkerRef.current);
      }
      clickMarkerRef.current = L.circleMarker(e.latlng, {
        radius: 7,
        color: "#22d3ee",
        fillColor: "#0ea5e9",
        fillOpacity: 0.35,
        weight: 2,
      }).addTo(map);

      setPickingInfo(true);
      try {
        const keyAmp = previewApiKey.trim()
          ? `&api_key=${encodeURIComponent(previewApiKey.trim())}`
          : "";
        const url = `/api/gis/wms/${activeService.serviceCode}?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetFeatureInfo&SRS=EPSG:3857&BBOX=${bbox}&WIDTH=${size.x}&HEIGHT=${size.y}&X=${Math.round(point.x)}&Y=${Math.round(point.y)}&QUERY_LAYERS=${activeService.serviceCode}&INFO_FORMAT=application/json${keyAmp}`;
        const resp = await fetch(url);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const json = (await resp.json()) as FeatureInfoResponse;
        setFeatureInfo(json);
      } catch (err) {
        toast.error(`GetFeatureInfo 拾取失败: ${err instanceof Error ? err.message : ""}`);
      } finally {
        setPickingInfo(false);
      }
    };

    map.on("click", handleClick);
    return () => {
      map.off("click", handleClick);
    };
  }, [activeService?.serviceCode, previewApiKey]);

  // Approximate map scale denominator from zoom & latitude
  const approxScale = Math.round(
    (591657550.5 * Math.cos((cursorCoords.lat * Math.PI) / 180)) / Math.pow(2, zoomLevel)
  );

  // Swipe handle drag handler
  const handleSwipeMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!draggingSwipe) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const pct = ((e.clientX - rect.left) / rect.width) * 100;
    setSwipePos(Math.max(8, Math.min(92, pct)));
  };

  return (
    <AppShell fullBleed>
      <div className="flex-1 flex min-h-0 relative overflow-hidden">
        {/* Left Workbench Control Drawer */}
        <aside className="w-80 shrink-0 border-r border-border bg-card/95 backdrop-blur flex flex-col overflow-y-auto z-20">
          <div className="p-4 border-b border-border space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold flex items-center gap-1.5">
                <Layers className="w-4 h-4 text-sky-400" />
                海图服务与协议切换
              </span>
              <Button
                size="sm"
                variant="ghost"
                onClick={flyToServiceBounds}
                className="h-6 px-2 text-[11px] text-cyan-300"
              >
                <LocateFixed className="w-3 h-3 mr-1" /> 定位图幅
              </Button>
            </div>

            {isLoading ? (
              <div className="flex items-center gap-2 text-xs text-muted-foreground py-2">
                <Loader2 className="w-4 h-4 animate-spin" /> 加载服务中...
              </div>
            ) : (
              <Select value={selectedCode} onValueChange={setSelectedCode}>
                <SelectTrigger className="bg-background border-border text-xs">
                  <SelectValue placeholder="选择运行中的海图服务" />
                </SelectTrigger>
                <SelectContent>
                  {runningServices.map(s => (
                    <SelectItem key={s.id} value={s.serviceCode}>
                      {s.serviceCode} · {s.dataset?.code}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}

            {/* Protocol Quick Pills */}
            <div className="space-y-1.5">
              <Label className="text-[11px] text-muted-foreground">WebGIS 服务接入协议</Label>
              <div className="grid grid-cols-4 gap-1.5">
                {(["WMS", "WMTS", "XYZ", "TMS"] as PreviewProtocol[]).map(p => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setProtocol(p)}
                    className={`py-1.5 rounded-md font-mono text-xs font-semibold border transition-all ${
                      protocol === p
                        ? "bg-sky-500/20 border-sky-400 text-sky-200"
                        : "bg-secondary/40 border-border text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between text-xs pt-1">
              <span className="text-muted-foreground">叠加 WFS GeoJSON 矢量层</span>
              <Switch checked={showWfsOverlay} onCheckedChange={setShowWfsOverlay} />
            </div>

            {activeService?.accessMode === "private" && (
              <div className="space-y-1 pt-1">
                <Label className="text-[11px] text-amber-300">私有服务预览密钥 (API Key)</Label>
                <input
                  type="password"
                  value={previewApiKey}
                  onChange={e => setPreviewApiKey(e.target.value)}
                  placeholder="输入 cp_live_... 密钥以预览"
                  className="w-full h-8 px-2.5 rounded-md bg-background border border-amber-500/40 text-xs font-mono text-foreground focus:outline-none focus:ring-1 focus:ring-amber-400"
                />
              </div>
            )}
          </div>

          {/* S-52 Live Rendering Overrides */}
          <div className="p-4 border-b border-border space-y-3.5">
            <div className="text-xs font-semibold flex items-center gap-1.5">
              <Eye className="w-4 h-4 text-cyan-400" />
              S-52 实时视觉参数
            </div>

            <div className="space-y-1.5">
              <Label className="text-[11px] text-muted-foreground">航海配色模式</Label>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    ["day", "日间"],
                    ["dusk", "黄昏"],
                    ["night", "夜间"],
                  ] as const
                ).map(([val, lbl]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setPalette(val)}
                    className={`py-1.5 rounded-md text-xs border transition-colors ${
                      palette === val
                        ? "bg-cyan-500/20 border-cyan-400 text-cyan-200 font-medium"
                        : "bg-secondary/40 border-border text-muted-foreground"
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-xs">
                <span className="text-muted-foreground">安全等深线阈值</span>
                <span className="font-mono font-semibold text-cyan-300">{safetyContour} m</span>
              </div>
              <input
                type="range"
                min={2}
                max={30}
                value={safetyContour}
                onChange={e => setSafetyContour(Number(e.target.value))}
                className="w-full accent-cyan-400"
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-xs">
                <span className="text-muted-foreground">海图图层透明度</span>
                <span className="font-mono font-semibold">{Math.round(opacity * 100)}%</span>
              </div>
              <input
                type="range"
                min={0.15}
                max={1}
                step={0.05}
                value={opacity}
                onChange={e => setOpacity(Number(e.target.value))}
                className="w-full accent-sky-400"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-[11px] text-muted-foreground">底图切换</Label>
              <Select value={baseMap} onValueChange={v => setBaseMap(v as BaseMapKind)}>
                <SelectTrigger className="bg-background border-border text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="carto-dark">Carto Dark 暗色底图</SelectItem>
                  <SelectItem value="osm">OpenStreetMap 标准底图</SelectItem>
                  <SelectItem value="none">纯海图视图（无底图）</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">叠加经纬网格线</span>
              <Switch checked={showGrid} onCheckedChange={setShowGrid} />
            </div>
          </div>

          {/* Split-Screen Swipe Compare */}
          <div className="p-4 border-b border-border space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold flex items-center gap-1.5">
                <SplitSquareHorizontal className="w-4 h-4 text-amber-400" />
                双图卷帘对比模式
              </span>
              <Switch checked={swipeEnabled} onCheckedChange={setSwipeEnabled} />
            </div>
            {swipeEnabled && (
              <div className="space-y-2.5 rounded-lg bg-secondary/40 border border-border p-3">
                <p className="text-[11px] text-muted-foreground">
                  拖动地图中央竖向滑块，对比左侧 <strong className="text-sky-300">{protocol} ({palette})</strong> 与右侧 <strong className="text-amber-300">XYZ ({rightPalette})</strong> 渲染效果
                </p>
                <div className="space-y-1">
                  <Label className="text-[11px] text-muted-foreground">右侧对比配色</Label>
                  <Select
                    value={rightPalette}
                    onValueChange={v => setRightPalette(v as S52Palette)}
                  >
                    <SelectTrigger className="bg-background border-border text-xs h-8">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="day">日间模式 (Day)</SelectItem>
                      <SelectItem value="dusk">黄昏模式 (Dusk)</SelectItem>
                      <SelectItem value="night">夜间模式 (Night)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            )}
          </div>

          {/* Click GetFeatureInfo Tip */}
          <div className="p-4 text-[11px] text-muted-foreground space-y-1.5">
            <div className="flex items-center gap-1.5 text-foreground font-medium">
              <Crosshair className="w-3.5 h-3.5 text-cyan-400" />
              要素属性点选拾取 (GetFeatureInfo)
            </div>
            <p className="leading-relaxed">
              直接点击右侧海图任意水深区域、灯塔、浮标、航道或禁航区，系统将实时调用标准 OGC WMS GetFeatureInfo 返回 S-57 物标属性。
            </p>
          </div>
        </aside>

        {/* Main Map Canvas */}
        <div
          className="flex-1 relative min-h-[540px]"
          onMouseMove={handleSwipeMouseMove}
          onMouseUp={() => setDraggingSwipe(false)}
          onMouseLeave={() => setDraggingSwipe(false)}
        >
          <div ref={mapContainerRef} className="w-full h-full" />

          {/* Split-Screen Draggable Divider Overlay */}
          {swipeEnabled && (
            <div
              className="absolute top-0 bottom-0 z-[500] pointer-events-none"
              style={{ left: `${swipePos}%` }}
            >
              <div className="w-0.5 h-full bg-cyan-400 shadow-[0_0_12px_#22d3ee]" />
              <div
                onMouseDown={() => setDraggingSwipe(true)}
                className="pointer-events-auto cursor-ew-resize absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-9 h-9 rounded-full bg-card border-2 border-cyan-400 flex items-center justify-center shadow-lg"
                title="左右拖动卷帘对比"
              >
                <SplitSquareHorizontal className="w-4 h-4 text-cyan-300" />
              </div>
              <div className="absolute top-3 right-3 px-2 py-0.5 rounded bg-card/90 border border-border text-[10px] font-mono whitespace-nowrap text-sky-300">
                左：{protocol} · {palette.toUpperCase()}
              </div>
              <div className="absolute top-3 left-3 px-2 py-0.5 rounded bg-card/90 border border-border text-[10px] font-mono whitespace-nowrap text-amber-300">
                右：XYZ · {rightPalette.toUpperCase()}
              </div>
            </div>
          )}

          {/* Top Floating Active Service HUD Pill */}
          {activeService && (
            <div className="absolute top-3 left-3 z-[450] flex flex-wrap items-center gap-2 rounded-lg bg-card/90 backdrop-blur border border-border px-3 py-1.5 text-xs shadow-lg">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              <span className="font-mono font-bold text-cyan-300">{activeService.serviceCode}</span>
              <Badge className="bg-sky-500/15 text-sky-300 border-sky-500/35 text-[10px] font-mono">
                {protocol}
              </Badge>
              <span className="text-muted-foreground hidden md:inline">
                安全水深 {safetyContour}m · {palette.toUpperCase()}
              </span>
            </div>
          )}

          {/* WMS GetFeatureInfo Result Drawer */}
          {(pickingInfo || featureInfo) && (
            <div className="absolute top-14 right-3 z-[550] w-80 max-w-[90vw] max-h-[68vh] rounded-xl bg-card/95 backdrop-blur border border-sky-500/45 shadow-2xl flex flex-col overflow-hidden">
              <div className="px-3.5 py-2.5 bg-secondary/80 border-b border-border flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-semibold">
                  <Info className="w-3.5 h-3.5 text-cyan-400" />
                  WMS GetFeatureInfo 属性拾取
                </div>
                <button
                  onClick={() => setFeatureInfo(null)}
                  className="p-0.5 rounded hover:bg-background text-muted-foreground"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="p-3 overflow-y-auto space-y-2.5 text-xs">
                {pickingInfo ? (
                  <div className="py-6 flex items-center justify-center gap-2 text-muted-foreground">
                    <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
                    正在空间检索 S-57 物标...
                  </div>
                ) : featureInfo ? (
                  <>
                    <div className="rounded-md bg-background/80 border border-border px-2.5 py-1.5 font-mono text-[11px] flex justify-between">
                      <span className="text-muted-foreground">查询点坐标</span>
                      <span className="text-cyan-300">
                        {featureInfo.queryPoint.lon.toFixed(4)}°E, {featureInfo.queryPoint.lat.toFixed(4)}°N
                      </span>
                    </div>

                    {featureInfo.features.length === 0 ? (
                      <div className="py-4 text-center text-muted-foreground">
                        当前点位未命中海图要素，请点击水深区、航道、灯塔或浮标
                      </div>
                    ) : (
                      featureInfo.features.map(ft => (
                        <div
                          key={ft.id}
                          className="rounded-lg border border-border/80 bg-secondary/45 p-2.5 space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <Badge className="bg-sky-500/15 text-sky-300 border-sky-500/35 font-mono text-[10px]">
                              {ft.layer}
                            </Badge>
                            <span className="font-mono text-[10px] text-muted-foreground truncate">
                              {ft.id}
                            </span>
                          </div>
                          <div className="font-semibold text-foreground">{ft.name}</div>
                          <div className="grid grid-cols-2 gap-1 pt-1 border-t border-border/60 text-[11px]">
                            {Object.entries(ft.properties)
                              .filter(([k]) => k !== "OBJL" && k !== "OBJNAM")
                              .slice(0, 6)
                              .map(([k, v]) => (
                                <div key={k} className="truncate">
                                  <span className="font-mono text-muted-foreground">{k}: </span>
                                  <span className="font-mono text-cyan-200">{String(v)}</span>
                                </div>
                              ))}
                          </div>
                        </div>
                      ))
                    )}
                  </>
                ) : null}
              </div>
            </div>
          )}

          {/* Bottom Maritime Telemetry Status Bar (Coordinates, DMS, Zoom, Scale) */}
          <div className="absolute bottom-3 left-3 z-[450] flex flex-wrap items-center gap-3 rounded-lg bg-card/90 backdrop-blur border border-border px-3 py-1.5 text-[11px] font-mono shadow-lg tabular-nums">
            <span className="flex items-center gap-1.5 text-cyan-300">
              <Compass className="w-3.5 h-3.5" />
              {formatDMS(cursorCoords.lat, true)} &nbsp; {formatDMS(cursorCoords.lon, false)}
            </span>
            <span className="text-muted-foreground hidden sm:inline">
              ({cursorCoords.lon.toFixed(5)}, {cursorCoords.lat.toFixed(5)})
            </span>
            <span className="border-l border-border pl-3 text-sky-300">Z{zoomLevel}</span>
            <span className="border-l border-border pl-3 text-amber-300">
              ≈ 1 : {approxScale.toLocaleString()}
            </span>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
