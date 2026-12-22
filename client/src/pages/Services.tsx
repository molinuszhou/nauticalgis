import { useAuth } from "@/_core/hooks/useAuth";
import { startLogin } from "@/const";
import { AppShell } from "@/components/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { trpc } from "@/lib/trpc";
import {
  formatBytes,
  S52_PALETTE_LABELS,
  S57_LAYERS,
  type S52Palette,
} from "@shared/nautical";
import {
  AlertTriangle,
  Check,
  Code2,
  Eye,
  Globe,
  Layers,
  Loader2,
  Lock,
  Palette,
  Power,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Link } from "wouter";

export default function Services() {
  const utils = trpc.useUtils();
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const { data: services, isLoading, isError, error, refetch } = trpc.services.list.useQuery();
  const [selectedId, setSelectedId] = useState<number | null>(null);

  // Local editable S-52 style state
  const [palette, setPalette] = useState<S52Palette>("day");
  const [safetyContour, setSafetyContour] = useState(10);
  const [shallowContour, setShallowContour] = useState(5);
  const [deepContour, setDeepContour] = useState(20);
  const [showSoundings, setShowSoundings] = useState(true);
  const [showLabels, setShowLabels] = useState(true);
  const [showGrid, setShowGrid] = useState(false);
  const [enabledLayers, setEnabledLayers] = useState<string[]>([]);
  const [previewTick, setPreviewTick] = useState(0);
  const [previewApiKeyDraft, setPreviewApiKeyDraft] = useState("");
  const [previewApiKey, setPreviewApiKey] = useState("");
  const [imgStatus, setImgStatus] = useState<"loading" | "loaded" | "error">("loading");

  const selected = useMemo(() => {
    if (!services || services.length === 0) return null;
    return services.find(s => s.id === selectedId) ?? services[0];
  }, [services, selectedId]);

  useEffect(() => {
    if (!selected) return;
    setSelectedId(selected.id);
    setPalette(selected.s52Palette);
    setSafetyContour(selected.safetyContour);
    setShallowContour(selected.shallowContour);
    setDeepContour(selected.deepContour);
    setShowSoundings(selected.showSoundings);
    setShowLabels(selected.showLabels);
    setShowGrid(selected.showGrid);
    setEnabledLayers(selected.enabledLayers);
    setPreviewApiKeyDraft("");
    setPreviewApiKey("");
  }, [selected?.id]);

  const updateConfigMut = trpc.services.updateConfig.useMutation({
    onSuccess: () => {
      toast.success("服务运行配置已生效");
      void utils.services.list.invalidate();
      void utils.dashboard.overview.invalidate();
    },
    onError: e => toast.error(e.message),
  });

  const updateStyleMut = trpc.services.updateStyle.useMutation({
    onSuccess: () => {
      toast.success("S-52 航海配色与图层编排已保存，服务端瓦片缓存已自动刷新");
      setPreviewTick(t => t + 1);
      void utils.services.list.invalidate();
    },
    onError: e => toast.error(e.message),
  });

  const deleteMut = trpc.services.delete.useMutation({
    onSuccess: () => {
      toast.success("海图服务已下线移除");
      setSelectedId(null);
      void utils.services.list.invalidate();
    },
    onError: e => toast.error(e.message),
  });

  // Live preview URL directly calling our real OGC WMS GetMap server with current unsaved style sliders!
  const liveWmsPreviewUrl = useMemo(() => {
    if (!selected || !selected.dataset || selected.status !== "running") return "";
    const ds = selected.dataset;
    const bbox = `${ds.bboxMinLon},${ds.bboxMinLat},${ds.bboxMaxLon},${ds.bboxMaxLat}`;
    const layers = enabledLayers.length > 0 ? enabledLayers.join(",") : selected.serviceCode;
    const keyParam = previewApiKey.trim()
      ? `&api_key=${encodeURIComponent(previewApiKey.trim())}`
      : "";
    return `/api/gis/wms/${selected.serviceCode}?SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&SRS=EPSG:4326&BBOX=${bbox}&WIDTH=680&HEIGHT=380&FORMAT=image/png&TRANSPARENT=false&STYLES=${palette}&SAFETY_CONTOUR=${safetyContour}&SHALLOW_CONTOUR=${shallowContour}&DEEP_CONTOUR=${deepContour}&SOUNDINGS=${showSoundings ? "1" : "0"}&LABELS=${showLabels ? "1" : "0"}&GRID=${showGrid ? "1" : "0"}&LAYERS=${encodeURIComponent(layers)}${keyParam}&_t=${previewTick}`;
  }, [
    selected,
    palette,
    safetyContour,
    shallowContour,
    deepContour,
    showSoundings,
    showLabels,
    showGrid,
    enabledLayers,
    previewApiKey,
    previewTick,
  ]);

  useEffect(() => {
    if (liveWmsPreviewUrl) setImgStatus("loading");
  }, [liveWmsPreviewUrl]);

  const toggleLayer = (code: string) => {
    setEnabledLayers(prev => {
      if (prev.includes(code)) {
        if (prev.length <= 1) {
          toast.warning("至少保留一个启用图层");
          return prev;
        }
        return prev.filter(c => c !== code);
      }
      return [...prev, code];
    });
  };

  if (isError) {
    return (
      <AppShell>
        <div className="h-[60vh] flex flex-col items-center justify-center gap-3 text-center">
          <AlertTriangle className="w-8 h-8 text-rose-400" />
          <p className="text-sm font-medium">服务列表加载失败</p>
          <p className="text-xs text-muted-foreground">{error?.message}</p>
          <Button size="sm" variant="outline" onClick={() => void refetch()}>
            <RefreshCw className="w-3.5 h-3.5 mr-1.5" /> 重新加载
          </Button>
        </div>
      </AppShell>
    );
  }

  if (isLoading) {
    return (
      <AppShell>
        <div className="h-[60vh] flex items-center justify-center">
          <Loader2 className="w-7 h-7 animate-spin text-sky-400" />
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell>
      {!isAdmin && (
        <div className="max-w-[1600px] mx-auto mb-4 rounded-lg border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-amber-200 flex items-center gap-2">
            <Lock className="w-3.5 h-3.5 shrink-0" />
            当前为只读模式。启停服务、修改协议开关、切换公开/私有策略与保存 S-52 样式需要管理员权限。
          </span>
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs border-amber-500/40 text-amber-200 hover:bg-amber-500/20"
            onClick={() => {
              try {
                startLogin();
              } catch (err) {
                toast.error(err instanceof Error ? err.message : "未配置登录入口");
              }
            }}
          >
            登录管理员账号
          </Button>
        </div>
      )}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 max-w-[1600px] mx-auto">
        {/* Left: Published Services List */}
        <div className="xl:col-span-4 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold">已发布 WebGIS 服务 ({services?.length ?? 0})</h2>
              <p className="text-xs text-muted-foreground">选择服务以编排 S-52 配色或启停协议</p>
            </div>
            <Button asChild size="sm" variant="outline" className="text-xs border-border">
              <Link href="/datasets">+ 从数据集发布</Link>
            </Button>
          </div>

          <div className="space-y-2.5">
            {services?.map(svc => {
              const active = selected?.id === svc.id;
              return (
                <div
                  key={svc.id}
                  onClick={() => setSelectedId(svc.id)}
                  className={`rounded-xl border p-4 transition-all cursor-pointer space-y-3 ${
                    active
                      ? "bg-sky-500/12 border-sky-500/50 shadow-[0_0_24px_rgba(14,165,233,0.12)]"
                      : "bg-card/85 border-border hover:border-sky-500/30"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-bold text-cyan-300">
                          {svc.serviceCode}
                        </span>
                        <Badge
                          className={
                            svc.status === "running"
                              ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35 text-[10px]"
                              : "bg-slate-500/20 text-slate-300 border-slate-500/35 text-[10px]"
                          }
                        >
                          {svc.status === "running" ? "运行中" : "已停用"}
                        </Badge>
                        {svc.accessMode === "private" ? (
                          <Badge className="bg-amber-500/15 text-amber-300 border-amber-500/35 text-[10px]">
                            <Lock className="w-2.5 h-2.5 mr-0.5" /> 私有
                          </Badge>
                        ) : (
                          <Badge variant="outline" className="text-[10px] border-border text-muted-foreground">
                            <Globe className="w-2.5 h-2.5 mr-0.5" /> 公开
                          </Badge>
                        )}
                      </div>
                      <h3 className="text-sm font-semibold mt-1 truncate">{svc.title}</h3>
                      <p className="text-[11px] text-muted-foreground font-mono mt-0.5">
                        源图幅：{svc.dataset?.code ?? "—"} · Z{svc.minZoom}–Z{svc.maxZoom} ·{" "}
                        {svc.s52Palette.toUpperCase()} ({svc.safetyContour}m)
                      </p>
                    </div>
                  </div>

                  {/* Protocol Badges */}
                  <div className="flex flex-wrap gap-1">
                    {svc.enableWms && <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300">WMS</span>}
                    {svc.enableWmts && <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300">WMTS</span>}
                    {svc.enableXyz && <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300">XYZ</span>}
                    {svc.enableTms && <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300">TMS</span>}
                    {svc.enableWfs && <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-purple-500/15 text-purple-300">WFS</span>}
                    {svc.enableTileJson && <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-300">TileJSON</span>}
                  </div>

                  <div className="flex items-center justify-between text-[11px] text-muted-foreground pt-2 border-t border-border/60 font-mono">
                    <span>请求 {Number(svc.totalRequests).toLocaleString()}</span>
                    <span>
                      缓存 {svc.cachedTileCount} 瓦片 ({formatBytes(Number(svc.cacheSizeBytes || 0))})
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Right: Active Service S-52 Styling & Protocol Orchestration */}
        {selected ? (
          <div className="xl:col-span-8 space-y-4">
            {/* Control Header */}
            <Card className="bg-card/90 border-border">
              <CardHeader className="pb-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <CardTitle className="text-base flex items-center gap-2">
                    <Layers className="w-4 h-4 text-sky-400" />
                    {selected.title}
                  </CardTitle>
                  <CardDescription className="text-xs font-mono mt-0.5">
                    Service Code: {selected.serviceCode} · Backing Chart: {selected.dataset?.code} ({selected.dataset?.format})
                  </CardDescription>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={updateConfigMut.isPending}
                    onClick={() =>
                      updateConfigMut.mutate({
                        id: selected.id,
                        status: selected.status === "running" ? "stopped" : "running",
                      })
                    }
                    className={
                      selected.status === "running"
                        ? "border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/15 text-xs"
                        : "border-amber-500/40 text-amber-300 hover:bg-amber-500/15 text-xs"
                    }
                  >
                    <Power className="w-3.5 h-3.5 mr-1.5" />
                    {selected.status === "running" ? "停用服务" : "启动服务"}
                  </Button>

                  <Button asChild size="sm" variant="outline" className="text-xs border-border">
                    <Link href={`/preview?service=${selected.serviceCode}`}>
                      <Eye className="w-3.5 h-3.5 mr-1.5 text-cyan-400" />
                      地图预览
                    </Link>
                  </Button>

                  <Button asChild size="sm" variant="outline" className="text-xs border-border">
                    <Link href={`/integrate?service=${selected.serviceCode}`}>
                      <Code2 className="w-3.5 h-3.5 mr-1.5 text-amber-400" />
                      接入代码
                    </Link>
                  </Button>

                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      if (window.confirm(`确定删除服务 "${selected.serviceCode}"？`)) {
                        deleteMut.mutate({ id: selected.id });
                      }
                    }}
                    className="text-xs text-destructive hover:bg-destructive/10 px-2"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </CardHeader>

              {/* Protocol & Access Mode Toggles */}
              <CardContent className="pt-0 space-y-4">
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
                  {[
                    { key: "enableWms", label: "OGC WMS", val: selected.enableWms },
                    { key: "enableWmts", label: "OGC WMTS", val: selected.enableWmts },
                    { key: "enableXyz", label: "XYZ 金字塔", val: selected.enableXyz },
                    { key: "enableTms", label: "OSGeo TMS", val: selected.enableTms },
                    { key: "enableWfs", label: "WFS / GeoJSON", val: selected.enableWfs },
                    { key: "enableTileJson", label: "TileJSON 3.0", val: selected.enableTileJson },
                  ].map(item => (
                    <div
                      key={item.key}
                      className="flex items-center justify-between rounded-lg border border-border/80 bg-secondary/40 px-3 py-2"
                    >
                      <span className="text-xs font-mono">{item.label}</span>
                      <Switch
                        checked={item.val}
                        disabled={updateConfigMut.isPending}
                        onCheckedChange={checked =>
                          updateConfigMut.mutate({ id: selected.id, [item.key]: checked })
                        }
                      />
                    </div>
                  ))}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 bg-secondary/30 px-4 py-2.5 text-xs">
                  <div className="flex items-center gap-2">
                    {selected.accessMode === "private" ? (
                      <Lock className="w-4 h-4 text-amber-400" />
                    ) : (
                      <Globe className="w-4 h-4 text-emerald-400" />
                    )}
                    <span>
                      当前访问安全策略：
                      <strong className="ml-1">
                        {selected.accessMode === "private"
                          ? "私有服务（强制校验 API Key / 白名单 / 限流）"
                          : "公开服务（任意 WebGIS 客户端可直接挂载）"}
                      </strong>
                    </span>
                  </div>
                  <Switch
                    checked={selected.accessMode === "private"}
                    disabled={updateConfigMut.isPending}
                    onCheckedChange={checked =>
                      updateConfigMut.mutate({
                        id: selected.id,
                        accessMode: checked ? "private" : "public",
                      })
                    }
                  />
                </div>
              </CardContent>
            </Card>

            {/* S-52 Live Preview + Style Editor */}
            <Card className="bg-card/90 border-border">
              <CardHeader className="pb-3 flex flex-row items-center justify-between">
                <div>
                  <CardTitle className="text-sm font-semibold flex items-center gap-2">
                    <Palette className="w-4 h-4 text-cyan-400" />
                    S-52 电子海图配色渲染与物标图层编排
                  </CardTitle>
                  <CardDescription className="text-xs">
                    下方画布实时请求服务端 WMS GetMap 渲染出图，调整配色、安全等深线与图层即时可见
                  </CardDescription>
                </div>
                <Button
                  size="sm"
                  disabled={updateStyleMut.isPending}
                  onClick={() => {
                    if (!(shallowContour <= safetyContour && safetyContour <= deepContour)) {
                      toast.error("等深线必须满足：浅水等深线 ≤ 安全等深线 ≤ 深水等深线");
                      return;
                    }
                    updateStyleMut.mutate({
                      id: selected.id,
                      s52Palette: palette,
                      safetyContour,
                      shallowContour,
                      deepContour,
                      showSoundings,
                      showLabels,
                      showGrid,
                      enabledLayers,
                    });
                  }}
                  className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs"
                >
                  <Save className="w-3.5 h-3.5 mr-1.5" />
                  {updateStyleMut.isPending ? "正在应用..." : "保存并发布样式"}
                </Button>
              </CardHeader>

              <CardContent className="space-y-5">
                {/* Live Server Rendered WMS Preview */}
                <div
                  className="rounded-xl border border-border overflow-hidden relative transition-colors"
                  style={{
                    backgroundColor:
                      palette === "day" ? "#e6f2fa" : palette === "dusk" ? "#0b1e2e" : "#040c16",
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 bg-secondary/70 border-b border-border text-[11px] font-mono text-muted-foreground">
                    <span>
                      LIVE WMS GetMap · STYLE={palette.toUpperCase()} · SAFETY_CONTOUR={safetyContour}m
                    </span>
                    <div className="flex items-center gap-2">
                      {selected.accessMode === "private" && (
                        <div className="flex items-center gap-1">
                          <input
                            type="password"
                            value={previewApiKeyDraft}
                            onChange={e => setPreviewApiKeyDraft(e.target.value)}
                            onKeyDown={e => {
                              if (e.key === "Enter") setPreviewApiKey(previewApiKeyDraft.trim());
                            }}
                            placeholder="私有服务 API Key (回车应用)"
                            className="h-6 px-2 rounded bg-background border border-amber-500/40 text-[11px] font-mono text-foreground w-48"
                          />
                          <button
                            type="button"
                            onClick={() => setPreviewApiKey(previewApiKeyDraft.trim())}
                            className="h-6 px-2 rounded bg-amber-500/20 text-amber-200 border border-amber-500/40 text-[10px]"
                          >
                            应用
                          </button>
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => setPreviewTick(t => t + 1)}
                        className="inline-flex items-center gap-1 hover:text-cyan-300"
                      >
                        <RefreshCw className="w-3 h-3" /> 重新出图
                      </button>
                    </div>
                  </div>
                  {selected.status === "running" && liveWmsPreviewUrl ? (
                    <div className="relative flex items-center justify-center min-h-[260px] max-h-[360px] overflow-hidden">
                      {imgStatus === "loading" && (
                        <div className="absolute inset-0 bg-[#040c16]/75 flex items-center justify-center gap-2 text-xs text-muted-foreground z-10">
                          <Loader2 className="w-4 h-4 animate-spin text-sky-400" />
                          正在请求实时 WMS GetMap 渲染...
                        </div>
                      )}
                      {imgStatus === "error" ? (
                        <div className="p-6 text-center space-y-2 text-xs text-muted-foreground">
                          <AlertTriangle className="w-6 h-6 text-amber-400 mx-auto" />
                          <p className="text-foreground">实时预览加载失败</p>
                          <p>
                            {selected.accessMode === "private"
                              ? "该服务为私有模式，请在右上角输入有效 API Key 并点击「应用」。"
                              : !selected.enableWms
                                ? "该服务当前未开启 OGC WMS 协议。"
                                : "请检查服务状态或点击「重新出图」重试。"}
                          </p>
                        </div>
                      ) : (
                      <img
                        src={liveWmsPreviewUrl}
                        alt="Live S-52 WMS Preview"
                        onLoad={() => setImgStatus("loaded")}
                        onError={() => setImgStatus("error")}
                        className="w-full h-full object-contain max-h-[360px]"
                      />
                      )}
                    </div>
                  ) : (
                    <div className="h-[240px] flex items-center justify-center text-xs text-muted-foreground">
                      服务已停用，启动服务后可实时预览 S-52 WMS 出图效果
                    </div>
                  )}
                </div>

                {/* S-52 Palette Cards */}
                <div className="space-y-2">
                  <Label className="text-xs font-semibold">IHO S-52 航海配色模式</Label>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    {(["day", "dusk", "night"] as S52Palette[]).map(mode => {
                      const info = S52_PALETTE_LABELS[mode];
                      const active = palette === mode;
                      return (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => setPalette(mode)}
                          className={`text-left rounded-lg border p-3 transition-all space-y-2 ${
                            active
                              ? "border-sky-400 bg-sky-500/15"
                              : "border-border bg-secondary/35 hover:border-sky-500/40"
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-semibold">{info.zh}</span>
                            {active && <Check className="w-3.5 h-3.5 text-cyan-400" />}
                          </div>
                          <div className="flex gap-1">
                            {info.swatch.map((hex, idx) => (
                              <span
                                key={idx}
                                className="h-3.5 flex-1 rounded-xs border border-white/15"
                                style={{ backgroundColor: hex }}
                              />
                            ))}
                          </div>
                          <p className="text-[11px] text-muted-foreground leading-snug">
                            {info.desc}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Safety Contour & Display Switches */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 rounded-lg border border-border/80 bg-secondary/30 p-4">
                  <div className="space-y-3">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium flex items-center gap-1.5">
                        <SlidersHorizontal className="w-3.5 h-3.5 text-sky-400" />
                        安全等深线阈值 (Safety Contour)
                      </span>
                      <span className="font-mono font-bold text-cyan-300">{safetyContour} m</span>
                    </div>
                    <input
                      type="range"
                      min={2}
                      max={30}
                      step={1}
                      value={safetyContour}
                      onChange={e => {
                        const next = Number(e.target.value);
                        setSafetyContour(next);
                        if (shallowContour > next) setShallowContour(next);
                        if (deepContour < next) setDeepContour(next);
                      }}
                      className="w-full accent-cyan-400"
                    />
                    <div className="flex justify-between text-[10px] font-mono text-muted-foreground">
                      <span>2m (浅吃水)</span>
                      <span>10m (标准)</span>
                      <span>20m (大型货轮)</span>
                      <span>30m (VLCC)</span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 pt-1 text-[11px]">
                      <label className="flex items-center justify-between rounded bg-background/70 border border-border px-2 py-1">
                        <span className="text-muted-foreground">浅水等深线</span>
                        <input
                          type="number"
                          min={0}
                          max={safetyContour}
                          value={shallowContour}
                          onChange={e => setShallowContour(Math.max(0, Math.min(safetyContour, Number(e.target.value) || 0)))}
                          className="w-12 text-right font-mono bg-transparent focus:outline-none text-cyan-300"
                        />
                      </label>
                      <label className="flex items-center justify-between rounded bg-background/70 border border-border px-2 py-1">
                        <span className="text-muted-foreground">深水等深线</span>
                        <input
                          type="number"
                          min={safetyContour}
                          max={200}
                          value={deepContour}
                          onChange={e => setDeepContour(Math.max(safetyContour, Math.min(200, Number(e.target.value) || safetyContour)))}
                          className="w-12 text-right font-mono bg-transparent focus:outline-none text-cyan-300"
                        />
                      </label>
                    </div>
                  </div>

                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between text-xs">
                      <span>显示水深注记点 (SOUNDG)</span>
                      <Switch checked={showSoundings} onCheckedChange={setShowSoundings} />
                    </div>
                    <div className="flex items-center justify-between text-xs">
                      <span>显示灯质与浮标编号标注</span>
                      <Switch checked={showLabels} onCheckedChange={setShowLabels} />
                    </div>
                    <div className="flex items-center justify-between text-xs">
                      <span>叠加经纬度格网线 (Graticule)</span>
                      <Switch checked={showGrid} onCheckedChange={setShowGrid} />
                    </div>
                  </div>
                </div>

                {/* S-57 Layer Visibility Matrix */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs font-semibold">
                      S-57 海图物标图层显隐编排 ({enabledLayers.length} / {S57_LAYERS.length})
                    </Label>
                    <button
                      type="button"
                      onClick={() => setEnabledLayers(S57_LAYERS.map(l => l.code))}
                      className="text-[11px] text-sky-400 hover:underline"
                    >
                      全部启用
                    </button>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                    {S57_LAYERS.map(layer => {
                      const checked = enabledLayers.includes(layer.code);
                      return (
                        <label
                          key={layer.code}
                          className={`flex items-start gap-2.5 rounded-lg border p-2.5 cursor-pointer transition-colors ${
                            checked
                              ? "border-sky-500/40 bg-sky-500/10"
                              : "border-border/70 bg-secondary/25 opacity-70"
                          }`}
                        >
                          <Checkbox
                            checked={checked}
                            onCheckedChange={() => toggleLayer(layer.code)}
                            className="mt-0.5"
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-[11px] font-semibold text-cyan-300">
                                {layer.code}
                              </span>
                              <span className="text-xs font-medium">{layer.nameZh}</span>
                            </div>
                            <p className="text-[10px] text-muted-foreground line-clamp-1 mt-0.5">
                              {layer.description}
                            </p>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>
        ) : (
          <div className="xl:col-span-8 flex items-center justify-center rounded-xl border border-dashed border-border py-20 text-sm text-muted-foreground">
            暂无已发布服务，请先在「海图数据管理」中发布服务
          </div>
        )}
      </div>
    </AppShell>
  );
}
