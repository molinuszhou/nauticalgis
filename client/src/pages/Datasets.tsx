import { useAuth } from "@/_core/hooks/useAuth";
import { startLogin } from "@/const";
import { AppShell } from "@/components/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { trpc } from "@/lib/trpc";
import { formatBytes, SCALE_BAND_LABELS, type ScaleBand } from "@shared/nautical";
import {
  AlertTriangle,
  Database,
  Download,
  Edit3,
  FileUp,
  GitBranch,
  Globe,
  Layers,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Rocket,
  Search,
  Trash2,
  UploadCloud,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useLocation } from "wouter";

const FORMAT_COLORS: Record<string, string> = {
  "S-57": "bg-sky-500/15 text-sky-300 border-sky-500/35",
  "S-100": "bg-cyan-500/15 text-cyan-200 border-cyan-400/45",
  "S-101": "bg-cyan-500/15 text-cyan-200 border-cyan-400/45",
  "S-102": "bg-blue-500/15 text-blue-200 border-blue-400/45",
  "S-104": "bg-indigo-500/15 text-indigo-200 border-indigo-400/45",
  "S-111": "bg-teal-500/15 text-teal-200 border-teal-400/45",
  "S-122": "bg-emerald-500/15 text-emerald-200 border-emerald-400/45",
  "S-124": "bg-amber-500/15 text-amber-200 border-amber-400/45",
  GeoTIFF: "bg-amber-500/15 text-amber-300 border-amber-500/35",
  MBTiles: "bg-purple-500/15 text-purple-300 border-purple-500/35",
  GeoJSON: "bg-emerald-500/15 text-emerald-300 border-emerald-500/35",
};

