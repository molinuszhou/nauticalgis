import { useAuth } from "@/_core/hooks/useAuth";
import { startLogin } from "@/const";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import {
  Activity,
  Code2,
  Database,
  Grid3x3,
  Layers,
  LogIn,
  LogOut,
  Map as MapIcon,
  Menu,
  Radio,
  ShieldCheck,
  X,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Link, useLocation } from "wouter";

interface NavItem {
  path: string;
  label: string;
  sublabel: string;
  icon: typeof Activity;
}

const NAV_ITEMS: NavItem[] = [
  { path: "/", label: "运行总览", sublabel: "监控与指标", icon: Activity },
  { path: "/datasets", label: "海图数据管理", sublabel: "S-100 / S-57 / GeoTIFF / MBTiles", icon: Database },
  { path: "/services", label: "服务发布与样式", sublabel: "OGC 协议与 S-52 编排", icon: Layers },
  { path: "/tiles", label: "瓦片金字塔引擎", sublabel: "切片任务与缓存", icon: Grid3x3 },
  { path: "/preview", label: "海图预览工作台", sublabel: "WebGIS 叠加与卷帘", icon: MapIcon },
  { path: "/integrate", label: "多端接入与调试", sublabel: "SDK 代码与在线测试", icon: Code2 },
  { path: "/security", label: "安全与审计日志", sublabel: "API 密钥与限流", icon: ShieldCheck },
];

function BrandMark() {
  return (
    <svg
      width="34"
      height="34"
      viewBox="0 0 36 36"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="shrink-0"
      aria-hidden="true"
    >
      <rect width="36" height="36" rx="9" fill="#0d2238" stroke="#1e446d" strokeWidth="1.2" />
      <circle cx="18" cy="18" r="11.5" stroke="#0ea5e9" strokeWidth="1.2" strokeDasharray="3 2.5" opacity="0.65" />
      <path d="M18 6.5L21.2 15.8L29.5 18L21.2 20.2L18 29.5L14.8 20.2L6.5 18L14.8 15.8L18 6.5Z" fill="#0ea5e9" fillOpacity="0.18" stroke="#22d3ee" strokeWidth="1.4" strokeLinejoin="round" />
      <circle cx="18" cy="18" r="2.6" fill="#22d3ee" />
      <path d="M18 6.5L20 14.5H16L18 6.5Z" fill="#f59e0b" />
    </svg>
  );
}

