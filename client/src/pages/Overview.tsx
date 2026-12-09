import { AppShell } from "@/components/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { startLogin } from "@/const";
import { trpc } from "@/lib/trpc";
import { formatBytes } from "@shared/nautical";
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Code2,
  Database,
  Gauge,
  Grid3x3,
  HardDrive,
  Layers,
  Loader2,
  Lock,
  Map as MapIcon,
  RefreshCw,
  ShieldCheck,
  Zap,
} from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { toast } from "sonner";
import { Link } from "wouter";

export default function Overview() {
  const { data, isLoading, isError, error, refetch } = trpc.dashboard.overview.useQuery(undefined, {
    refetchInterval: 15_000,
    retry: 1,
  });

  if (isError) {
    return (
      <AppShell>
        <div className="h-[60vh] flex flex-col items-center justify-center gap-3 text-center px-4">
          <AlertTriangle className="w-8 h-8 text-rose-400" />
          <p className="text-sm font-medium text-foreground">监控数据加载失败</p>
          <p className="text-xs text-muted-foreground max-w-md">
            {error?.message || "无法连接至后端服务，请检查数据库连接与服务状态。"}
          </p>
          <Button size="sm" variant="outline" onClick={() => void refetch()}>
            <RefreshCw className="w-3.5 h-3.5 mr-1.5" /> 重新加载
          </Button>
        </div>
      </AppShell>
    );
  }

  if (isLoading || !data) {
    return (
      <AppShell>
        <div className="h-[60vh] flex flex-col items-center justify-center gap-3 text-muted-foreground">
          <Loader2 className="w-7 h-7 animate-spin text-sky-400" />
          <p className="text-sm">正在加载海图发布系统实时监控数据...</p>
        </div>
      </AppShell>
    );
  }

  const { kpis, protocolStats, hourlyTrend, recentJobs, recentAudits, isAdmin } = data;

  const latencyDisplay =
    kpis.p50LatencyMs !== null && kpis.p95LatencyMs !== null
      ? `${kpis.p50LatencyMs} / ${kpis.p95LatencyMs} ms`
      : "—";

  const kpiCards = [
    {
      label: "已入库海图数据集",
      value: String(kpis.datasetCount),
      sub: `数据总量 ${formatBytes(kpis.totalDatasetBytes)}`,
      icon: Database,
      accent: "text-sky-400",
      bg: "bg-sky-500/10 border-sky-500/25",
    },
    {
      label: "运行中 WebGIS 服务",
      value: `${kpis.runningServiceCount} / ${kpis.totalServiceCount}`,
      sub: "支持 WMS / WMTS / XYZ / TMS / WFS",
      icon: Layers,
      accent: "text-emerald-400",
      bg: "bg-emerald-500/10 border-emerald-500/25",
    },
    {
      label: "瓦片金字塔缓存",
      value: kpis.cachedTileCount.toLocaleString(),
      sub: `缓存占用 ${formatBytes(kpis.totalCacheBytes)}`,
      icon: Grid3x3,
      accent: "text-cyan-400",
      bg: "bg-cyan-500/10 border-cyan-500/25",
    },
    {
      label: "累计服务调用量",
      value: kpis.totalRequestsAll.toLocaleString(),
      sub: `近 24 小时实测 ${kpis.requests24h.toLocaleString()} 次`,
      icon: Activity,
      accent: "text-indigo-400",
      bg: "bg-indigo-500/10 border-indigo-500/25",
    },
    {
      label: "瓦片缓存命中率",
      value: `${kpis.cacheHitRate}%`,
      sub: "内存 LRU + 持久化双层缓存",
      icon: Zap,
      accent: "text-amber-400",
      bg: "bg-amber-500/10 border-amber-500/25",
    },
    {
      label: "响应耗时 (P50 / P95)",
      value: latencyDisplay,
      sub: `活跃 API 密钥 ${kpis.activeApiKeyCount} 个`,
      icon: Gauge,
      accent: "text-purple-400",
      bg: "bg-purple-500/10 border-purple-500/25",
    },
  ];

  return (
    <AppShell>
      <div className="space-y-6 max-w-[1600px] mx-auto">
        {/* Top Command Banner */}
        <div className="rounded-xl border border-border bg-card/85 chart-grid-bg p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Badge className="bg-sky-500/15 text-sky-300 border-sky-500/40 font-mono text-[11px]">
                IHO S-100 / S-57 / S-52 ENGINE v2.5
              </Badge>
              <Badge variant="outline" className="border-emerald-500/40 text-emerald-400 text-[11px]">
                OGC 全协议就绪
              </Badge>
            </div>
            <h2 className="text-xl font-bold tracking-tight">
              海图数据发布与 WebGIS 服务运行中心
            </h2>
            <p className="text-xs sm:text-sm text-muted-foreground">
              统一纳管 IHO S-100（S-101/S-102/S-104/S-111/S-122/S-124）、S-57 ENC、GeoTIFF、MBTiles 与 GeoJSON 多源海图，实时发布标准 WMS、WMTS、XYZ/TMS 瓦片金字塔与 WFS 矢量服务。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button asChild size="sm" className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold">
              <Link href="/datasets">
                <Database className="w-4 h-4 mr-1.5" />
                入库海图数据
              </Link>
            </Button>
            <Button asChild size="sm" variant="outline" className="border-border hover:bg-secondary">
              <Link href="/preview">
                <MapIcon className="w-4 h-4 mr-1.5 text-cyan-400" />
                海图预览工作台
              </Link>
            </Button>
            <Button asChild size="sm" variant="outline" className="border-border hover:bg-secondary">
              <Link href="/integrate">
                <Code2 className="w-4 h-4 mr-1.5 text-amber-400" />
                多端接入调试
              </Link>
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void refetch()} className="text-xs text-muted-foreground">
              刷新指标
            </Button>
          </div>
        </div>

        {/* KPI Cards Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6 gap-4">
          {kpiCards.map(item => {
            const Icon = item.icon;
            return (
              <Card key={item.label} className="bg-card/90 border-border hover:border-sky-500/40 transition-colors">
                <CardContent className="p-4">
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-xs text-muted-foreground">{item.label}</span>
                    <div className={`p-1.5 rounded-md border ${item.bg}`}>
                      <Icon className={`w-4 h-4 ${item.accent}`} />
                    </div>
                  </div>
                  <div className="mt-2.5 text-xl font-bold font-mono tabular-nums tracking-tight">
                    {item.value}
                  </div>
                  <div className="mt-1 text-[11px] text-muted-foreground truncate">{item.sub}</div>
                </CardContent>
              </Card>
            );
          })}
        </div>

        {/* Telemetry Charts Row */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
          <Card className="xl:col-span-7 bg-card/90 border-border">
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className="text-sm font-semibold">
                    各 WebGIS 协议 24 小时请求趋势
                  </CardTitle>
                  <CardDescription className="text-xs">
                    WMS / WMTS / XYZ / TMS / WFS 实时接口调用分布（每 2 小时聚合）
                  </CardDescription>
                </div>
                <Badge variant="outline" className="font-mono text-[11px] border-border">
                  24H TELEMETRY
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="h-[280px] pt-2">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={hourlyTrend} margin={{ top: 10, right: 12, left: -16, bottom: 0 }}>
                  <defs>
                    <linearGradient id="gXyz" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#0ea5e9" stopOpacity={0.45} />
                      <stop offset="95%" stopColor="#0ea5e9" stopOpacity={0.02} />
                    </linearGradient>
                    <linearGradient id="gWms" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#22d3ee" stopOpacity={0.4} />
                      <stop offset="95%" stopColor="#22d3ee" stopOpacity={0.02} />
                    </linearGradient>
                    <linearGradient id="gWmts" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#10b981" stopOpacity={0.4} />
                      <stop offset="95%" stopColor="#10b981" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1b3656" vertical={false} />
                  <XAxis dataKey="hour" stroke="#7fa2c4" fontSize={11} tickLine={false} />
                  <YAxis stroke="#7fa2c4" fontSize={11} tickLine={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "#0c1a2c",
                      borderColor: "#1e3a5f",
                      borderRadius: "8px",
                      fontSize: "12px",
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: "11px" }} />
                  <Area type="monotone" dataKey="XYZ" stackId="1" stroke="#0ea5e9" fill="url(#gXyz)" />
                  <Area type="monotone" dataKey="WMTS" stackId="1" stroke="#10b981" fill="url(#gWmts)" />
                  <Area type="monotone" dataKey="WMS" stackId="1" stroke="#22d3ee" fill="url(#gWms)" />
                  <Area type="monotone" dataKey="TMS" stackId="1" stroke="#f59e0b" fill="#f59e0b22" />
                  <Area type="monotone" dataKey="WFS" stackId="1" stroke="#a855f7" fill="#a855f722" />
                </AreaChart>
              </ResponsiveContainer>
            </CardContent>
          </Card>

          <Card className="xl:col-span-5 bg-card/90 border-border">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-semibold">
                各协议请求量与平均响应耗时
              </CardTitle>
              <CardDescription className="text-xs">
                对比动态渲染（WMS/WFS）与瓦片缓存（WMTS/XYZ/TMS）性能表现
              </CardDescription>
            </CardHeader>
            <CardContent className="h-[280px] pt-2">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={protocolStats} margin={{ top: 10, right: 10, left: -16, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1b3656" vertical={false} />
                  <XAxis dataKey="protocol" stroke="#7fa2c4" fontSize={11} tickLine={false} />
                  <YAxis stroke="#7fa2c4" fontSize={11} tickLine={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "#0c1a2c",
                      borderColor: "#1e3a5f",
                      borderRadius: "8px",
                      fontSize: "12px",
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: "11px" }} />
                  <Bar dataKey="requests" name="请求次数" fill="#0ea5e9" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="avgLatencyMs" name="平均耗时 (ms)" fill="#f59e0b" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </CardContent>
          </Card>
        </div>

        {/* Bottom Row: Tile Jobs & Audit Feed */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <Card className="lg:col-span-6 bg-card/90 border-border">
            <CardHeader className="pb-3 flex flex-row items-center justify-between">
              <div>
                <CardTitle className="text-sm font-semibold flex items-center gap-2">
                  <HardDrive className="w-4 h-4 text-cyan-400" />
                  近期瓦片金字塔切片任务
                </CardTitle>
                <CardDescription className="text-xs">
                  异步切片进度、方案与缓存体积统计
                </CardDescription>
              </div>
              <Button asChild size="sm" variant="ghost" className="text-xs text-sky-400">
                <Link href="/tiles">
                  管理切片引擎 <ArrowUpRight className="w-3.5 h-3.5 ml-1" />
                </Link>
              </Button>
            </CardHeader>
            <CardContent className="space-y-2.5">
              {recentJobs.length === 0 ? (
                <div className="text-xs text-muted-foreground py-6 text-center">暂无切片任务记录</div>
              ) : (
                recentJobs.slice(0, 5).map(job => {
                  const pct =
                    job.totalTiles > 0
                      ? Math.min(100, Math.round((job.processedTiles / job.totalTiles) * 100))
                      : job.status === "completed"
                        ? 100
                        : 0;
                  return (
                    <div
                      key={job.id}
                      className="rounded-lg border border-border/80 bg-secondary/40 p-3 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-mono font-semibold text-sky-300 truncate">
                            {job.serviceCode}
                          </span>
                          <Badge variant="outline" className="text-[10px] font-mono border-border">
                            {job.scheme} · Z{job.minZoom}–Z{job.maxZoom}
                          </Badge>
                        </div>
                        <Badge
                          className={
                            job.status === "completed"
                              ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30 text-[10px]"
                              : job.status === "running"
                                ? "bg-sky-500/15 text-sky-300 border-sky-500/30 text-[10px]"
                                : "bg-amber-500/15 text-amber-300 border-amber-500/30 text-[10px]"
                          }
                        >
                          {job.status === "completed"
                            ? "已完成"
                            : job.status === "running"
                              ? "切片中"
                              : job.status === "cancelled"
                                ? "已取消"
                                : job.status}
                        </Badge>
                      </div>
                      <div className="h-1.5 rounded-full bg-background overflow-hidden">
                        <div
                          className="h-full bg-gradient-to-r from-sky-500 to-cyan-400 transition-all"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-muted-foreground font-mono tabular-nums">
                        <span>
                          {job.processedTiles} / {job.totalTiles} tiles ({pct}%)
                        </span>
                        <span>{formatBytes(Number(job.generatedBytes || 0))}</span>
                      </div>
                    </div>
                  );
                })
              )}
            </CardContent>
          </Card>

          <Card className="lg:col-span-6 bg-card/90 border-border">
            <CardHeader className="pb-3 flex flex-row items-center justify-between">
              <div>
                <CardTitle className="text-sm font-semibold flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-emerald-400" />
                  后台发布与运维审计记录
                </CardTitle>
                <CardDescription className="text-xs">
                  记录数据入库、服务启停、S-52 样式变更与密钥签发
                </CardDescription>
              </div>
              <Button asChild size="sm" variant="ghost" className="text-xs text-sky-400">
                <Link href="/security">
                  查看全部审计 <ArrowUpRight className="w-3.5 h-3.5 ml-1" />
                </Link>
              </Button>
            </CardHeader>
            <CardContent className="space-y-2.5">
              {!isAdmin ? (
                <div className="py-8 flex flex-col items-center justify-center gap-2.5 text-center rounded-lg border border-dashed border-border bg-secondary/20 px-4">
                  <Lock className="w-5 h-5 text-amber-400" />
                  <p className="text-xs text-muted-foreground">
                    运维审计日志仅对已登录的管理员账号开放，以防止内部操作轨迹泄露。
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs"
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
              ) : recentAudits.length === 0 ? (
                <div className="text-xs text-muted-foreground py-6 text-center">暂无审计记录</div>
              ) : (
                recentAudits.slice(0, 6).map(log => (
                  <div
                    key={log.id}
                    className="flex items-start gap-3 rounded-lg border border-border/70 bg-secondary/35 px-3 py-2.5 text-xs"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5 text-cyan-400 mt-0.5 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-foreground truncate">
                          {log.targetName}
                        </span>
                        <span className="text-[10px] font-mono text-muted-foreground shrink-0 flex items-center gap-1">
                          <Clock className="w-2.5 h-2.5" />
                          {new Date(log.createdAt).toLocaleString("zh-CN", {
                            month: "2-digit",
                            day: "2-digit",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </span>
                      </div>
                      <p className="text-[11px] text-muted-foreground mt-0.5 line-clamp-1">
                        <span className="font-mono text-sky-300/90 mr-1.5">[{log.action}]</span>
                        {log.details}
                      </p>
                    </div>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </AppShell>
  );
}
