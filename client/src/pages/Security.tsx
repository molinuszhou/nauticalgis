import { useAuth } from "@/_core/hooks/useAuth";
import { startLogin } from "@/const";
import { AppShell } from "@/components/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { trpc } from "@/lib/trpc";
import { formatBytes } from "@shared/nautical";
import {
  Activity,
  AlertTriangle,
  Ban,
  Check,
  Copy,
  Globe,
  KeyRound,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

export default function Security() {
  const utils = trpc.useUtils();
  const { user, loading: authLoading } = useAuth();
  const isAdmin = user?.role === "admin";

  const {
    data: keys,
    isError: keysError,
    refetch: refetchKeys,
  } = trpc.security.listKeys.useQuery(undefined, { enabled: isAdmin, retry: false });
  const { data: services } = trpc.services.list.useQuery();
  const { data: auditLogs, refetch: refetchAudit } = trpc.security.listAuditLogs.useQuery(
    { limit: 80 },
    { enabled: isAdmin, retry: false }
  );
  const { data: recentRequests, refetch: refetchRequests } =
    trpc.security.listRecentRequests.useQuery({ limit: 50 }, { enabled: isAdmin, retry: false });

  const [createOpen, setCreateOpen] = useState(false);
  const [keyName, setKeyName] = useState("");
  const [domainsStr, setDomainsStr] = useState("");
  const [rateLimit, setRateLimit] = useState(120);
  const [expiresDays, setExpiresDays] = useState(365);
  const [selectedSvcIds, setSelectedSvcIds] = useState<number[]>([]);
  const [newlyIssuedKey, setNewlyIssuedKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);

  const createKeyMut = trpc.security.createKey.useMutation({
    onSuccess: res => {
      setNewlyIssuedKey(res.rawKey);
      setCreateOpen(false);
      setKeyName("");
      setDomainsStr("");
      setSelectedSvcIds([]);
      toast.success("新 API 密钥已签发，请妥善保存完整明文密钥");
      void utils.security.listKeys.invalidate();
      void utils.security.listAuditLogs.invalidate();
    },
    onError: e => toast.error(e.message),
  });

  const revokeKeyMut = trpc.security.revokeKey.useMutation({
    onSuccess: () => {
      toast.success("API 密钥已吊销");
      void utils.security.listKeys.invalidate();
      void utils.security.listAuditLogs.invalidate();
    },
    onError: e => toast.error(e.message),
  });

  const deleteKeyMut = trpc.security.deleteKey.useMutation({
    onSuccess: () => {
      toast.success("API 密钥记录已删除");
      void utils.security.listKeys.invalidate();
    },
    onError: e => toast.error(e.message),
  });

  const updateAccessMut = trpc.services.updateConfig.useMutation({
    onSuccess: () => {
      toast.success("服务访问权限已更新");
      void utils.services.list.invalidate();
      void utils.security.listAuditLogs.invalidate();
    },
    onError: e => toast.error(e.message),
  });

  const toggleSvcScope = (id: number) => {
    setSelectedSvcIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };

  if (authLoading) {
    return (
      <AppShell>
        <div className="h-[60vh] flex items-center justify-center">
          <Loader2 className="w-7 h-7 animate-spin text-sky-400" />
        </div>
      </AppShell>
    );
  }

  if (!isAdmin) {
    return (
      <AppShell>
        <div className="max-w-lg mx-auto my-16 rounded-xl border border-border bg-card/90 p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-full bg-amber-500/15 border border-amber-500/35 flex items-center justify-center mx-auto">
            <Lock className="w-6 h-6 text-amber-400" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-base font-semibold">需要管理员权限访问安全与审计中心</h2>
            <p className="text-xs text-muted-foreground leading-relaxed">
              为满足生产级安全隔离要求，API 密钥管理、服务访问控制、运维操作审计日志与 OGC 调用流水仅对已登录的管理员账号开放。
            </p>
          </div>
          <Button
            size="sm"
            className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold"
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
      </AppShell>
    );
  }

  return (
    <AppShell>
      <div className="space-y-5 max-w-[1600px] mx-auto">
        {keysError && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 flex items-center justify-between text-xs text-rose-200">
            <span className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-400" />
              加载密钥与审计数据失败，请重试。
            </span>
            <Button
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              onClick={() => {
                void refetchKeys();
                void refetchAudit();
                void refetchRequests();
              }}
            >
              <RefreshCw className="w-3 h-3 mr-1" /> 重试
            </Button>
          </div>
        )}
        {/* Newly Issued Raw Key One-Time Banner */}
        {newlyIssuedKey && (
          <div className="rounded-xl border border-emerald-500/50 bg-emerald-500/10 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <div className="flex items-center gap-2 text-xs font-semibold text-emerald-300">
                <ShieldCheck className="w-4 h-4" />
                新签发的 API Key 明文（仅此一次展示，请立即复制保存）
              </div>
              <div className="font-mono text-sm text-foreground break-all bg-background/80 px-3 py-1.5 rounded border border-emerald-500/30">
                {newlyIssuedKey}
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Button
                size="sm"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(newlyIssuedKey);
                    setCopiedKey(true);
                    toast.success("已复制完整 API Key");
                    setTimeout(() => setCopiedKey(false), 2000);
                  } catch {
                    toast.error("浏览器未授予剪贴板权限，请手动选中复制");
                  }
                }}
                className="bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs"
              >
                {copiedKey ? <Check className="w-3.5 h-3.5 mr-1" /> : <Copy className="w-3.5 h-3.5 mr-1" />}
                复制密钥
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setNewlyIssuedKey(null)} className="text-xs">
                关闭
              </Button>
            </div>
          </div>
        )}

        {/* Top Row: API Keys & Service Access Policy */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
          <Card className="xl:col-span-8 bg-card/90 border-border">
            <CardHeader className="pb-3 flex flex-row items-center justify-between">
              <div>
                <CardTitle className="text-sm font-semibold flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-amber-400" />
                  API 访问密钥与限流配额管理
                </CardTitle>
                <CardDescription className="text-xs">
                  支持按服务范围授权、来源域名白名单（Origin/Referer）及分钟级滑动窗口限流
                </CardDescription>
              </div>
              <Button
                size="sm"
                onClick={() => setCreateOpen(true)}
                className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs"
              >
                <Plus className="w-3.5 h-3.5 mr-1" /> 签发新密钥
              </Button>
            </CardHeader>
            <CardContent>
              <div className="overflow-x-auto rounded-lg border border-border">
                <table className="w-full text-xs">
                  <thead className="bg-secondary/70 text-muted-foreground">
                    <tr>
                      <th className="text-left px-3 py-2.5">密钥名称与标识</th>
                      <th className="text-left px-3 py-2.5">域名白名单</th>
                      <th className="text-left px-3 py-2.5">限流阈值</th>
                      <th className="text-left px-3 py-2.5">累计调用</th>
                      <th className="text-left px-3 py-2.5">状态</th>
                      <th className="text-right px-3 py-2.5">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border/60">
                    {keys?.map(k => (
                      <tr key={k.id} className="hover:bg-secondary/30">
                        <td className="px-3 py-2.5">
                          <div className="font-medium text-foreground">{k.name}</div>
                          <div className="font-mono text-[11px] text-cyan-300 mt-0.5">{k.keyMasked}</div>
                        </td>
                        <td className="px-3 py-2.5">
                          {k.allowedDomains.length > 0 ? (
                            <div className="flex flex-wrap gap-1">
                              {k.allowedDomains.map(d => (
                                <span
                                  key={d}
                                  className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-background border border-border"
                                >
                                  {d}
                                </span>
                              ))}
                            </div>
                          ) : (
                            <span className="text-muted-foreground">不限制来源</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 font-mono">{k.rateLimitPerMin} req/min</td>
                        <td className="px-3 py-2.5 font-mono tabular-nums">
                          {Number(k.requestCount).toLocaleString()}
                        </td>
                        <td className="px-3 py-2.5">
                          <Badge
                            className={
                              k.status === "active"
                                ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/35 text-[10px]"
                                : "bg-destructive/15 text-destructive border-destructive/35 text-[10px]"
                            }
                          >
                            {k.status === "active" ? "生效中" : "已吊销"}
                          </Badge>
                        </td>
                        <td className="px-3 py-2.5 text-right space-x-1">
                          {k.status === "active" && (
                            <Button
                              size="sm"
                              variant="ghost"
                              disabled={revokeKeyMut.isPending}
                              onClick={() => revokeKeyMut.mutate({ id: k.id })}
                              className="h-7 px-2 text-xs text-amber-300 hover:bg-amber-500/15"
                            >
                              <Ban className="w-3 h-3 mr-1" /> 吊销
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={deleteKeyMut.isPending}
                            onClick={() => deleteKeyMut.mutate({ id: k.id })}
                            className="h-7 px-2 text-xs text-destructive hover:bg-destructive/15"
                          >
                            <Trash2 className="w-3 h-3" />
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>

          {/* Service Public/Private Quick Panel */}
          <Card className="xl:col-span-4 bg-card/90 border-border">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-semibold flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-sky-400" />
                海图服务公开 / 私有访问管控
              </CardTitle>
              <CardDescription className="text-xs">
                切换为私有后，该服务所有 OGC 接口强制要求携带有效 API Key
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2.5">
              {services?.map(s => (
                <div
                  key={s.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-border/80 bg-secondary/35 px-3 py-2.5"
                >
                  <div className="min-w-0">
                    <div className="font-mono text-xs font-semibold text-cyan-300 truncate">
                      {s.serviceCode}
                    </div>
                    <div className="text-[11px] text-muted-foreground flex items-center gap-1 mt-0.5">
                      {s.accessMode === "private" ? (
                        <>
                          <Lock className="w-3 h-3 text-amber-400" /> 私有鉴权模式
                        </>
                      ) : (
                        <>
                          <Globe className="w-3 h-3 text-emerald-400" /> 公开访问模式
                        </>
                      )}
                    </div>
                  </div>
                  <Switch
                    checked={s.accessMode === "private"}
                    disabled={updateAccessMut.isPending}
                    onCheckedChange={checked =>
                      updateAccessMut.mutate({
                        id: s.id,
                        accessMode: checked ? "private" : "public",
                      })
                    }
                  />
                </div>
              ))}
            </CardContent>
          </Card>
        </div>

        {/* Bottom: Audit Logs & Recent GIS Request Stream */}
        <Card className="bg-card/90 border-border">
          <CardContent className="p-4">
            <Tabs defaultValue="audit">
              <div className="flex flex-wrap items-center justify-between gap-2">
              <TabsList className="bg-secondary/70 border border-border">
                <TabsTrigger value="audit" className="text-xs">
                  <ShieldCheck className="w-3.5 h-3.5 mr-1.5" />
                  后台操作审计日志 ({auditLogs?.length ?? 0})
                </TabsTrigger>
                <TabsTrigger value="requests" className="text-xs">
                  <Activity className="w-3.5 h-3.5 mr-1.5" />
                  实时 OGC 接口调用流水 ({recentRequests?.length ?? 0})
                </TabsTrigger>
              </TabsList>
              <Button
                size="sm"
                variant="ghost"
                className="text-xs text-muted-foreground"
                onClick={() => {
                  void refetchAudit();
                  void refetchRequests();
                }}
              >
                <RefreshCw className="w-3.5 h-3.5 mr-1" /> 刷新日志
              </Button>
              </div>

              <TabsContent value="audit" className="mt-3">
                <div className="overflow-x-auto rounded-lg border border-border">
                  <table className="w-full text-xs">
                    <thead className="bg-secondary/70 text-muted-foreground">
                      <tr>
                        <th className="text-left px-3 py-2">时间</th>
                        <th className="text-left px-3 py-2">操作人</th>
                        <th className="text-left px-3 py-2">动作类型</th>
                        <th className="text-left px-3 py-2">目标对象</th>
                        <th className="text-left px-3 py-2">详情</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/60">
                      {auditLogs?.map(log => (
                        <tr key={log.id} className="hover:bg-secondary/30">
                          <td className="px-3 py-2 font-mono text-[11px] text-muted-foreground whitespace-nowrap">
                            {new Date(log.createdAt).toLocaleString("zh-CN")}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">{log.actor}</td>
                          <td className="px-3 py-2">
                            <Badge variant="outline" className="font-mono text-[10px] border-sky-500/35 text-sky-300">
                              {log.action}
                            </Badge>
                          </td>
                          <td className="px-3 py-2 font-medium">{log.targetName}</td>
                          <td className="px-3 py-2 text-muted-foreground">{log.details}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </TabsContent>

              <TabsContent value="requests" className="mt-3">
                <div className="overflow-x-auto rounded-lg border border-border">
                  <table className="w-full text-xs">
                    <thead className="bg-secondary/70 text-muted-foreground">
                      <tr>
                        <th className="text-left px-3 py-2">时间</th>
                        <th className="text-left px-3 py-2">服务</th>
                        <th className="text-left px-3 py-2">协议 / 操作</th>
                        <th className="text-left px-3 py-2">状态</th>
                        <th className="text-left px-3 py-2">缓存</th>
                        <th className="text-left px-3 py-2">耗时</th>
                        <th className="text-left px-3 py-2">响应大小</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/60">
                      {recentRequests?.map(r => (
                        <tr key={r.id} className="hover:bg-secondary/30 font-mono text-[11px]">
                          <td className="px-3 py-2 text-muted-foreground whitespace-nowrap">
                            {new Date(r.createdAt).toLocaleTimeString("zh-CN")}
                          </td>
                          <td className="px-3 py-2 text-cyan-300">{r.serviceCode}</td>
                          <td className="px-3 py-2">
                            <Badge variant="outline" className="text-[10px] mr-1.5 border-border">
                              {r.protocol}
                            </Badge>
                            {r.operation}
                          </td>
                          <td
                            className={`px-3 py-2 font-semibold ${
                              r.statusCode >= 500
                                ? "text-rose-400"
                                : r.statusCode >= 400
                                  ? "text-amber-400"
                                  : "text-emerald-400"
                            }`}
                          >
                            {r.statusCode}
                          </td>
                          <td className="px-3 py-2">
                            {r.cacheHit ? (
                              <span className="text-emerald-400">HIT</span>
                            ) : (
                              <span className="text-muted-foreground">MISS</span>
                            )}
                          </td>
                          <td className="px-3 py-2">{r.latencyMs} ms</td>
                          <td className="px-3 py-2">{formatBytes(r.responseBytes)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </TabsContent>
            </Tabs>
          </CardContent>
        </Card>
      </div>

      {/* Issue New API Key Modal */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="bg-card border-border max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <KeyRound className="w-5 h-5 text-amber-400" />
              签发新 API 访问密钥
            </DialogTitle>
            <DialogDescription className="text-xs">
              为外部 WebGIS 系统、港口调度平台或 QGIS 客户端签发独立凭据
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3.5 py-2">
            <div className="space-y-1.5">
              <Label className="text-xs">密钥名称</Label>
              <Input
                value={keyName}
                onChange={e => setKeyName(e.target.value)}
                placeholder="例如：智慧航道前端大屏密钥"
                className="bg-background border-border text-xs"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">授权海图服务范围（不勾选代表全部服务）</Label>
              <div className="flex flex-wrap gap-1.5">
                {services?.map(s => {
                  const picked = selectedSvcIds.includes(s.id);
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => toggleSvcScope(s.id)}
                      className={`px-2.5 py-1 rounded-md text-xs font-mono border transition-colors ${
                        picked
                          ? "bg-sky-500/20 border-sky-400 text-sky-200"
                          : "bg-secondary/40 border-border text-muted-foreground"
                      }`}
                    >
                      {s.serviceCode}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">来源域名白名单（逗号分隔，留空不限制）</Label>
              <Input
                value={domainsStr}
                onChange={e => setDomainsStr(e.target.value)}
                placeholder="例如：localhost, *.maritime.gov.cn"
                className="bg-background border-border text-xs font-mono"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs">限流配额 (req/min)</Label>
                <Input
                  type="number"
                  min={10}
                  max={10000}
                  value={rateLimit}
                  onChange={e => setRateLimit(Number(e.target.value))}
                  className="bg-background border-border text-xs font-mono"
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">有效期 (天，0=永久)</Label>
                <Input
                  type="number"
                  min={0}
                  max={3650}
                  value={expiresDays}
                  onChange={e => setExpiresDays(Number(e.target.value))}
                  className="bg-background border-border text-xs font-mono"
                />
              </div>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button
              size="sm"
              disabled={keyName.trim().length < 2 || createKeyMut.isPending}
              onClick={() =>
                createKeyMut.mutate({
                  name: keyName.trim(),
                  serviceIds: selectedSvcIds,
                  allowedDomains: domainsStr
                    .split(",")
                    .map(s => s.trim())
                    .filter(Boolean),
                  rateLimitPerMin: rateLimit,
                  expiresInDays: expiresDays,
                })
              }
              className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold"
            >
              确认签发密钥
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