function downloadSampleS124Gml() {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<S124:Dataset xmlns:S124="http://www.iho.int/S124/1.0" xmlns:gml="http://www.opengis.net/gml/3.2" xmlns:S100="http://www.iho.int/s100gml/5.0">
  <DatasetIdentificationInformation>
    <productSpecification>INT.IHO.S-124.1.0</productSpecification>
    <datasetFileIdentifier>124CN00DEMO01</datasetFileIdentifier>
    <datasetTitle>东海示例航行警告 S-124 GML</datasetTitle>
    <datasetReferenceDate>2026-12-09</datasetReferenceDate>
    <datasetEdition>1</datasetEdition>
    <datasetProducer>中国海事局 MSI</datasetProducer>
  </DatasetIdentificationInformation>
  <gml:boundedBy>
    <gml:Envelope srsName="EPSG:4326">
      <gml:lowerCorner>30.70 121.85</gml:lowerCorner>
      <gml:upperCorner>31.35 122.55</gml:upperCorner>
    </gml:Envelope>
  </gml:boundedBy>
  <member>
    <S124:NavigationalWarningFeaturePart gml:id="NW_DEMO_1">
      <featureName>沪航警 099/26 · 航道疏浚施工警戒区</featureName>
      <warningType>Dredging Operations</warningType>
      <information>耙吸挖泥船在北槽航道施工，请船舶减速慢行并注意避让。</information>
      <geometry>
        <gml:Polygon srsName="EPSG:4326">
          <gml:exterior>
            <gml:LinearRing>
              <gml:posList>31.08 122.05 31.08 122.28 31.22 122.28 31.22 122.05 31.08 122.05</gml:posList>
            </gml:LinearRing>
          </gml:exterior>
        </gml:Polygon>
      </geometry>
    </S124:NavigationalWarningFeaturePart>
  </member>
  <member>
    <S124:NavigationalWarningFeaturePart gml:id="NW_DEMO_2">
      <featureName>航行警告：暗礁水深实测 5.8m</featureName>
      <warningType>Shoal Reported</warningType>
      <geometry>
        <gml:Point srsName="EPSG:4326">
          <gml:pos>30.92 122.34</gml:pos>
        </gml:Point>
      </geometry>
    </S124:NavigationalWarningFeaturePart>
  </member>
</S124:Dataset>`;
  const blob = new Blob([xml], { type: "application/gml+xml" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "124CN00DEMO01_warnings.gml";
  a.click();
  URL.revokeObjectURL(url);
}

function downloadSampleGeoJson() {
  const sample = {
    type: "FeatureCollection",
    name: "CN408801_QINGDAO_APPROACH",
    features: [
      {
        type: "Feature",
        properties: { OBJL: "DEPARE", OBJNAM: "胶州湾深水区", DRVAL1: 18, DRVAL2: 35 },
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [120.15, 35.85],
              [120.65, 35.85],
              [120.65, 36.2],
              [120.15, 36.2],
              [120.15, 35.85],
            ],
          ],
        },
      },
      {
        type: "Feature",
        properties: { OBJL: "FAIRWY", OBJNAM: "青岛港前湾深水主航道", DRVAL1: 20.5 },
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [120.28, 36.02],
              [120.55, 35.94],
              [120.54, 35.91],
              [120.27, 35.99],
              [120.28, 36.02],
            ],
          ],
        },
      },
      {
        type: "Feature",
        properties: { OBJL: "LIGHTS", OBJNAM: "团岛灯塔", LITCHR: "Fl(2) 10s 19M", COLOUR: "white" },
        geometry: { type: "Point", coordinates: [120.292, 36.046] },
      },
      {
        type: "Feature",
        properties: { OBJL: "SOUNDG", VALSOU: 21.4 },
        geometry: { type: "Point", coordinates: [120.42, 35.96] },
      },
      {
        type: "Feature",
        properties: { OBJL: "SOUNDG", VALSOU: 7.8 },
        geometry: { type: "Point", coordinates: [120.23, 36.08] },
      },
    ],
  };
  const blob = new Blob([JSON.stringify(sample, null, 2)], { type: "application/geo+json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "CN408801_qingdao_chart.geojson";
  a.click();
  URL.revokeObjectURL(url);
}

export default function Datasets() {
  const [, setLocation] = useLocation();
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const [search, setSearch] = useState("");
  const [formatFilter, setFormatFilter] = useState("all");
  const [scaleFilter, setScaleFilter] = useState("all");

  // Upload state
  const [uploadOpen, setUploadOpen] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadCode, setUploadCode] = useState("");
  const [uploadName, setUploadName] = useState("");
  const [uploadAgency, setUploadAgency] = useState("中国海事局 (CNMSA)");
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const xhrRef = useRef<XMLHttpRequest | null>(null);

  useEffect(() => {
    return () => {
      xhrRef.current?.abort();
    };
  }, []);

  // Detail/Edit state
  const [detailId, setDetailId] = useState<number | null>(null);
  const [editName, setEditName] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [editScaleBand, setEditScaleBand] = useState<ScaleBand>("approach");
  const [editCompScale, setEditCompScale] = useState(50000);
  const [editAgency, setEditAgency] = useState("");
  const [editMinZ, setEditMinZ] = useState(6);
  const [editMaxZ, setEditMaxZ] = useState(16);
  const [versionNote, setVersionNote] = useState("");

  // Publish modal state
  const [publishDs, setPublishDs] = useState<{ id: number; code: string; name: string; minZoom: number; maxZoom: number } | null>(null);
  const [pubSlug, setPubSlug] = useState("");
  const [pubTitle, setPubTitle] = useState("");
  const [pubAccess, setPubAccess] = useState<"public" | "private">("public");
  const [pubPalette, setPubPalette] = useState<"day" | "dusk" | "night">("day");
  const [pubSafety, setPubSafety] = useState(10);

  const utils = trpc.useUtils();
  const { data: datasets, isLoading, isError, error, refetch } = trpc.datasets.list.useQuery({
    search,
    format: formatFilter,
    scaleBand: scaleFilter,
  });

  const { data: detailData } = trpc.datasets.getById.useQuery(
    { id: detailId ?? 0 },
    { enabled: detailId !== null }
  );

  const updateMetaMut = trpc.datasets.updateMetadata.useMutation({
    onSuccess: () => {
      toast.success("海图元数据已更新");
      void utils.datasets.list.invalidate();
      if (detailId) void utils.datasets.getById.invalidate({ id: detailId });
    },
    onError: e => toast.error(e.message),
  });

  const bumpVerMut = trpc.datasets.bumpVersion.useMutation({
    onSuccess: res => {
      toast.success(`已发布海图新版本 v${res.version}`);
      setVersionNote("");
      void utils.datasets.list.invalidate();
      if (detailId) void utils.datasets.getById.invalidate({ id: detailId });
    },
    onError: e => toast.error(e.message),
  });

  const deleteMut = trpc.datasets.delete.useMutation({
    onSuccess: () => {
      toast.success("海图数据集已删除");
      void utils.datasets.list.invalidate();
      void utils.services.list.invalidate();
    },
    onError: e => toast.error(e.message),
  });

  const publishMut = trpc.services.publish.useMutation({
    onSuccess: res => {
      toast.success(`WebGIS 服务 "${res.serviceCode}" 发布成功！`);
      setPublishDs(null);
      void utils.datasets.list.invalidate();
      void utils.services.list.invalidate();
      setLocation("/services");
    },
    onError: e => toast.error(e.message),
  });

  const handleUploadSubmit = async () => {
    if (!selectedFile) {
      toast.error("请选择需要上传的海图文件");
      return;
    }
    if (selectedFile.size > 50 * 1024 * 1024) {
      toast.error("文件大小超过 50 MB 上限，请压缩或裁剪后再上传");
      return;
    }
    setUploading(true);
    setUploadProgress(0);
    try {
      const form = new FormData();
      form.append("file", selectedFile);
      if (uploadCode.trim()) form.append("code", uploadCode.trim());
      if (uploadName.trim()) form.append("name", uploadName.trim());
      if (uploadAgency.trim()) form.append("agency", uploadAgency.trim());

      const json = await new Promise<{
        dataset?: { code: string; name: string; featureCount: number };
        parsedNotes?: string[];
        error?: string;
      }>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhrRef.current = xhr;
        xhr.open("POST", "/api/datasets/upload");
        xhr.withCredentials = true;
        xhr.upload.onprogress = evt => {
          if (evt.lengthComputable && evt.total > 0) {
            setUploadProgress(Math.min(99, Math.round((evt.loaded / evt.total) * 100)));
          }
        };
        xhr.onload = () => {
          xhrRef.current = null;
          let parsed: { dataset?: { code: string; name: string; featureCount: number }; parsedNotes?: string[]; error?: string } = {};
          try {
            parsed = JSON.parse(xhr.responseText || "{}");
          } catch {
            parsed = { error: `上传失败 (HTTP ${xhr.status})` };
          }
          if (xhr.status >= 200 && xhr.status < 300) {
            setUploadProgress(100);
            resolve(parsed);
          } else if (xhr.status === 401 || xhr.status === 403) {
            reject(new Error(parsed.error || "仅已登录的管理员可执行数据上传入库，请先登录管理员账号"));
          } else if (xhr.status === 413) {
            reject(new Error(parsed.error || "上传文件超过 50 MB 上限"));
          } else {
            reject(new Error(parsed.error || `上传解析失败 (HTTP ${xhr.status})`));
          }
        };
        xhr.onerror = () => {
          xhrRef.current = null;
          reject(new Error("网络异常，海图文件上传中断"));
        };
        xhr.onabort = () => {
          xhrRef.current = null;
          reject(new Error("已取消文件上传"));
        };
        xhr.send(form);
      });
      toast.success(
        `入库成功：${json.dataset?.code}（解析 ${json.dataset?.featureCount ?? 0} 个物标要素）`,
        { description: json.parsedNotes?.join("；") }
      );
      setUploadOpen(false);
      setSelectedFile(null);
      setUploadCode("");
      setUploadName("");
      setUploadProgress(0);
      void utils.datasets.list.invalidate();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "上传解析失败");
    } finally {
      setUploading(false);
      xhrRef.current = null;
    }
  };

  const openDetail = (ds: NonNullable<typeof datasets>[number]) => {
    setDetailId(ds.id);
    setEditName(ds.name);
    setEditDesc(ds.description ?? "");
    setEditScaleBand(ds.scaleBand);
    setEditCompScale(ds.compilationScale);
    setEditAgency(ds.agency);
    setEditMinZ(ds.minZoom);
    setEditMaxZ(ds.maxZoom);
  };

  const openPublish = (ds: NonNullable<typeof datasets>[number]) => {
    setPublishDs({
      id: ds.id,
      code: ds.code,
      name: ds.name,
      minZoom: ds.minZoom,
      maxZoom: ds.maxZoom,
    });
    const slug = ds.code.toLowerCase().replace(/[^a-z0-9]/g, "") + "-chart";
    setPubSlug(slug);
    setPubTitle(`${ds.name} WebGIS 服务`);
    setPubAccess("public");
    setPubPalette("day");
    setPubSafety(10);
  };

  return (
    <AppShell>
      <div className="space-y-5 max-w-[1600px] mx-auto">
        {!isAdmin && (
          <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-amber-200 flex items-center gap-2">
              <Lock className="w-3.5 h-3.5 shrink-0" />
              当前处于只读浏览模式。上传入库、编辑元数据、发布服务与删除数据集需要管理员权限。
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
        {/* Toolbar */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 flex-1">
            <div className="relative flex-1 min-w-[220px] max-w-sm">
              <Search className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
              <Input
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="检索图幅号 (如 CN402101)、名称或水域..."
                className="pl-9 bg-card border-border text-sm"
              />
            </div>

            <Select value={formatFilter} onValueChange={setFormatFilter}>
              <SelectTrigger className="w-44 bg-card border-border text-xs">
                <SelectValue placeholder="数据格式" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部格式</SelectItem>
                <SelectItem value="S-100-ALL">全部 IHO S-100 系列</SelectItem>
                <SelectItem value="S-101">S-101 电子海图</SelectItem>
                <SelectItem value="S-102">S-102 水深格网 (HDF5)</SelectItem>
                <SelectItem value="S-104">S-104 水位潮汐 (HDF5)</SelectItem>
                <SelectItem value="S-111">S-111 表层海流 (HDF5)</SelectItem>
                <SelectItem value="S-122">S-122 海洋保护区 (GML)</SelectItem>
                <SelectItem value="S-124">S-124 航行警告 (GML)</SelectItem>
                <SelectItem value="S-57">S-57 ENC</SelectItem>
                <SelectItem value="GeoTIFF">GeoTIFF</SelectItem>
                <SelectItem value="MBTiles">MBTiles</SelectItem>
                <SelectItem value="GeoJSON">GeoJSON</SelectItem>
              </SelectContent>
            </Select>

            <Select value={scaleFilter} onValueChange={setScaleFilter}>
              <SelectTrigger className="w-44 bg-card border-border text-xs">
                <SelectValue placeholder="IHO 比例尺分组" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部比例尺分组</SelectItem>
                {Object.entries(SCALE_BAND_LABELS).map(([k, v]) => (
                  <SelectItem key={k} value={k}>
                    {v.zh}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={downloadSampleS124Gml}
              className="border-border text-xs"
            >
              <Download className="w-3.5 h-3.5 mr-1.5 text-cyan-400" />
              示例 S-124 GML
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={downloadSampleGeoJson}
              className="border-border text-xs"
            >
              <Download className="w-3.5 h-3.5 mr-1.5 text-emerald-400" />
              示例 GeoJSON
            </Button>
            <Button
              size="sm"
              onClick={() => setUploadOpen(true)}
              className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold"
            >
              <FileUp className="w-4 h-4 mr-1.5" />
              上传海图数据入库
            </Button>
          </div>
        </div>

        {/* Dataset Cards List */}
        {isError ? (
          <Card className="bg-card border-rose-500/40">
            <CardContent className="py-12 text-center space-y-3">
              <AlertTriangle className="w-8 h-8 text-rose-400 mx-auto" />
              <p className="text-sm font-medium">海图数据集加载失败</p>
              <p className="text-xs text-muted-foreground">{error?.message}</p>
              <Button size="sm" variant="outline" onClick={() => void refetch()}>
                <RefreshCw className="w-3.5 h-3.5 mr-1.5" /> 重新加载
              </Button>
            </CardContent>
          </Card>
        ) : isLoading ? (
          <div className="py-20 flex justify-center">
            <Loader2 className="w-6 h-6 animate-spin text-sky-400" />
          </div>
        ) : !datasets || datasets.length === 0 ? (
          <Card className="bg-card border-border border-dashed">
            <CardContent className="py-16 text-center space-y-3">
              <Database className="w-10 h-10 text-muted-foreground mx-auto opacity-50" />
              <p className="text-sm text-muted-foreground">未找到匹配的海图数据集</p>
              <Button size="sm" onClick={() => setUploadOpen(true)}>
                <Plus className="w-4 h-4 mr-1" /> 上传第一份海图
              </Button>
            </CardContent>
          </Card>
        ) : (
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {datasets.map(ds => {
              const band = SCALE_BAND_LABELS[ds.scaleBand];
              const layerEntries = Object.entries(ds.layerSummary || {});
              return (
                <Card
                  key={ds.id}
                  className="bg-card/90 border-border hover:border-sky-500/45 transition-all"
                >
                  <CardContent className="p-5 space-y-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-secondary border border-border text-cyan-300">
                            {ds.code}
                          </span>
                          <Badge className={`text-[11px] border ${FORMAT_COLORS[ds.format] ?? ""}`}>
                            {ds.format}
                          </Badge>
                          <Badge variant="outline" className="text-[11px] font-mono border-border text-muted-foreground">
                            v{ds.version} (Ed.{ds.edition}/Upd.{ds.updateNumber})
                          </Badge>
                          {ds.s100Meta && (
                            <Badge
                              variant="outline"
                              className="text-[10px] font-mono border-cyan-500/40 text-cyan-300 bg-cyan-500/10"
                            >
                              IHO S-100 · {ds.s100Meta.encoding}
                            </Badge>
                          )}
                        </div>
                        <h3 className="text-base font-semibold tracking-tight text-foreground truncate">
                          {ds.name}
                        </h3>
                        <p className="text-xs text-muted-foreground line-clamp-2">
                          {ds.description || "无描述"}
                        </p>
                      </div>
                    </div>

                    {/* Spatial & Scale Specs Grid */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 rounded-lg bg-secondary/45 border border-border/70 p-3 text-xs">
                      <div>
                        <div className="text-[10px] text-muted-foreground">IHO 比例尺分组</div>
                        <div className="font-medium mt-0.5 truncate">{band?.zh ?? ds.scaleBand}</div>
                        <div className="text-[10px] font-mono text-sky-300">
                          1:{ds.compilationScale.toLocaleString()}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-muted-foreground">坐标系 / 缩放层级</div>
                        <div className="font-mono mt-0.5">{ds.crs}</div>
                        <div className="text-[10px] font-mono text-muted-foreground">
                          Z{ds.minZoom} – Z{ds.maxZoom}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-muted-foreground">空间范围 (WGS84)</div>
                        <div className="font-mono text-[11px] mt-0.5 tabular-nums">
                          {ds.bboxMinLon.toFixed(2)}°E–{ds.bboxMaxLon.toFixed(2)}°E
                        </div>
                        <div className="font-mono text-[11px] text-muted-foreground tabular-nums">
                          {ds.bboxMinLat.toFixed(2)}°N–{ds.bboxMaxLat.toFixed(2)}°N
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-muted-foreground">物标要素 / 体积</div>
                        <div className="font-mono mt-0.5 font-semibold text-cyan-300">
                          {ds.featureCount} 要素
                        </div>
                        <div className="text-[10px] font-mono text-muted-foreground">
                          {formatBytes(Number(ds.fileSizeBytes || 0))}
                        </div>
                      </div>
                    </div>

                    {/* S-57 Layers & Published Services */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {layerEntries.slice(0, 7).map(([layer, cnt]) => (
                          <span
                            key={layer}
                            className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-background border border-border text-muted-foreground"
                          >
                            {layer}:{cnt}
                          </span>
                        ))}
                        {layerEntries.length > 7 && (
                          <span className="text-[10px] text-muted-foreground">
                            +{layerEntries.length - 7}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 text-xs">
                        {ds.publishedServices.length > 0 ? (
                          ds.publishedServices.map(s => (
                            <Badge
                              key={s.id}
                              className="bg-emerald-500/15 text-emerald-300 border-emerald-500/35 font-mono text-[10px]"
                            >
                              <Globe className="w-2.5 h-2.5 mr-1" />
                              {s.serviceCode}
                            </Badge>
                          ))
                        ) : (
                          <Badge variant="outline" className="text-[10px] text-muted-foreground border-border">
                            未发布服务
                          </Badge>
                        )}
                      </div>
                    </div>

                    {/* Actions */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border/70">
                      <span className="text-[11px] text-muted-foreground truncate">
                        数据源：{ds.agency}
                      </span>
                      <div className="flex items-center gap-2">
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => openDetail(ds)}
                          className="h-7 text-xs border-border"
                        >
                          <Edit3 className="w-3.5 h-3.5 mr-1" />
                          元数据 / 版本
                        </Button>
                        <Button
                          size="sm"
                          onClick={() => openPublish(ds)}
                          className="h-7 text-xs bg-sky-500/20 text-sky-200 border border-sky-500/40 hover:bg-sky-500/30"
                        >
                          <Rocket className="w-3.5 h-3.5 mr-1" />
                          发布服务
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            if (window.confirm(`确定删除海图数据集「${ds.name}」及其关联的发布服务吗？`)) {
                              deleteMut.mutate({ id: ds.id });
                            }
                          }}
                          className="h-7 px-2 text-xs text-destructive hover:text-destructive hover:bg-destructive/10"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </div>

      {/* Upload Dataset Dialog */}
      <Dialog
        open={uploadOpen}
        onOpenChange={open => {
          if (!open && uploading) {
            xhrRef.current?.abort();
          }
          setUploadOpen(open);
        }}
      >
        <DialogContent className="bg-card border-border max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <UploadCloud className="w-5 h-5 text-sky-400" />
              多源海图数据上传与自动解析
            </DialogTitle>
            <DialogDescription className="text-xs">
              支持 IHO S-100 交换集 (.zip 含 CATALOG.XML)、S-101 (.000/.s101)、S-102/S-104/S-111 HDF5 (.h5)、S-122/S-124 GML (.gml/.xml) 以及 S-57、GeoTIFF、MBTiles、GeoJSON。
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div
              onClick={() => fileInputRef.current?.click()}
              className="rounded-xl border-2 border-dashed border-sky-500/40 bg-secondary/40 hover:bg-secondary/70 transition-colors p-6 text-center cursor-pointer space-y-2"
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".000,.s57,.s101,.enc,.h5,.hdf5,.gml,.xml,.zip,.tif,.tiff,.mbtiles,.geojson,.json"
                className="hidden"
                onChange={e => {
                  const file = e.target.files?.[0] ?? null;
                  if (file && file.size > 50 * 1024 * 1024) {
                    toast.error("单文件不能超过 50 MB，请重新选择");
                    e.target.value = "";
                    return;
                  }
                  setSelectedFile(file);
                  if (file && !uploadName) {
                    setUploadName(file.name.replace(/\.[^.]+$/, ""));
                  }
                }}
              />
              <FileUp className="w-8 h-8 text-sky-400 mx-auto" />
              {selectedFile ? (
                <div>
                  <p className="text-sm font-semibold text-foreground">{selectedFile.name}</p>
                  <p className="text-xs font-mono text-cyan-300 mt-0.5">
                    {formatBytes(selectedFile.size)} · 点击可重新选择
                  </p>
                </div>
              ) : (
                <div>
                  <p className="text-sm font-medium text-foreground">点击选择海图源文件</p>
                  <p className="text-xs text-muted-foreground mt-0.5">
                    单文件最大支持 50MB，自动识别 S-100 (HDF5/GML/S-101/ZIP) / S-57 / GeoTIFF / MBTiles / GeoJSON
                  </p>
                </div>
              )}
            </div>

            {uploading && (
              <div className="space-y-1.5">
                <div className="flex justify-between text-[11px] font-mono text-muted-foreground">
                  <span>{uploadProgress < 99 ? "正在上传源文件..." : "服务端正在解析与空间入库..."}</span>
                  <span className="text-cyan-300">{uploadProgress}%</span>
                </div>
                <div className="h-1.5 rounded-full bg-secondary overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-sky-500 to-cyan-400 transition-all"
                    style={{ width: `${uploadProgress}%` }}
                  />
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs">自定义图幅号 (可选)</Label>
                <Input
                  value={uploadCode}
                  onChange={e => setUploadCode(e.target.value)}
                  placeholder="留空自动提取，如 CN408801"
                  className="bg-background border-border text-xs font-mono"
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">测绘/发布机构</Label>
                <Input
                  value={uploadAgency}
                  onChange={e => setUploadAgency(e.target.value)}
                  className="bg-background border-border text-xs"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">海图数据集名称 (可选)</Label>
              <Input
                value={uploadName}
                onChange={e => setUploadName(e.target.value)}
                placeholder="例如：青岛港前湾深水航道电子海图"
                className="bg-background border-border text-xs"
              />
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setUploadOpen(false)}>
              取消
            </Button>
            <Button
              size="sm"
              disabled={!selectedFile || uploading}
              onClick={() => void handleUploadSubmit()}
              className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold"
            >
              {uploading ? (
                <>
                  <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />
                  正在解析入库...
                </>
              ) : (
                "解析并入库"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dataset Metadata, Version & Features Detail Dialog */}
      <Dialog open={detailId !== null} onOpenChange={open => !open && setDetailId(null)}>
        <DialogContent className="bg-card border-border max-w-2xl max-h-[88vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Layers className="w-5 h-5 text-cyan-400" />
              海图元数据、版本管理与物标明细
            </DialogTitle>
            <DialogDescription className="text-xs font-mono">
              {detailData?.dataset.code} · {detailData?.dataset.format} · v{detailData?.dataset.version}
            </DialogDescription>
          </DialogHeader>

          {detailData && (
            <div className="space-y-5 py-2">
              {/* Metadata Form */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5 sm:col-span-2">
                  <Label className="text-xs">数据集名称</Label>
                  <Input
                    value={editName}
                    onChange={e => setEditName(e.target.value)}
                    className="bg-background border-border text-xs"
                  />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label className="text-xs">描述说明</Label>
                  <Textarea
                    value={editDesc}
                    onChange={e => setEditDesc(e.target.value)}
                    rows={2}
                    className="bg-background border-border text-xs"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs">IHO 比例尺分组</Label>
                  <Select value={editScaleBand} onValueChange={v => setEditScaleBand(v as ScaleBand)}>
                    <SelectTrigger className="bg-background border-border text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(SCALE_BAND_LABELS).map(([k, v]) => (
                        <SelectItem key={k} value={k}>
                          {v.zh}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs">编图比例尺分母 (1:N)</Label>
                  <Input
                    type="number"
                    value={editCompScale}
                    onChange={e => setEditCompScale(Number(e.target.value))}
                    className="bg-background border-border text-xs font-mono"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs">推荐最小 / 最大层级</Label>
                  <div className="flex items-center gap-2">
                    <Input
                      type="number"
                      min={0}
                      max={18}
                      value={editMinZ}
                      onChange={e => setEditMinZ(Number(e.target.value))}
                      className="bg-background border-border text-xs font-mono"
                    />
                    <span className="text-xs text-muted-foreground">至</span>
                    <Input
                      type="number"
                      min={0}
                      max={18}
                      value={editMaxZ}
                      onChange={e => setEditMaxZ(Number(e.target.value))}
                      className="bg-background border-border text-xs font-mono"
                    />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs">测绘/维护机构</Label>
                  <Input
                    value={editAgency}
                    onChange={e => setEditAgency(e.target.value)}
                    className="bg-background border-border text-xs"
                  />
                </div>
              </div>

              <div className="flex justify-end">
                <Button
                  size="sm"
                  disabled={updateMetaMut.isPending}
                  onClick={() => {
                    if (editMinZ > editMaxZ) {
                      toast.error("最小推荐层级不能大于最大推荐层级");
                      return;
                    }
                    updateMetaMut.mutate({
                      id: detailData.dataset.id,
                      name: editName,
                      description: editDesc,
                      scaleBand: editScaleBand,
                      compilationScale: editCompScale,
                      agency: editAgency,
                      minZoom: editMinZ,
                      maxZoom: editMaxZ,
                    });
                  }}
                  className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs"
                >
                  保存元数据修改
                </Button>
              </div>

              {/* Version Bump */}
              <div className="rounded-lg border border-border bg-secondary/40 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-semibold flex items-center gap-1.5">
                    <GitBranch className="w-3.5 h-3.5 text-amber-400" />
                    航海通告版本迭代（当前 v{detailData.dataset.version}）
                  </div>
                </div>
                <div className="flex gap-2">
                  <Input
                    value={versionNote}
                    onChange={e => setVersionNote(e.target.value)}
                    placeholder="填写更新说明（例如：2026年第48期航海通告，更新北槽浮标与疏浚水深）"
                    className="bg-background border-border text-xs flex-1"
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={bumpVerMut.isPending}
                    onClick={() =>
                      bumpVerMut.mutate({ id: detailData.dataset.id, note: versionNote })
                    }
                    className="text-xs border-amber-500/40 text-amber-300 hover:bg-amber-500/15"
                  >
                    升级小版本
                  </Button>
                </div>
              </div>

              {/* Feature Table Preview */}
              <div className="space-y-2">
                <div className="text-xs font-semibold text-muted-foreground">
                  S-57 物标要素抽样（显示前 {detailData.sampleFeatures.length} 条）
                </div>
                <div className="rounded-lg border border-border overflow-hidden max-h-52 overflow-y-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-secondary/70 text-muted-foreground sticky top-0">
                      <tr>
                        <th className="text-left px-3 py-2 font-mono">OBJL</th>
                        <th className="text-left px-3 py-2">名称</th>
                        <th className="text-left px-3 py-2">几何</th>
                        <th className="text-left px-3 py-2">关键属性</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/60">
                      {detailData.sampleFeatures.slice(0, 25).map(ft => (
                        <tr key={ft.id} className="hover:bg-secondary/30">
                          <td className="px-3 py-1.5 font-mono text-cyan-300">{ft.layerCode}</td>
                          <td className="px-3 py-1.5">{ft.name}</td>
                          <td className="px-3 py-1.5 font-mono text-muted-foreground">{ft.geometryType}</td>
                          <td className="px-3 py-1.5 font-mono text-[11px] text-muted-foreground truncate max-w-[220px]">
                            {JSON.stringify(ft.properties)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Publish New WebGIS Service Modal */}
      <Dialog open={publishDs !== null} onOpenChange={open => !open && setPublishDs(null)}>
        <DialogContent className="bg-card border-border max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Rocket className="w-5 h-5 text-sky-400" />
              一键发布多协议 WebGIS 服务
            </DialogTitle>
            <DialogDescription className="text-xs">
              基于图幅 <span className="font-mono text-cyan-300">{publishDs?.code}</span> 自动发布标准 WMS、WMTS、XYZ、TMS、WFS 与 TileJSON 端点。
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3.5 py-2">
            <div className="space-y-1.5">
              <Label className="text-xs">服务唯一标识 (URL Slug)</Label>
              <Input
                value={pubSlug}
                onChange={e => setPubSlug(e.target.value.toLowerCase())}
                placeholder="例如：qingdao-enc"
                className="bg-background border-border text-xs font-mono"
              />
              <p className="text-[11px] text-muted-foreground font-mono">
                /api/gis/wms/{pubSlug || "service-code"}
              </p>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">服务标题</Label>
              <Input
                value={pubTitle}
                onChange={e => setPubTitle(e.target.value)}
                className="bg-background border-border text-xs"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-xs">默认 S-52 配色模式</Label>
                <Select value={pubPalette} onValueChange={v => setPubPalette(v as "day" | "dusk" | "night")}>
                  <SelectTrigger className="bg-background border-border text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="day">日间模式 (Day)</SelectItem>
                    <SelectItem value="dusk">黄昏模式 (Dusk)</SelectItem>
                    <SelectItem value="night">夜间模式 (Night)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label className="text-xs">访问控制策略</Label>
                <Select value={pubAccess} onValueChange={v => setPubAccess(v as "public" | "private")}>
                  <SelectTrigger className="bg-background border-border text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="public">公开免鉴权</SelectItem>
                    <SelectItem value="private">私有 (需 API Key)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs">安全等深线阈值 ({pubSafety}m)</Label>
              <input
                type="range"
                min={2}
                max={30}
                step={1}
                value={pubSafety}
                onChange={e => setPubSafety(Number(e.target.value))}
                className="w-full accent-sky-400"
              />
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setPublishDs(null)}>
              取消
            </Button>
            <Button
              size="sm"
              disabled={!publishDs || !pubSlug || publishMut.isPending}
              onClick={() => {
                if (!publishDs) return;
                if (!/^[a-z0-9][a-z0-9-_]{1,62}$/.test(pubSlug)) {
                  toast.error("服务标识须以小写字母或数字开头，长度 2-63 位，仅允许小写字母、数字、连字符和下划线");
                  return;
                }
                publishMut.mutate({
                  datasetId: publishDs.id,
                  serviceCode: pubSlug,
                  title: pubTitle,
                  accessMode: pubAccess,
                  s52Palette: pubPalette,
                  safetyContour: pubSafety,
                  minZoom: publishDs.minZoom,
                  maxZoom: publishDs.maxZoom,
                });
              }}
              className="bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold"
            >
              {publishMut.isPending ? "正在发布..." : "确认发布服务"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
