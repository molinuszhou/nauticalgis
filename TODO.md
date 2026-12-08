# 海图数据发布系统 (ChartPub) 交付任务清单

## 1. 数据库模型与多源海图数据集管理
- [x] 设计并迁移 MySQL 数据库表结构：`chart_datasets`（数据集元数据、格式、比例尺分组、坐标系、空间范围 BBox、版本、状态、存储路径与要素统计）、`chart_features`（海图物标要素与 S-57 属性）、`gis_services`（发布服务配置、启停状态、支持协议、S-52 样式配置、访问权限）、`tile_cache`（瓦片金字塔缓存元数据与二进制/索引）、`tile_jobs`（异步切片任务队列与进度）、`api_keys`（API 密钥、绑定范围、域名白名单、限流配额）、`service_metrics`（各协议请求监控指标）与 `audit_logs`（后台操作审计记录）。
- [x] 实现多源海图文件上传与自动解析引擎：支持 S-57 ENC（`.000` ISO 8211）、GeoTIFF（`.tif/.tiff`）、MBTiles（`.mbtiles` SQLite）与 GeoJSON（`.geojson/.json`）上传入库，自动提取空间范围 BBox、坐标系、缩放层级、要素数量与 S-57 图层结构，并支持比例尺分组、元数据编辑、版本管理与删除。
- [x] 内置 4 套中国沿海电子海图示范数据集（长江口及上海港、宁波舟山港、珠江口大湾区、渤海海峡与大连港）及对应 S-57 物标数据，支持幂等初始化。

## 2. S-52 航海渲染引擎与标准 OGC WebGIS 服务发布
- [x] 实现 S-52 专业海图服务端渲染引擎：基于 `@resvg/resvg-js` 动态生成高精度 PNG 瓦片与出图，支持日间（Day）/ 黄昏（Dusk）/ 夜间（Night）三种航海配色模式、安全等深线阈值（2m–30m）实时调节，以及水深区（DEPARE）、等深线（DEPCNT）、水深点（SOUNDG）、岸线陆地（LNDARE/COALNE）、灯塔灯标（LIGHTS）、浮标（BOYLAT）、航道（FAIRWY）、禁航区（RESARE）、锚地（ACHARE）、沉船碍航物（WRECKS）等图层显隐编排。
- [x] 实现标准 OGC WMS 1.1.1 / 1.3.0 服务（`/api/gis/wms/:serviceCode`）：完整支持 `GetCapabilities` XML 能力文档、`GetMap` 动态渲染 PNG/SVG 出图，以及 `GetFeatureInfo` 物标与水深属性点选空间拾取（支持 EPSG:3857 墨卡托与 EPSG:4326 精确反算、QUERY_LAYERS 过滤，返回 JSON/HTML/Text）。
- [x] 实现标准 OGC WMTS 1.0.0 服务（`/api/gis/wmts/:serviceCode`）：支持 `GetCapabilities` XML（含 `WebMercatorQuad` EPSG:3857 与 `WorldCRS84Quad` EPSG:4326 矩阵定义）、KVP `GetTile` 以及 RESTful 瓦片路径。
- [x] 实现 XYZ / TMS 瓦片金字塔、TileJSON 3.0 与 WFS / GeoJSON 矢量服务：支持 XYZ（`/api/gis/xyz/:code/:z/:x/:y.png`）、TMS（自动翻转 Y 轴 `/api/gis/tms/:code/:z/:x/:y.png` 与 `tilemapresource.xml`）、TileJSON 3.0（`/api/gis/tilejson/:code.json`）以及支持 BBox 与图层过滤的 WFS 2.0 / GeoJSON 接口（`/api/gis/wfs/:code`、`/api/gis/geojson/:code`）。

## 3. 瓦片金字塔异步切片与缓存引擎
- [x] 实现自定义缩放层级（Z0–Z18）与 EPSG:3857 / EPSG:4326 切片方案的异步切片任务引擎，实时追踪任务进度（已切瓦片数、总数、百分比、耗时、缓存体积），支持全量切片、增量重切、任务取消与按服务清理瓦片缓存。
- [x] 实现瓦片缓存读写与命中率统计（响应头携带 `X-Tile-Cache: HIT|MISS` 与 `X-Render-Time-Ms`），并展示各缩放层级瓦片分布统计。

## 4. API 密钥鉴权、安全管控与监控审计
- [x] 实现服务公开/私有访问切换、API Key 签发与吊销、来源域名白名单（Origin/Referer 严格校验）以及接口分钟级调用频次限流（返回 HTTP 429 与剩余配额响应头）。
- [x] 实现全协议请求监控采样与统计接口（WMS/WMTS/XYZ/TMS/WFS 请求量、瓦片缓存命中率、P50/P95 响应耗时、存储占用）及后台管理操作完整审计日志记录。

## 5. 产品级前端后台管理与交互式 WebGIS 预览工作台
- [x] 构建深海测绘控制室风格的专业导航框架与 7 大功能视图：运行总览与监控中心（`/`）、海图数据管理中心（`/datasets`）、服务发布与 S-52 样式编排（`/services`）、瓦片金字塔切片引擎（`/tiles`）、交互式 WebGIS 预览工作台（`/preview`）、多端接入指南与在线调试器（`/integrate`）、API 密钥与审计日志（`/security`）。
- [x] 在 `/preview` 工作台中实现 Leaflet 专业海图预览：支持 WMS/WMTS/XYZ/TMS/WFS 协议一键叠加切换、图层透明度调节、S-52 日间/黄昏/夜间配色与安全等深线实时联动、无闪烁双图卷帘对比（Split Swipe）、实时经纬度（十进制度/度分秒）与比例尺读数，以及点击地图调用真实 `WMS GetFeatureInfo` 的物标属性拾取弹窗。
- [x] 在 `/integrate` 中为每个发布服务自动生成标准端点 URL 与 Leaflet、OpenLayers、MapLibre GL、CesiumJS、QGIS 接入代码，并内置支持参数编辑、实时发送请求与图片/XML/JSON 响应预览的在线调试器。

## 6. 路由清单、全面验证与交付
- [x] 创建并维护 `client/public/manus-routes.json`，配置平台 `runtime/dev-commands` 启动开发服务。
- [x] 执行 TypeScript 类型检查（`pnpm check`）、单元测试（`pnpm test`）、各 OGC 协议端点（WMS/WMTS/XYZ/TMS/TileJSON/WFS/GetFeatureInfo/鉴权限流）HTTP 实测及只读验证子代理审查。
- [x] 将最终稳定版本提交并推送到 `origin/main` 完成 Checkpoint 保存。
