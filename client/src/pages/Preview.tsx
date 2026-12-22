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
  AlertTriangle,
  Compass,
  Crosshair,
  Eye,
  Info,
  KeyRound,
  Layers,
  Loader2,
  LocateFixed,
  RefreshCw,
  SlidersHorizontal,
  SplitSquareHorizontal,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

type PreviewProtocol = "WMS" | "WMTS" | "XYZ" | "TMS";
type BaseMapKind = "esri-ocean" | "esri-dark" | "esri-imagery" | "osm" | "none";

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
  const { data: services, isLoading, isError, refetch } = trpc.services.list.useQuery();

  const initialSlug = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get("service") ?? "";
  }, []);

  const [selectedCode, setSelectedCode] = useState<string>(initialSlug);
  const [protocol, setProtocol] = useState<PreviewProtocol>("WMS");
  const [baseMap, setBaseMap] = useState<BaseMapKind>("esri-ocean");
  const [opacity, setOpacity] = useState(0.92);
  const [palette, setPalette] = useState<S52Palette>("day");
  const [safetyContour, setSafetyContour] = useState(10);
  const [showSoundings, setShowSoundings] = useState(true);
  const [showLabels, setShowLabels] = useState(true);
  const [showGrid, setShowGrid] = useState(false);
  const [legendOpen, setLegendOpen] = useState(false);
  const [showWfsOverlay, setShowWfsOverlay] = useState(false);
  const [wfsTruncatedInfo, setWfsTruncatedInfo] = useState<{
    returned: number;
    matched: number;
  } | null>(null);

  // Explicit API Key draft + applied state so typing never triggers per-keystroke tile reloads
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [appliedApiKey, setAppliedApiKey] = useState("");

  // Mobile collapsible sidebar
  const [controlsOpen, setControlsOpen] = useState(false);

  // Split-Screen Swipe Comparison state
  const [swipeEnabled, setSwipeEnabled] = useState(false);
  const [swipePos, setSwipePos] = useState(50);
  const swipePosRef = useRef(50);
  const [rightPalette, setRightPalette] = useState<S52Palette>("night");
  const draggingSwipeRef = useRef(false);
  const canvasWrapRef = useRef<HTMLDivElement>(null);

  // Live coordinate & scale HUD (throttled via requestAnimationFrame)
  const [cursorCoords, setCursorCoords] = useState<{ lat: number; lon: number }>({
    lat: 31.18,
    lon: 121.95,
  });
  const [zoomLevel, setZoomLevel] = useState(10);

  // WMS GetFeatureInfo Inspector (with AbortController & request sequence guard)
  const [pickingInfo, setPickingInfo] = useState(false);
  const [featureInfo, setFeatureInfo] = useState<FeatureInfoResponse | null>(null);
  const clickAbortRef = useRef<AbortController | null>(null);
  const clickSeqRef = useRef(0);

  // Leaflet refs
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const baseLayerRef = useRef<L.Layer | null>(null);
  const primaryLayerRef = useRef<L.TileLayer | null>(null);
  const rightLayerRef = useRef<L.TileLayer | null>(null);
  const wfsLayerRef = useRef<L.GeoJSON | null>(null);
  const clickMarkerRef = useRef<L.CircleMarker | null>(null);
  const opacityRef = useRef(opacity);
  opacityRef.current = opacity;

  const runningServices = useMemo(
    () => (services ?? []).filter(s => s.status === "running"),
    [services]
  );

  const activeService = useMemo(() => {
    if (!runningServices.length) return null;
    return runningServices.find(s => s.serviceCode === selectedCode) ?? runningServices[0];
  }, [runningServices, selectedCode]);

  const protocolAvailability = useMemo<Record<PreviewProtocol, boolean>>(() => {
    if (!activeService) {
      return { WMS: false, WMTS: false, XYZ: false, TMS: false };
    }
    return {
      WMS: activeService.enableWms,
      WMTS: activeService.enableWmts,
      XYZ: activeService.enableXyz,
      TMS: activeService.enableTms,
    };
  }, [activeService]);

  // Sync defaults & reset API key when switching active service
  useEffect(() => {
    if (!activeService) {
      setFeatureInfo(null);
      setWfsTruncatedInfo(null);
      return;
    }
    if (selectedCode !== activeService.serviceCode) {
      setSelectedCode(activeService.serviceCode);
    }
    setPalette(activeService.s52Palette);
    setSafetyContour(activeService.safetyContour);
    setShowSoundings(activeService.showSoundings);
    setShowLabels(activeService.showLabels);
    setRightPalette(activeService.s52Palette === "night" ? "day" : "night");
    setBaseMap(prev => {
      if ((activeService.s52Palette === "dusk" || activeService.s52Palette === "night") && prev === "esri-ocean") {
        return "esri-dark";
      }
      if (activeService.s52Palette === "day" && prev === "esri-dark") {
        return "esri-ocean";
      }
      return prev;
    });
    setApiKeyDraft("");
    setAppliedApiKey("");
    setFeatureInfo(null);
    setWfsTruncatedInfo(null);

    // Ensure selected protocol is enabled on the new service
    const enabledMap: Record<PreviewProtocol, boolean> = {
      WMS: activeService.enableWms,
      WMTS: activeService.enableWmts,
      XYZ: activeService.enableXyz,
      TMS: activeService.enableTms,
    };
    if (!enabledMap[protocol]) {
      const firstEnabled = (["WMS", "WMTS", "XYZ", "TMS"] as PreviewProtocol[]).find(
        p => enabledMap[p]
      );
      if (firstEnabled) setProtocol(firstEnabled);
    }
    if (!activeService.enableWfs && showWfsOverlay) {
      setShowWfsOverlay(false);
    }
  }, [activeService?.id]);

  // Initialize Leaflet Map once with rAF-throttled mousemove HUD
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

    let rafId = 0;
    let pendingLatLng: { lat: number; lon: number } | null = null;
    map.on("mousemove", e => {
      pendingLatLng = { lat: e.latlng.lat, lon: e.latlng.lng };
      if (!rafId) {
        rafId = window.requestAnimationFrame(() => {
          rafId = 0;
          if (pendingLatLng) setCursorCoords(pendingLatLng);
        });
      }
    });
    map.on("zoomend", () => {
      setZoomLevel(map.getZoom());
    });

    mapRef.current = map;
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      clickAbortRef.current?.abort();
      map.remove();
      mapRef.current = null;
    };
  }, []);

  const flyToServiceBounds = useCallback(() => {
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
  }, [activeService?.dataset]);

  useEffect(() => {
    flyToServiceBounds();
  }, [activeService?.id, flyToServiceBounds]);

  // Manage Base Map Layer
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (baseLayerRef.current) {
      map.removeLayer(baseLayerRef.current);
      baseLayerRef.current = null;
    }
    if (baseMap === "esri-ocean") {
      const oceanBase = L.tileLayer(
        "https://server.arcgisonline.com/ArcGIS/rest/services/Ocean/World_Ocean_Base/MapServer/tile/{z}/{y}/{x}",
        {
          attribution: "Tiles &copy; Esri &mdash; GEBCO, NOAA, Garmin, NGS",
          maxZoom: 19,
          maxNativeZoom: 13,
          zIndex: 1,
        }
      );
      const oceanRef = L.tileLayer(
        "https://server.arcgisonline.com/ArcGIS/rest/services/Ocean/World_Ocean_Reference/MapServer/tile/{z}/{y}/{x}",
        {
          maxZoom: 19,
          maxNativeZoom: 13,
          zIndex: 2,
        }
      );
      baseLayerRef.current = L.layerGroup([oceanBase, oceanRef]).addTo(map);
    } else if (baseMap === "esri-dark") {
      const darkBase = L.tileLayer(
        "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}",
        {
          attribution: "Tiles &copy; Esri &mdash; Esri, HERE, Garmin, OpenStreetMap",
          maxZoom: 19,
          maxNativeZoom: 16,
          zIndex: 1,
        }
      );
      const darkRef = L.tileLayer(
        "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}",
        {
          maxZoom: 19,
          maxNativeZoom: 16,
          zIndex: 2,
        }
      );
      baseLayerRef.current = L.layerGroup([darkBase, darkRef]).addTo(map);
    } else if (baseMap === "esri-imagery") {
      const imagery = L.tileLayer(
        "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
        {
          attribution: "Tiles &copy; Esri &mdash; Maxar, Earthstar Geographics",
          maxZoom: 19,
          zIndex: 1,
        }
      ).addTo(map);
      baseLayerRef.current = imagery;
    } else if (baseMap === "osm") {
      const osm = L.tileLayer(
        "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
        {
          attribution: "&copy; OpenStreetMap contributors",
          maxZoom: 19,
          zIndex: 1,
        }
      ).addTo(map);
      baseLayerRef.current = osm;
    }
  }, [baseMap]);

  const handlePaletteSelect = (next: S52Palette) => {
    setPalette(next);
    if ((next === "dusk" || next === "night") && baseMap === "esri-ocean") {
      setBaseMap("esri-dark");
    } else if (next === "day" && baseMap === "esri-dark") {
      setBaseMap("esri-ocean");
    }
  };

  const createChartLayer = (
    svcCode: string,
    proto: PreviewProtocol,
    pal: S52Palette,
    sc: number,
    soundings: boolean,
    labels: boolean,
    grid: boolean,
    op: number,
    zIndex: number,
    apiKey: string
  ): L.TileLayer => {
    const trimmedKey = apiKey.trim();
    const keyAmp = trimmedKey ? `&api_key=${encodeURIComponent(trimmedKey)}` : "";
    const querySuffix = `?style=${pal}&safety_contour=${sc}&soundings=${soundings ? "1" : "0"}&labels=${labels ? "1" : "0"}&grid=${grid ? "1" : "0"}${keyAmp}`;
    if (proto === "WMS") {
      return L.tileLayer.wms(`/api/gis/wms/${svcCode}`, {
        layers: svcCode,
        styles: pal,
        format: "image/png",
        transparent: true,
        version: "1.3.0",
        opacity: op,
        zIndex,
        ...({
          safety_contour: String(sc),
          soundings: soundings ? "1" : "0",
          labels: labels ? "1" : "0",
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

  // Mount / update Primary Nautical Chart Layer (opacity changes handled separately without reload!)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (primaryLayerRef.current) {
      map.removeLayer(primaryLayerRef.current);
      primaryLayerRef.current = null;
    }
    if (!activeService || !protocolAvailability[protocol]) return;

    const layer = createChartLayer(
      activeService.serviceCode,
      protocol,
      palette,
      safetyContour,
      showSoundings,
      showLabels,
      showGrid,
      opacityRef.current,
      10,
      appliedApiKey
    );
    layer.addTo(map);
    primaryLayerRef.current = layer;
  }, [
    activeService?.serviceCode,
    protocol,
    protocolAvailability,
    palette,
    safetyContour,
    showSoundings,
    showLabels,
    showGrid,
    appliedApiKey,
  ]);

  const applySwipeClip = useCallback(() => {
    const map = mapRef.current;
    const rightLayer = rightLayerRef.current;
    if (!map || !rightLayer) return;
    const container = rightLayer.getContainer();
    if (!container) return;
    const size = map.getSize();
    const nw = map.containerPointToLayerPoint([0, 0]);
    const se = map.containerPointToLayerPoint(size);
    const clipX = nw.x + (size.x * swipePosRef.current) / 100;
    container.style.clip = `rect(${nw.y}px, ${se.x}px, ${se.y}px, ${clipX}px)`;
  }, []);

  // Mount / update Right-Side Swipe Comparison Layer
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (rightLayerRef.current) {
      map.removeLayer(rightLayerRef.current);
      rightLayerRef.current = null;
    }
    if (!activeService || !swipeEnabled) return;

    const rightProto: PreviewProtocol = activeService.enableXyz
      ? "XYZ"
      : activeService.enableWmts
        ? "WMTS"
        : "WMS";
    const rightLayer = createChartLayer(
      activeService.serviceCode,
      rightProto,
      rightPalette,
      safetyContour,
      showSoundings,
      showLabels,
      showGrid,
      opacityRef.current,
      20,
      appliedApiKey
    );
    rightLayer.addTo(map);
    rightLayerRef.current = rightLayer;

    applySwipeClip();
    map.on("move zoom resize", applySwipeClip);
    return () => {
      map.off("move zoom resize", applySwipeClip);
    };
  }, [
    swipeEnabled,
    rightPalette,
    activeService?.serviceCode,
    activeService?.enableXyz,
    activeService?.enableWmts,
    safetyContour,
    showSoundings,
    showLabels,
    showGrid,
    appliedApiKey,
    applySwipeClip,
  ]);

  // Apply opacity in-place without recreating or re-fetching any tiles
  useEffect(() => {
    primaryLayerRef.current?.setOpacity(opacity);
    rightLayerRef.current?.setOpacity(opacity);
  }, [opacity]);

  useEffect(() => {
    swipePosRef.current = swipePos;
    if (swipeEnabled) applySwipeClip();
  }, [swipePos, swipeEnabled, applySwipeClip]);

  // Mount / update WFS GeoJSON Vector Overlay (uses X-API-Key header & XSS-safe DOM tooltips)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (wfsLayerRef.current) {
      map.removeLayer(wfsLayerRef.current);
      wfsLayerRef.current = null;
    }
    setWfsTruncatedInfo(null);
    if (!activeService || !showWfsOverlay || !activeService.enableWfs) return;

    const controller = new AbortController();
    const headers: Record<string, string> = {};
    if (appliedApiKey.trim()) {
      headers["X-API-Key"] = appliedApiKey.trim();
    }

    void fetch(`/api/gis/geojson/${activeService.serviceCode}`, {
      headers,
      signal: controller.signal,
    })
      .then(async r => {
        if (!r.ok) {
          const body = await r.json().catch(() => ({}));
          throw new Error(body.error || `HTTP ${r.status}`);
        }
        return r.json();
      })
      .then(geojson => {
        if (controller.signal.aborted || !mapRef.current) return;
        if (
          typeof geojson.numberMatched === "number" &&
          typeof geojson.numberReturned === "number" &&
          geojson.numberMatched > geojson.numberReturned
        ) {
          setWfsTruncatedInfo({
            returned: geojson.numberReturned,
            matched: geojson.numberMatched,
          });
        }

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
            const p = (feature?.properties || {}) as Record<string, unknown>;
            const code = p.layerCode;
            const colToken = String(p.COLOUR ?? "").split(",")[0]?.trim().toLowerCase();
            const aidColor =
              colToken === "3" || colToken === "red"
                ? "#ef4444"
                : colToken === "4" || colToken === "green"
                  ? "#22c55e"
                  : code === "BCNLAT"
                    ? "#f97316"
                    : "#22c55e";
            const color =
              code === "LIGHTS"
                ? colToken === "3" || colToken === "red"
                  ? "#ef4444"
                  : colToken === "4" || colToken === "green"
                    ? "#22c55e"
                    : "#fbbf24"
                : code === "WRECKS"
                  ? "#ef4444"
                  : code === "NAVWNG"
                    ? "#f59e0b"
                    : code === "CURRNT"
                      ? "#22d3ee"
                      : code === "BOYLAT" || code === "BCNLAT"
                        ? aidColor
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
            // Safe DOM construction using textContent — eliminates stored XSS via feature properties
            const p = (feature.properties || {}) as Record<string, unknown>;
            const tooltipEl = document.createElement("div");
            tooltipEl.style.fontSize = "11px";
            const codeTag = document.createElement("b");
            codeTag.textContent = `[${String(p.layerCode || "OBJ")}] `;
            const nameSpan = document.createElement("span");
            nameSpan.textContent = String(p.name || p.OBJNAM || "");
            tooltipEl.appendChild(codeTag);
            tooltipEl.appendChild(nameSpan);
            lyr.bindTooltip(tooltipEl, { sticky: true });
          },
        }).addTo(mapRef.current);
        layer.setZIndex?.(30);
        wfsLayerRef.current = layer;
      })
      .catch(err => {
        if (controller.signal.aborted) return;
        toast.error(`加载 WFS GeoJSON 矢量叠加层失败：${err instanceof Error ? err.message : ""}`);
      });

    return () => {
      controller.abort();
    };
  }, [showWfsOverlay, activeService?.serviceCode, activeService?.enableWfs, appliedApiKey]);

  // Handle Map Click -> Real WMS GetFeatureInfo Query (AbortController + header auth + sequence guard)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !activeService) return;

    const handleClick = async (e: L.LeafletMouseEvent) => {
      if (!activeService.enableWms) {
        toast.info("当前服务未开启 WMS 协议，无法执行 GetFeatureInfo 点选拾取");
        return;
      }

      const size = map.getSize();
      const bounds = map.getBounds();
      const point = map.latLngToContainerPoint(e.latlng);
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

      clickAbortRef.current?.abort();
      const controller = new AbortController();
      clickAbortRef.current = controller;
      const seq = ++clickSeqRef.current;

      setPickingInfo(true);
      try {
        const headers: Record<string, string> = {};
        if (appliedApiKey.trim()) {
          headers["X-API-Key"] = appliedApiKey.trim();
        }
        const url = `/api/gis/wms/${activeService.serviceCode}?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetFeatureInfo&SRS=EPSG:3857&BBOX=${bbox}&WIDTH=${size.x}&HEIGHT=${size.y}&X=${Math.round(point.x)}&Y=${Math.round(point.y)}&QUERY_LAYERS=${activeService.serviceCode}&INFO_FORMAT=application/json`;
        const resp = await fetch(url, { headers, signal: controller.signal });
        if (!resp.ok) {
          const errJson = await resp.json().catch(() => ({}));
          throw new Error(errJson.error || `HTTP ${resp.status}`);
        }
        const json = (await resp.json()) as FeatureInfoResponse;
        if (seq === clickSeqRef.current) {
          setFeatureInfo(json);
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        toast.error(`GetFeatureInfo 拾取失败: ${err instanceof Error ? err.message : ""}`);
      } finally {
        if (seq === clickSeqRef.current) {
          setPickingInfo(false);
        }
      }
    };

    map.on("click", handleClick);
    return () => {
      map.off("click", handleClick);
    };
  }, [activeService?.serviceCode, activeService?.enableWms, appliedApiKey]);

  const approxScale = Math.round(
    (591657550.5 * Math.cos((cursorCoords.lat * Math.PI) / 180)) / Math.pow(2, zoomLevel)
  );

  // Pointer Events swipe handler (works seamlessly on mouse, trackpad, and touch screens)
  const updateSwipeFromClientX = (clientX: number) => {
    const el = canvasWrapRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setSwipePos(Math.max(8, Math.min(92, pct)));
  };

  const handleSwipePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    draggingSwipeRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    updateSwipeFromClientX(e.clientX);
  };

  const handleSwipePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingSwipeRef.current) return;
    updateSwipeFromClientX(e.clientX);
  };

  const handleSwipePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    draggingSwipeRef.current = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore if not captured
    }
  };

  const handleSwipeKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      setSwipePos(p => Math.max(8, p - 2));
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      setSwipePos(p => Math.min(92, p + 2));
    }
  };

  const controlsPanel = (
    <div className="flex flex-col h-full overflow-y-auto">
      <div className="p-4 border-b border-border space-y-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold flex items-center gap-1.5">
            <Layers className="w-4 h-4 text-sky-400" />
            海图服务与协议切换
          </span>
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              variant="ghost"
              disabled={!activeService}
              onClick={flyToServiceBounds}
              className="h-6 px-2 text-[11px] text-cyan-300"
            >
              <LocateFixed className="w-3 h-3 mr-1" /> 定位图幅
            </Button>
            <button
              type="button"
              aria-label="收起控制面板"
              onClick={() => setControlsOpen(false)}
              className="lg:hidden p-1 rounded hover:bg-secondary text-muted-foreground"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {isLoading ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground py-2">
            <Loader2 className="w-4 h-4 animate-spin" /> 加载服务中...
          </div>
        ) : isError ? (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-2.5 text-xs space-y-2">
            <div className="text-rose-300 flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5" /> 加载服务列表失败
            </div>
            <Button size="sm" variant="outline" className="h-7 text-xs w-full" onClick={() => void refetch()}>
              <RefreshCw className="w-3 h-3 mr-1" /> 重试
            </Button>
          </div>
        ) : runningServices.length === 0 ? (
          <div className="rounded-lg border border-border bg-secondary/40 p-2.5 text-xs text-muted-foreground">
            暂无运行中的海图服务，请先在「服务发布与样式」页面启用服务。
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
            {(["WMS", "WMTS", "XYZ", "TMS"] as PreviewProtocol[]).map(p => {
              const enabled = protocolAvailability[p];
              return (
                <button
                  key={p}
                  type="button"
                  disabled={!enabled}
                  onClick={() => setProtocol(p)}
                  title={enabled ? `切换到 ${p}` : `当前服务未开启 ${p}`}
                  className={`py-1.5 rounded-md font-mono text-xs font-semibold border transition-all ${
                    !enabled
                      ? "bg-secondary/20 border-border/50 text-muted-foreground/40 cursor-not-allowed"
                      : protocol === p
                        ? "bg-sky-500/20 border-sky-400 text-sky-200"
                        : "bg-secondary/40 border-border text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {p}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center justify-between text-xs pt-1">
          <span className="text-muted-foreground">叠加 WFS GeoJSON 矢量层</span>
          <Switch
            checked={showWfsOverlay}
            disabled={!activeService?.enableWfs}
            onCheckedChange={setShowWfsOverlay}
          />
        </div>

        {activeService?.accessMode === "private" && (
          <div className="space-y-1.5 pt-1">
            <Label className="text-[11px] text-amber-300 flex items-center gap-1">
              <KeyRound className="w-3 h-3" /> 私有服务预览密钥 (API Key)
            </Label>
            <div className="flex gap-1.5">
              <input
                type="password"
                value={apiKeyDraft}
                onChange={e => setApiKeyDraft(e.target.value)}
                onKeyDown={e => {
                  if (e.key === "Enter") setAppliedApiKey(apiKeyDraft.trim());
                }}
                placeholder="输入 cp_live_... 密钥"
                className="flex-1 min-w-0 h-8 px-2.5 rounded-md bg-background border border-amber-500/40 text-xs font-mono text-foreground focus:outline-none focus:ring-1 focus:ring-amber-400"
              />
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="h-8 px-2.5 text-xs shrink-0"
                onClick={() => setAppliedApiKey(apiKeyDraft.trim())}
              >
                应用
              </Button>
            </div>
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
                onClick={() => handlePaletteSelect(val)}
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
              <SelectItem value="esri-ocean">ESRI 全球海洋水深底图（免 Key）</SelectItem>
              <SelectItem value="esri-dark">ESRI 暗灰海图底图（免 Key）</SelectItem>
              <SelectItem value="esri-imagery">ESRI 卫星海图影像（免 Key）</SelectItem>
              <SelectItem value="osm">OpenStreetMap 标准底图</SelectItem>
              <SelectItem value="none">纯海图视图（无底图）</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="flex items-center justify-between text-xs">
          <span className="text-muted-foreground">显示水深注记点 (SOUNDG)</span>
          <Switch checked={showSoundings} onCheckedChange={setShowSoundings} />
        </div>

        <div className="flex items-center justify-between text-xs">
          <span className="text-muted-foreground">显示灯质与航标标注</span>
          <Switch checked={showLabels} onCheckedChange={setShowLabels} />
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
          <Switch
            checked={swipeEnabled}
            disabled={!activeService}
            onCheckedChange={setSwipeEnabled}
          />
        </div>
        {swipeEnabled && (
          <div className="space-y-2.5 rounded-lg bg-secondary/40 border border-border p-3">
            <p className="text-[11px] text-muted-foreground">
              拖动或使用方向键移动地图中央滑块，对比左侧 <strong className="text-sky-300">{protocol} ({palette})</strong> 与右侧 <strong className="text-amber-300">{rightPalette}</strong> 渲染效果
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
          点击海图任意水深区域、灯塔、浮标、航道或 S-100 格网要素，系统将调用标准 OGC WMS GetFeatureInfo 返回物标属性。
        </p>
      </div>
    </div>
  );

  return (
    <AppShell fullBleed>
      <div className="flex-1 flex min-h-0 relative overflow-hidden">
        {/* Desktop Workbench Control Sidebar */}
        <aside className="hidden lg:flex w-80 shrink-0 border-r border-border bg-card/95 backdrop-blur flex-col z-20">
          {controlsPanel}
        </aside>

        {/* Mobile Collapsible Control Drawer */}
        {controlsOpen && (
          <div className="fixed inset-0 z-40 lg:hidden flex">
            <div
              className="fixed inset-0 bg-black/60 backdrop-blur-xs"
              onClick={() => setControlsOpen(false)}
            />
            <aside className="relative z-10 w-80 max-w-[85vw] bg-card border-r border-border flex flex-col">
              {controlsPanel}
            </aside>
          </div>
        )}

        {/* Main Map Canvas (isolated stacking context so Leaflet z-index stays contained) */}
        <div ref={canvasWrapRef} className="flex-1 relative min-h-[540px] isolate">
          <div
            ref={mapContainerRef}
            className="w-full h-full transition-colors duration-200"
            style={{
              backgroundColor:
                baseMap === "none"
                  ? palette === "day"
                    ? "#f5fbff"
                    : palette === "dusk"
                      ? "#0b1e2e"
                      : "#040b14"
                  : undefined,
            }}
          />

          {/* Split-Screen Draggable Divider Overlay (Pointer Events + Keyboard Slider) */}
          {swipeEnabled && (
            <div
              className="absolute top-0 bottom-0 z-[500] pointer-events-none"
              style={{ left: `${swipePos}%` }}
            >
              <div className="w-0.5 h-full bg-cyan-400 shadow-[0_0_12px_#22d3ee]" />
              <div
                role="slider"
                tabIndex={0}
                aria-label="双图卷帘对比滑块"
                aria-valuemin={8}
                aria-valuemax={92}
                aria-valuenow={Math.round(swipePos)}
                onPointerDown={handleSwipePointerDown}
                onPointerMove={handleSwipePointerMove}
                onPointerUp={handleSwipePointerUp}
                onPointerCancel={handleSwipePointerUp}
                onKeyDown={handleSwipeKeyDown}
                className="pointer-events-auto touch-none cursor-ew-resize absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-10 h-10 rounded-full bg-card border-2 border-cyan-400 flex items-center justify-center shadow-lg focus:outline-none focus:ring-2 focus:ring-cyan-300"
                title="左右拖动或按方向键调节卷帘"
              >
                <SplitSquareHorizontal className="w-4 h-4 text-cyan-300" />
              </div>
              <div className="absolute top-3 right-3 px-2 py-0.5 rounded bg-card/90 border border-border text-[10px] font-mono whitespace-nowrap text-sky-300">
                左：{protocol} · {palette.toUpperCase()}
              </div>
              <div className="absolute top-3 left-3 px-2 py-0.5 rounded bg-card/90 border border-border text-[10px] font-mono whitespace-nowrap text-amber-300">
                右：{rightPalette.toUpperCase()}
              </div>
            </div>
          )}

          {/* Top Floating Active Service HUD Pill + Mobile Controls Toggle */}
          <div className="absolute top-3 left-3 z-[450] flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setControlsOpen(true)}
              className="lg:hidden inline-flex items-center gap-1.5 rounded-lg bg-card/95 backdrop-blur border border-border px-2.5 py-1.5 text-xs font-medium shadow-lg"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-cyan-400" />
              控制面板
            </button>
            {activeService && (
              <div className="flex flex-wrap items-center gap-2 rounded-lg bg-card/90 backdrop-blur border border-border px-3 py-1.5 text-xs shadow-lg">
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
            {wfsTruncatedInfo && (
              <div className="rounded-lg bg-amber-500/15 backdrop-blur border border-amber-500/40 px-2.5 py-1.5 text-[11px] text-amber-200 shadow-lg">
                WFS 矢量层已截断显示前 {wfsTruncatedInfo.returned} / {wfsTruncatedInfo.matched} 个要素
              </div>
            )}
          </div>

          {/* WMS GetFeatureInfo Result Drawer */}
          {(pickingInfo || featureInfo) && (
            <div className="absolute top-14 right-3 z-[550] w-80 max-w-[90vw] max-h-[68vh] rounded-xl bg-card/95 backdrop-blur border border-sky-500/45 shadow-2xl flex flex-col overflow-hidden">
              <div className="px-3.5 py-2.5 bg-secondary/80 border-b border-border flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-semibold">
                  <Info className="w-3.5 h-3.5 text-cyan-400" />
                  WMS GetFeatureInfo 属性拾取
                </div>
                <button
                  type="button"
                  aria-label="关闭属性拾取窗口"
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
                    正在空间检索海图物标...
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

          {/* Collapsible S-52 Dynamic Legend */}
          <div className="absolute bottom-10 right-3 z-[450] flex flex-col items-end gap-1.5">
            {legendOpen && (
              <div className="w-56 rounded-xl bg-card/92 backdrop-blur border border-border shadow-xl p-3 text-[11px] space-y-2.5">
                <div className="flex items-center justify-between border-b border-border/70 pb-1.5">
                  <span className="font-semibold text-foreground">
                    S-52 图例 ({palette.toUpperCase()})
                  </span>
                  <button
                    type="button"
                    aria-label="收起图例"
                    onClick={() => setLegendOpen(false)}
                    className="p-0.5 rounded hover:bg-secondary text-muted-foreground"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
                <div className="space-y-1">
                  {[
                    {
                      label: "陆地 (LNDARE)",
                      color: palette === "day" ? "#e3d49e" : palette === "dusk" ? "#544a35" : "#242016",
                    },
                    {
                      label: "干出滩 (DEPIT <0m)",
                      color: palette === "day" ? "#a3cfa0" : palette === "dusk" ? "#35533e" : "#1b3022",
                    },
                    {
                      label: "极浅水 (Very Shallow)",
                      color: palette === "day" ? "#6ab6e6" : palette === "dusk" ? "#215880" : "#123452",
                    },
                    {
                      label: `浅水 (<${safetyContour}m)`,
                      color: palette === "day" ? "#9cd0f0" : palette === "dusk" ? "#184161" : "#0c2338",
                    },
                    {
                      label: "深水 (Deep Water)",
                      color: palette === "day" ? "#f5fbff" : palette === "dusk" ? "#0b1e2e" : "#040b14",
                    },
                  ].map(item => (
                    <div key={item.label} className="flex items-center gap-2">
                      <span
                        className="w-4 h-2.5 rounded-[2px] border border-slate-500/40 shrink-0"
                        style={{ backgroundColor: item.color }}
                      />
                      <span className="text-muted-foreground truncate">{item.label}</span>
                    </div>
                  ))}
                  <div className="flex items-center gap-2 pt-0.5">
                    <span
                      className="w-4 h-0.5 shrink-0"
                      style={{
                        backgroundColor:
                          palette === "day" ? "#092c4d" : palette === "dusk" ? "#38bdf8" : "#0ea5e9",
                      }}
                    />
                    <span className="text-muted-foreground">安全等深线 ({safetyContour}m)</span>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-1.5 pt-1.5 border-t border-border/70 text-[10px] text-muted-foreground">
                  <div className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-red-500 shrink-0" />
                    <span>左舷标 / 红灯</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0" />
                    <span>右舷标 / 绿灯</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full bg-amber-500 shrink-0" />
                    <span>S-124 警告</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-full border border-emerald-400 bg-emerald-500/20 shrink-0" />
                    <span>S-122 MPA</span>
                  </div>
                  <div className="flex items-center gap-1.5 col-span-2">
                    <span className="w-2.5 h-0.5 bg-sky-400 shrink-0" />
                    <span>S-111 表层海流（蓝&lt;1.5 / 黄1.5+ / 红2.5+ kn）</span>
                  </div>
                </div>
              </div>
            )}
            <button
              type="button"
              onClick={() => setLegendOpen(v => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-card/90 backdrop-blur border border-border px-2.5 py-1 text-[11px] font-medium shadow-lg hover:border-cyan-400/60 transition-colors"
            >
              <Layers className="w-3.5 h-3.5 text-cyan-400" />
              S-52 图例
            </button>
          </div>

          {/* Bottom Maritime Telemetry Status Bar */}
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