export function AppShell({
  children,
  fullBleed = false,
}: {
  children: ReactNode;
  fullBleed?: boolean;
}) {
  const [location] = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [localLoginOpen, setLocalLoginOpen] = useState(false);
  const [loginUsername, setLoginUsername] = useState("admin");
  const [loginPassword, setLoginPassword] = useState("");
  const [loginSubmitting, setLoginSubmitting] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const { user, loading: authLoading, logout } = useAuth();
  const utils = trpc.useUtils();
  const {
    data: status,
    isError: statusError,
  } = trpc.dashboard.status.useQuery(undefined, {
    refetchInterval: 30_000,
    retry: 1,
  });

  useEffect(() => {
    if (!mobileOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobileOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mobileOpen]);

  useEffect(() => {
    const onOpenLocalLogin = () => {
      setLoginError(null);
      setLoginPassword("");
      setLocalLoginOpen(true);
    };
    window.addEventListener("chartpub:open-local-login", onOpenLocalLogin);
    return () => window.removeEventListener("chartpub:open-local-login", onOpenLocalLogin);
  }, []);

  const handleLocalLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    setLoginSubmitting(true);
    try {
      const resp = await fetch("/api/auth/local-login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ username: loginUsername.trim(), password: loginPassword }),
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        setLoginError(data.error || "登录失败，请检查账号密码");
        return;
      }
      await utils.auth.me.invalidate();
      setLocalLoginOpen(false);
      setLoginPassword("");
      toast.success("管理员登录成功");
    } catch {
      setLoginError("网络请求失败，请检查服务连通性");
    } finally {
      setLoginSubmitting(false);
    }
  };

  const handleLogin = () => {
    try {
      startLogin();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "未配置平台 OAuth 登录");
    }
  };

  const handleLogout = async () => {
    try {
      await logout();
      toast.success("已退出管理员会话");
    } catch {
      toast.error("退出登录失败，请重试");
    }
  };

  const activeNav = NAV_ITEMS.find(n => n.path === location) ?? NAV_ITEMS[0];
  const engineHealthy = !statusError && (status ? status.dbReady : true);
  const isAdmin = user?.role === "admin";

  return (
    <div className="min-h-screen flex bg-background text-foreground">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col w-64 shrink-0 border-r border-sidebar-border bg-sidebar/95 backdrop-blur">
        <div className="h-16 px-4 flex items-center gap-3 border-b border-sidebar-border">
          <BrandMark />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="font-bold text-sm tracking-tight text-foreground">
                ChartPub 海图云枢
              </span>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 border border-sky-500/30">
                PRO
              </span>
            </div>
            <p className="text-[11px] text-muted-foreground truncate">
              IHO S-100 / S-57 WebGIS 平台
            </p>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto" aria-label="主导航">
          {NAV_ITEMS.map(item => {
            const Icon = item.icon;
            const active = location === item.path;
            return (
              <Link
                key={item.path}
                href={item.path}
                className={cn(
                  "group flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all border",
                  active
                    ? "bg-sky-500/15 border-sky-500/40 text-sky-100 shadow-[inset_0_0_20px_rgba(14,165,233,0.12)]"
                    : "border-transparent text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-foreground"
                )}
              >
                <Icon
                  className={cn(
                    "w-4 h-4 shrink-0 transition-colors",
                    active ? "text-cyan-400" : "text-muted-foreground group-hover:text-sky-300"
                  )}
                />
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium leading-tight">{item.label}</div>
                  <div className="text-[11px] text-muted-foreground truncate mt-0.5">
                    {item.sublabel}
                  </div>
                </div>
              </Link>
            );
          })}
        </nav>

        <div className="p-3 border-t border-sidebar-border">
          <div className="rounded-lg bg-secondary/60 border border-border p-3 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground flex items-center gap-1.5">
                <span
                  className={cn(
                    "w-2 h-2 rounded-full",
                    engineHealthy ? "bg-emerald-400 animate-pulse" : "bg-rose-400"
                  )}
                />
                OGC 引擎状态
              </span>
              <span
                className={cn(
                  "font-mono text-[11px]",
                  engineHealthy ? "text-emerald-400" : "text-rose-400"
                )}
              >
                {engineHealthy ? "ONLINE" : "DEGRADED"}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2 pt-1 border-t border-border/60 text-[11px]">
              <div>
                <div className="text-muted-foreground">运行服务</div>
                <div className="font-mono font-semibold text-foreground tabular-nums">
                  {status ? status.runningServiceCount : "—"}
                </div>
              </div>
              <div>
                <div className="text-muted-foreground">活跃切片</div>
                <div className="font-mono font-semibold text-cyan-300 tabular-nums">
                  {status ? status.activeJobCount : "—"}
                </div>
              </div>
            </div>
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex" role="dialog" aria-modal="true" aria-label="导航菜单">
          <div
            className="fixed inset-0 bg-black/70 backdrop-blur-xs"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative z-10 w-68 max-w-[82vw] bg-sidebar border-r border-sidebar-border flex flex-col">
            <div className="h-14 px-4 flex items-center justify-between border-b border-sidebar-border">
              <div className="flex items-center gap-2.5">
                <BrandMark />
                <span className="font-bold text-sm">ChartPub 海图云枢</span>
              </div>
              <button
                type="button"
                aria-label="关闭导航菜单"
                onClick={() => setMobileOpen(false)}
                className="p-1.5 rounded-md text-muted-foreground hover:text-foreground"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              {NAV_ITEMS.map(item => {
                const Icon = item.icon;
                const active = location === item.path;
                return (
                  <Link
                    key={item.path}
                    href={item.path}
                    onClick={() => setMobileOpen(false)}
                    className={cn(
                      "flex items-center gap-3 px-3 py-2.5 rounded-lg border",
                      active
                        ? "bg-sky-500/15 border-sky-500/40 text-sky-100"
                        : "border-transparent text-sidebar-foreground/80 hover:bg-sidebar-accent"
                    )}
                  >
                    <Icon className={cn("w-4 h-4", active ? "text-cyan-400" : "text-muted-foreground")} />
                    <span className="text-sm font-medium">{item.label}</span>
                  </Link>
                );
              })}
            </nav>
            <div className="p-3 border-t border-sidebar-border">
              {user ? (
                <button
                  type="button"
                  onClick={() => {
                    setMobileOpen(false);
                    void handleLogout();
                  }}
                  className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-md text-xs border border-border hover:bg-secondary"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  退出登录 ({user.name || user.email || "已登录"})
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setMobileOpen(false);
                    handleLogin();
                  }}
                  className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-md text-xs font-medium bg-sky-500/20 text-sky-200 border border-sky-500/40"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  管理员登录
                </button>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-14 shrink-0 border-b border-border bg-card/75 backdrop-blur px-4 lg:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              aria-label="打开导航菜单"
              onClick={() => setMobileOpen(true)}
              className="lg:hidden p-1.5 rounded-md border border-border text-muted-foreground hover:text-foreground"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <h1 className="text-sm lg:text-base font-semibold tracking-tight truncate">
                {activeNav.label}
              </h1>
            </div>
            <span className="hidden md:inline-flex items-center gap-1.5 text-[11px] font-mono px-2 py-0.5 rounded-full bg-secondary border border-border text-muted-foreground">
              <Radio className="w-3 h-3 text-cyan-400" />
              WMS 1.3.0 · WMTS 1.0.0 · XYZ/TMS · WFS 2.0 · TileJSON
            </span>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {location !== "/preview" && (
              <Link
                href="/preview"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium bg-sky-500/15 text-sky-300 border border-sky-500/35 hover:bg-sky-500/25 transition-colors"
              >
                <MapIcon className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">打开预览工作台</span>
              </Link>
            )}

            <div className="flex items-center gap-2 pl-2 border-l border-border">
              {authLoading ? (
                <span className="text-xs text-muted-foreground">鉴权中...</span>
              ) : user ? (
                <>
                  <div className="hidden sm:flex items-center gap-2">
                    <div className="w-7 h-7 rounded-full bg-sky-500/20 border border-sky-400/40 flex items-center justify-center text-xs font-semibold text-sky-300">
                      {(user.name || user.email || "U").slice(0, 1).toUpperCase()}
                    </div>
                    <div className="text-xs leading-tight">
                      <div className="font-medium text-foreground max-w-[120px] truncate">
                        {user.name || user.email || "运维账号"}
                      </div>
                      <div className="text-[10px] font-mono text-cyan-300">
                        {isAdmin ? "ADMIN · 读写权限" : "VIEWER · 只读"}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleLogout()}
                    title="退出登录"
                    aria-label="退出登录"
                    className="p-1.5 rounded-md border border-border text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={handleLogin}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium bg-secondary hover:bg-secondary/80 text-foreground border border-border transition-colors"
                >
                  <LogIn className="w-3.5 h-3.5 text-cyan-400" />
                  <span>管理员登录</span>
                </button>
              )}
            </div>
          </div>
        </header>

        <main
          className={cn(
            "flex-1 min-h-0",
            fullBleed ? "flex flex-col overflow-hidden" : "overflow-y-auto p-4 lg:p-6"
          )}
        >
          {children}
        </main>
      </div>

      {localLoginOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="w-full max-w-sm rounded-xl border border-border bg-card p-6 shadow-2xl">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <BrandMark />
                <div>
                  <h2 className="text-sm font-semibold text-foreground">管理员登录</h2>
                  <p className="text-[11px] text-muted-foreground">ChartPub 自托管控制台</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setLocalLoginOpen(false)}
                className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-secondary"
                aria-label="关闭登录窗口"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={e => void handleLocalLoginSubmit(e)} className="space-y-3.5">
              <div>
                <label className="block text-xs text-muted-foreground mb-1">管理员账号</label>
                <input
                  type="text"
                  required
                  autoComplete="username"
                  value={loginUsername}
                  onChange={e => setLoginUsername(e.target.value)}
                  className="w-full px-3 py-2 rounded-md text-sm bg-background border border-border text-foreground focus:outline-none focus:ring-2 focus:ring-sky-500/50"
                  placeholder="admin"
                />
              </div>
              <div>
                <label className="block text-xs text-muted-foreground mb-1">密码</label>
                <input
                  type="password"
                  required
                  autoComplete="current-password"
                  value={loginPassword}
                  onChange={e => setLoginPassword(e.target.value)}
                  className="w-full px-3 py-2 rounded-md text-sm bg-background border border-border text-foreground focus:outline-none focus:ring-2 focus:ring-sky-500/50"
                  placeholder="请输入管理员密码"
                />
              </div>
              {loginError && (
                <div className="text-xs text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-md px-3 py-2">
                  {loginError}
                </div>
              )}
              <button
                type="submit"
                disabled={loginSubmitting}
                className="w-full py-2 px-4 rounded-md text-sm font-medium bg-sky-500 hover:bg-sky-400 disabled:opacity-60 text-slate-950 transition-colors"
              >
                {loginSubmitting ? "正在验证..." : "登录控制台"}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
