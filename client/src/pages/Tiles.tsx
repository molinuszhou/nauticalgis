import { AppShell } from "@/components/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { trpc } from "@/lib/trpc";
import { formatBytes } from "@shared/nautical";
import {
  Grid3x3,
  HardDrive,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  Square,
  Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { toast } from "sonner";

export default function Tiles() {
  const utils = trpc.useUtils();
  const { data: services } = trpc.services.list.useQuery();
  const { data: jobs, refetch: refetchJobs } = trpc.tiles.listJobs.useQuery(undefined, {
    refetchInterval: query => {
      const list = query.state.data;
      const hasActive = list?.some(j => j.status === "queued" || j.status === "running");
      return hasActive ? 1200 : 12000;
    },
  });

  const [serviceId, setServiceId] = useState<number | null>(null);
  const [scheme, setScheme] = useState<"EPSG:3857" | "EPSG:4326">("EPSG:3857");
  const [jobType, setJobType] = useState<"full" | "incremental">("incremental");
  const [minZoom, setMinZoom] = useState(6);
  const [maxZoom, setMaxZoom] = useState(10);

  useEffect(() => {
    if (serviceId === null && services && services.length > 0) {
      setServiceId(services[0].id);
    }
  }, [services, serviceId]);

  const { data: estimate } = trpc.tiles.estimateTiles.useQuery(
    {
      serviceId: serviceId ?? 0,
      scheme,
      minZoom,
      maxZoom: Math.max(minZoom, maxZoom),
    },
    { enabled: serviceId !== null }
  );

  const { data: breakdown, refetch: refetchBreakdown } = trpc.tiles.zoomBreakdown.useQuery(
    { serviceId: serviceId ?? 0 },
    { enabled: serviceId !== null, refetchInterval: 5000 }
  );

  const startJobMut = trpc.tiles.startJob.useMutation({
    onSuccess: res => {
      toast.success(`切片任务 #${res.jobId} 已提交至异步切片队列`);
      void refetchJobs();
      void utils.services.list.invalidate();
    },
    onError: e => toast.error(e.message),
  });

  const cancelJobMut = trpc.tiles.cancelJob.useMutation({
    onSuccess: () => {
      toast.info("已发送切片任务取消信号");
      void refetchJobs();
    },
  });

  const purgeCacheMut = trpc.tiles.purgeCache.useMutation({
    onSuccess: res => {
      toast.success(`瓦片缓存已清理，释放 ${res.removed} 张瓦片`);
      void utils.services.list.invalidate();
      void refetchBreakdown();
    },
    onError: e => toast.error(e.message),
  });

  const activeService = services?.find(s => s.id === serviceId);

  return (
    <AppShell>
      <div className="space-y-5 max-w-[1600px] mx-auto">
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
          {/* Left: Seeding Job Builder */}
          <Card className="xl:col-span-5 bg-card/90 border-border">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-semibold flex items-center gap-2">
                <Grid3x3 className="w-4 h-4 text-sky-400" />
                瓦片金字塔异步切片构建
              </CardTitle>
              <CardDescription className="text-xs">
                自定义缩放层级（Z0–Z18）与 EPSG:3857 / EPSG:4326 切片矩阵方案，后台异步生成持久化瓦片缓存
              </CardDescription>
            </CardHeader>

            <CardContent className="space-y-4">
              <div className="space-y-1.5">
                <Label className="text-xs">目标海图发布服务</Label>
                <Select
                  value={serviceId ? String(serviceId) : ""}
                  onValueChange={v => setServiceId(Number(v))}
                >
                  <SelectTrigger className="bg-background border-border text-xs">
                    <SelectValue placeholder="选择海图服务" />
                  </SelectTrigger>
                  <SelectContent>
                    {services?.map(s => (
                      <SelectItem key={s.id} value={String(s.id)}>
                        {s.serviceCode} · {s.title}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label className="text-xs">切片空间参考方案</Label>
                  <Select
                    value={scheme}
                    onValueChange={v => setScheme(v as "EPSG:3857" | "EPSG:4326")}
                  >
                    <SelectTrigger className="bg-background border-border text-xs font-mono">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="EPSG:3857">EPSG:3857 (WebMercator)</SelectItem>
                      <SelectItem value="EPSG:4326">EPSG:4326 (WorldCRS84)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-1.5">
                  <Label className="text-xs">切片构建模式</Label>
                  <Select
                    value={jobType}
                    onValueChange={v => setJobType(v as "full" | "incremental")}
                  >
                    <SelectTrigger className="bg-background border-border text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="incremental">增量补切 (复用已有缓存)</SelectItem>
                      <SelectItem value="full">全量重切 (清空后重建)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="rounded-lg border border-border/80 bg-secondary/35 p-3.5 space-y-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium">切片缩放层级范围</span>
                  <span className="font-mono font-bold text-cyan-300">
                    Z{minZoom} — Z{Math.max(minZoom, maxZoom)}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px] text-muted-foreground font-mono">
                      <span>最小层级 (MinZ)</span>
                      <span>Z{minZoom}</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={16}
                      value={minZoom}
                      onChange={e => {
                        const v = Number(e.target.value);
                        setMinZoom(v);
                        if (maxZoom < v) setMaxZoom(v);
                      }}
                      className="w-full accent-sky-400"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px] text-muted-foreground font-mono">
                      <span>最大层级 (MaxZ)</span>
                      <span>Z{maxZoom}</span>
                    </div>
                    <input
                      type="range"
                      min={minZoom}
                      max={18}
                      value={maxZoom}
                      onChange={e => setMaxZoom(Number(e.target.value))}
                      className="w-full accent-cyan-400"
                    />
                  </div>
                </div>
              </div>

              {/* Real-time Estimation Box */}
              {estimate && (
                <div className="rounded-lg border border-sky-500/30 bg-sky-500/8 p-3.5 grid grid-cols-3 gap-2 text-xs">
                  <div>
                    <div className="text-[10px] text-muted-foreground">范围估算瓦片数</div>
                    <div className="font-mono font-bold text-foreground mt-0.5 tabular-nums">
                      {estimate.totalEstimated.toLocaleString()}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-muted-foreground">本批次切片上限</div>
                    <div className="font-mono font-bold text-cyan-300 mt-0.5 tabular-nums">
                      {estimate.willProcess.toLocaleString()} 张
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-muted-foreground">预估缓存体积</div>
                    <div className="font-mono font-bold text-amber-300 mt-0.5 tabular-nums">
                      {formatBytes(estimate.estimatedSizeBytes)}
                    </div>
                  </div>
                </div>
              )}

              <div className="flex items-center gap-2 pt-1">
                <Button
                  className="flex-1 bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs"
                  disabled={!serviceId || startJobMut.isPending}
                  onClick={() => {
                    if (!serviceId) return;
                    startJobMut.mutate({
                      serviceId,
                      jobType,
                      scheme,
                      minZoom,
                      maxZoom: Math.max(minZoom, maxZoom),
                    });
                  }}
                >
                  {startJobMut.isPending ? (
                    <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />
                  ) : (
                    <Play className="w-3.5 h-3.5 mr-1.5" />
                  )}
                  启动瓦片金字塔切片任务
                </Button>

                <Button
                  variant="outline"
                  disabled={!serviceId || purgeCacheMut.isPending}
                  onClick={() => {
                    if (!serviceId) return;
                    if (window.confirm(`确定清空服务 "${activeService?.serviceCode}" 的全部持久化瓦片缓存吗？`)) {
                      purgeCacheMut.mutate({ serviceId });
                    }
                  }}
                  className="border-destructive/40 text-destructive hover:bg-destructive/10 text-xs"
                >
                  <Trash2 className="w-3.5 h-3.5 mr-1" />
                  清理缓存
                </Button>
              </div>
            </CardContent>
          </Card>

          {/* Right: Per-Zoom Tile Pyramid Cache Breakdown */}
          <Card className="xl:col-span-7 bg-card/90 border-border">
            <CardHeader className="pb-2 flex flex-row items-center justify-between">
              <div>
                <CardTitle className="text-sm font-semibold flex items-center gap-2">
                  <HardDrive className="w-4 h-4 text-cyan-400" />
                  金字塔各层级瓦片缓存分布 — {activeService?.serviceCode ?? "—"}
                </CardTitle>
                <CardDescription className="text-xs">
                  当前服务已缓存 {activeService?.cachedTileCount ?? 0} 张瓦片，占用{" "}
                  {formatBytes(Number(activeService?.cacheSizeBytes ?? 0))}
                </CardDescription>
              </div>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  void refetchBreakdown();
                  void utils.services.list.invalidate();
                }}
                className="text-xs text-muted-foreground"
              >
                <RefreshCw className="w-3.5 h-3.5 mr-1" /> 刷新
              </Button>
            </CardHeader>
            <CardContent className="h-[290px] pt-2">
              {breakdown && breakdown.length > 0 ? (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={breakdown.map(b => ({
                      zoom: `Z${b.z}`,
                      tileCount: b.tileCount,
                      sizeKB: Math.round((b.sizeBytes / 1024) * 10) / 10,
                    }))}
                    margin={{ top: 10, right: 12, left: -12, bottom: 0 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#1b3656" vertical={false} />
                    <XAxis dataKey="zoom" stroke="#7fa2c4" fontSize={11} />
                    <YAxis stroke="#7fa2c4" fontSize={11} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: "#0c1a2c",
                        borderColor: "#1e3a5f",
                        borderRadius: "8px",
                        fontSize: "12px",
                      }}
                    />
                    <Bar dataKey="tileCount" name="已缓存瓦片数" fill="#0ea5e9" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="sizeKB" name="缓存体积 (KB)" fill="#22d3ee" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              ) : (
                <div className="h-full flex flex-col items-center justify-center text-center space-y-2 text-muted-foreground">
                  <Layers className="w-8 h-8 opacity-40" />
                  <p className="text-xs">该服务尚未预热瓦片缓存，点击左侧「启动瓦片金字塔切片任务」即可实时生成</p>
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Bottom: Asynchronous Tile Seeding Task Queue */}
        <Card className="bg-card/90 border-border">
          <CardHeader className="pb-3 flex flex-row items-center justify-between">
            <div>
              <CardTitle className="text-sm font-semibold">异步切片任务执行队列</CardTitle>
              <CardDescription className="text-xs">
                任务运行期间自动每 1.2 秒实时刷新进度与吞吐指标
              </CardDescription>
            </div>
            <Badge variant="outline" className="font-mono text-[11px] border-border">
              共 {jobs?.length ?? 0} 条记录
            </Badge>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full text-xs">
                <thead className="bg-secondary/70 text-muted-foreground">
                  <tr>
                    <th className="text-left px-3 py-2.5 font-mono">ID</th>
                    <th className="text-left px-3 py-2.5">目标服务</th>
                    <th className="text-left px-3 py-2.5">方案与层级</th>
                    <th className="text-left px-3 py-2.5">模式</th>
                    <th className="text-left px-3 py-2.5 min-w-[200px]">实时进度</th>
                    <th className="text-left px-3 py-2.5">生成体积</th>
                    <th className="text-left px-3 py-2.5">状态</th>
                    <th className="text-right px-3 py-2.5">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/60">
                  {jobs?.map(job => {
                    const pct =
                      job.totalTiles > 0
                        ? Math.min(100, Math.round((job.processedTiles / job.totalTiles) * 100))
                        : job.status === "completed"
                          ? 100
                          : 0;
                    const isActive = job.status === "running" || job.status === "queued";
                    return (
                      <tr key={job.id} className="hover:bg-secondary/30">
                        <td className="px-3 py-2.5 font-mono text-muted-foreground">#{job.id}</td>
                        <td className="px-3 py-2.5">
                          <div className="font-mono font-semibold text-cyan-300">{job.serviceCode}</div>
                          <div className="text-[11px] text-muted-foreground truncate max-w-[180px]">
                            {job.serviceTitle}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 font-mono">
                          {job.scheme} · Z{job.minZoom}–Z{job.maxZoom}
                        </td>
                        <td className="px-3 py-2.5">
                          <Badge variant="outline" className="text-[10px] border-border">
                            {job.jobType === "full" ? "全量重建" : "增量补切"}
                          </Badge>
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="space-y-1">
                            <div className="h-2 rounded-full bg-background overflow-hidden">
                              <div
                                className={`h-full transition-all ${
                                  job.status === "failed"
                                    ? "bg-destructive"
                                    : job.status === "completed"
                                      ? "bg-emerald-400"
                                      : "bg-sky-400"
                                }`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <div className="flex justify-between text-[10px] font-mono text-muted-foreground tabular-nums">
                              <span>
                                {job.processedTiles} / {job.totalTiles}
                              </span>
                              <span>{pct}%</span>
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-2.5 font-mono tabular-nums">
                          {formatBytes(Number(job.generatedBytes || 0))}
                        </td>
                        <td className="px-3 py-2.5">
                          <Badge
                            className={
                              job.status === "completed"
                                ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35 text-[10px]"
                                : isActive
                                  ? "bg-sky-500/15 text-sky-300 border-sky-500/35 text-[10px]"
                                  : job.status === "failed"
                                    ? "bg-destructive/15 text-destructive border-destructive/35 text-[10px]"
                                    : "bg-amber-500/15 text-amber-300 border-amber-500/35 text-[10px]"
                            }
                          >
                            {isActive && <Loader2 className="w-2.5 h-2.5 mr-1 animate-spin" />}
                            {job.status === "completed"
                              ? "已完成"
                              : job.status === "running"
                                ? "切片中"
                                : job.status === "queued"
                                  ? "排队中"
                                  : job.status === "cancelled"
                                    ? "已取消"
                                    : "失败"}
                          </Badge>
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          {isActive ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => cancelJobMut.mutate({ jobId: job.id })}
                              className="h-7 text-xs text-amber-300 hover:bg-amber-500/15"
                            >
                              <Square className="w-3 h-3 mr-1" /> 中止
                            </Button>
                          ) : (
                            <span className="text-[11px] font-mono text-muted-foreground">
                              {new Date(job.createdAt).toLocaleTimeString("zh-CN", {
                                hour: "2-digit",
                                minute: "2-digit",
                              })}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      </div>
    </AppShell>
  );
}
