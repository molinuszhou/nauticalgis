# ChartPub 海图数据发布系统产品级全面审计报告

**审计对象**：ChartPub（`/home/ubuntu/chartpub`，提交版本 `cbdc44335d3f3c8ede6ca2c4e9b97b228e6f5c34`）
**审计日期**：2026-12-09
**审计性质**：只读源码审查、非破坏性接口与解析实测、依赖漏洞扫描（未修改项目代码与数据库）

## 审计结论与上线准出判定

**总体判定：不建议直接上线公网或用于实际航行生产环境（No-Go）。**

ChartPub 已完成海图管理、多协议发布、瓦片缓存、Leaflet 预览工作台与 IHO S-100 扩展的完整功能闭环，在 API Key 哈希存储、OGC 能力文档 XML 转义、SVG 标注转义、TMS/MBTiles 坐标系翻转和前端路由懒加载方面具备良好基础。但对照互联网产品级与海事地理信息生产级标准，当前版本存在 **6 项 P0 上线阻断缺陷**与 **13 项 P1 高危缺陷**，集中在四个核心薄弱环节：

1. **管理面鉴权缺失**：全部后台 tRPC 管理接口与文件上传接口均可匿名调用，叠加启动自动写入的已知明文全局 API Key，导致私有服务与全库数据可直接被接管或删除。
2. **海图数据保真度不足**：S-57 与无 GDAL 桥接时的 S-101 上传会丢弃真实要素并用合成海图替代；S-102/S-104/S-111 的真实 HDF5 复合记录会被错位解析，负值干出高度会被取绝对值变为水下水深；GeoTIFF 像素从未实际渲染。
3. **安全与可用性边界薄弱**：WMS `GetFeatureInfo` HTML 响应与 Leaflet 要素提示框存在存储型 XSS；私有瓦片设置了 `Cache-Control: public`；极大有限 BBOX 可触发经纬网死循环；ZIP/HDF5 解压无展开体积限制；50,000 水深单瓦片同步渲染耗时 15.10 秒并阻塞事件循环。
4. **生产运维与扩展性缺口**：瓦片任务不可持久化且 600 瓦片静默截断，MBTiles 依赖容器临时目录，Express 4 异步路由未捕获异常可导致进程退出，前端失败状态误报为空列表或无限加载，且缺乏自动迁移、就绪探针、结构化日志与集成测试门禁。

### 各维度评估总览

| 审计维度 | 当前成熟度 | P0 阻断 | P1 高危 | P2 中危 | P3 低危 | 核心短板 |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| 安全、权限与后端 API | 不通过 | 3 | 3 | 6 | 3 | 后台全量匿名暴露、已知种子密钥、存储型 XSS、缓存隔离与解压炸弹 |
| S-57 / S-100 数据与 OGC 引擎 | 不通过 | 2 | 6 | 6 | 2 | S-57/S-101 合成替代、HDF5 复合记录错位、GeoTIFF 无像素渲染、WFS/WMTS 偏差 |
| 性能、缓存与数据库可靠性 | 需整改 | 1 | 3 | 4 | 1 | 同步渲染阻塞、600 瓦片截断、全表加载、非事务入库、Base64 存储膨胀 |
| 前端交互、体验与前端安全 | 需整改 | 0* | 2 | 7 | 2 | `bindTooltip` XSS（归入 P0-03）、错把报错当空态、移动端 320px 挤占、大列表无分页 |
| 测试覆盖与生产部署运维 | 不通过 | 0 | 1 | 3 | 1 | 缺少鉴权/真实 ENC/高并发测试、无 `/readyz` 与优雅停机、无生产编排契约 |
| **合计（去重后）** | **No-Go** | **6** | **13** | **20** | **8** | **共计 47 项可执行问题** |

*注：前端 Leaflet `bindTooltip` 存储型 XSS 与后端 WMS HTML XSS 同属要素属性未转义漏洞，已合并计入 `P0-03`；前端依赖的后台匿名管理面问题已合并计入 `P0-01`。*

---

## 审计范围、基线验证与实测数据

本次审计覆盖仓库内全部 82 个 `client/src` 文件、全部 8 个 `server/gis/*.ts` 核心引擎文件、`server/routers.ts`、`server/db.ts`、`server/storage.ts`、`server/_core/*.ts`、`shared/nautical.ts`、`drizzle/schema.ts` 及迁移脚本、`Dockerfile` 和测试套件。

**基线验证结果**：
- **类型检查与现有单元测试**：`pnpm check` 通过；`pnpm test` 3 个文件共 20 项测试通过（但仅覆盖基础数学计算、冒烟解析与 Cookie 登出，详见 `P1-13`）。
- **生产构建产物**：Vite 构建成功，入口 JS 包 `836.18 kB`（gzip `246.57 kB`，触发大体积告警），`Preview` 分包 `173.99 kB`（gzip `50.31 kB`），CSS `157.67 kB`（gzip `28.39 kB`），服务端 `dist/index.js` 为 `265.5 kB`。
- **实测探测结果**：
  - 真实 `h5wasm` 复合数据集（2×2 格网，水深 `[-2, 8, 12, 20]`、不确定度 `[0.1, 0.2, 0.3, 0.4]`）解析产出错误水深 `[2, 0.1, 8, 0.2]`，全部源不确定度丢失且 `-2m` 干出高度翻转为 `+2m` 水深。
  - 7 字节随机文本 `garbage` 伪装 `.000` 或 `.tif` 均被判定解析成功并生成默认上海海域的合成要素。
  - 50,000 水深点渲染单张 256×256 PNG 同步耗时 **15.10 秒**；40,387 瓦片的预渲染估算在执行时静默截断为 600 张（覆盖率仅 **1.49%**，z14–z16 零生成）。
  - `pnpm audit` 检出 91 条告警（4 条 Critical、46 条 High），其中 4 条 Critical 均来自开发/构建依赖（`tar`、`vitest`、`tinypool`），直接运行时核心依赖（`express`、`multer`、`mysql2`、`fast-xml-parser`、`jszip`、`jose`、`h5wasm` 等）高危为 **0 条**。

---

## P0 上线阻断项（必须全部修复）

### P0-01 — 全部管理端 tRPC 接口与文件上传接口缺乏认证与鉴权

- **代码证据**：`server/routers.ts:19` 仅导入 `publicProcedure`，未启用已实现的 `protectedProcedure` / `adminProcedure`（`server/_core/trpc.ts:13-45`）。数据集修改/删库（`server/routers.ts:277,322,357`）、服务发布/改配置/改样式/删除（`server/routers.ts:414,500,537,572`）、瓦片任务启停与清缓存（`server/routers.ts:660,706,725`）、API Key 列表/签发/吊销/删除及审计日志读取（`server/routers.ts:756-876`）全部裸露。实际上传接口 `POST /api/datasets/upload`（`server/gis/expressRoutes.ts:1085`）直接挂载 Multer，前置无任何会话校验；前端 `AppShell.tsx:226-233` 仅硬编码展示静态管理员身份，未接入登录门禁。
- **攻击路径与影响**：任意匿名访客可直接调用 `services.updateConfig` 将私有服务改为公开，或调用 `security.createKey`（传入 `serviceIds: []`、`expiresInDays: 0`）签发一把永久生效且可访问全部服务的明文 API Key，亦可删除全库数据集或恶意上传消耗资源。
- **整改方案**：将所有管理端读写与变更接口切换为 `adminProcedure`（或带租户/资源归属校验的 `protectedProcedure`）；在 Multer 之前为 `/api/datasets/upload` 增加会话认证、角色校验与 CSRF 防护；为 `AppShell` 接入真实登录态、无权限提示与登出流程；补充匿名用户、普通用户与管理员三类身份的接口鉴权自动化测试。

### P0-02 — 正常启动流程自动植入已知明文且全库通行的活跃 API Key

- **代码证据**：`server/gis/seedData.ts:994-1027` 硬编码了两组明文密钥，其中第一组以 `status: "active"`、`serviceIds: []`（代表授权访问全部服务，见 `expressRoutes.ts:222-225`）、`allowedDomains: []`、无过期时间写入数据库，且冲突更新逻辑包含 `onDuplicateKeyUpdate({ status: "active" })`。服务端启动无 `NODE_ENV=production` 隔离（`server/_core/index.ts:44-46`、`seedData.ts:718-740`）。
- **攻击路径与影响**：任何接触源码者均可直接还原种子密钥，越权访问后续新建或设为私有的任意海图服务；若首次初始化未落盘完成标记而重试，已吊销的种子密钥还会被自动重新激活。
- **整改方案**：彻底移除生产启动时的密钥自动植入；将演示数据初始化改为显式 CLI 脚本并拒绝在 `NODE_ENV=production` 下执行；严禁对凭证表执行重新激活状态的 upsert；上线前吊销所有环境中的已知种子密钥并审计调用日志。

### P0-03 — 存储型 XSS：WMS `GetFeatureInfo` HTML 与 Leaflet `bindTooltip` 未转义要素属性

- **代码证据**：
  1. 服务端 `server/gis/expressRoutes.ts:608-617` 在返回 `info_format=text/html` 时，直接将数据库中的 `layerCode`、`name`/`featureUid` 和 `JSON.stringify(properties)` 拼入同源 HTML，未做 HTML 实体编码。
  2. 前端 `client/src/pages/Preview.tsx:364-369` 将 WFS 返回的 `p.layerCode`、`p.name` 和 `p.OBJNAM` 直接拼成 HTML 字符串传入 Leaflet `bindTooltip`。上传解析阶段对 GeoJSON 属性不做 HTML 清洗（`server/gis/parsers.ts:128-151`）。
- **攻击路径与影响**：攻击者上传名称或属性含 `<img src=x onerror=...>` 的要素并诱导运维人员在工作台预览悬停或打开 HTML 查询链接，即可在平台同源上下文执行任意脚本，窃取 `sessionStorage` 中的回退会话令牌（`client/src/main.tsx:45-57`）或借同源 Cookie 调用管理接口。
- **整改方案**：Leaflet 提示框改用 `document.createElement` 并通过 `textContent` 写入全部外部字段；`GetFeatureInfo` 优先仅提供 JSON，若保留 HTML 输出则对全部插值（含序列化后的 JSON 文本）执行严格 HTML 转义并附加 `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`；新增含恶意脚本载荷的要素回归测试。

### P0-04 — S-57 与无 GDAL 时的 S-101 上传丢弃真实海图并写入合成假数据

- **代码证据**：`server/gis/parsers.ts:194-369` 仅检查文件头前 8 KiB 的可打印 ASCII 字符，从未解析 ISO 8211 目录与 `FRID/VRID/SG2D/SG3D` 几何记录，无条件构造 6 个位于上海硬编码范围（`121.35..122.35`）的合成要素并标记为“实测水深”。S-101 路径（`server/gis/s100Parser.ts:824-911`）在 `ogr2ogr` 不可用时（当前 `Dockerfile:1-12` 未安装 GDAL，且 GDAL 官方稳定版矢量驱动列表默认提供 S57 而非通用 S101 驱动）回退为一个 10–30m 的假 `DEPARE` 矩形。两者均以 `status: "ready"` 入库可立即发布（`expressRoutes.ts:1165-1189`）。
- **风险与影响**：真实海事测绘机构出具的 `.000` 电子海图上传后，100% 的真实水深、沉船与航标会被静默替换为虚构图元，在航行或工程决策中构成严重误导风险。
- **整改方案**：生产入库链路必须彻底删除合成兜底逻辑；集成经权威样本验证的 ISO 8211 / S-57 真实解码器（如绑定受控版 GDAL S57 驱动，支持 `.001/.002` 更新链）与独立验证的 S-101 解码器；无法解码或校验失败的文件必须直接拒收并返回明确错误码，绝不标记为 `ready`。

### P0-05 — HDF5 复合数据集（S-102/S-104/S-111）错位解析，干出高度翻转为水下水深

- **代码证据**：
  1. `server/gis/s100Parser.ts:216-235` 先通过 `Array.isArray(rawVal[0])` 将二维数组当作标量网格处理，但 `h5wasm 0.11.0` 读取标准 S-102 复合类型 `values` 时返回形如 `[[depth, uncertainty], ...]` 的记录元组，导致复合分拆分支被跳过，水深与不确定度交替错位。实测 `[[-2,0.1],[8,0.2],[12,0.3],[20,0.4]]` 被错误解为 `[2, 0.1, 8, 0.2]`，后半段水深全部丢失。
  2. `server/gis/s100Parser.ts:394-416` 对 S-102 水深使用 `Math.abs`，将 `-2m` 干出礁/滩涂错误反转为 `+2m` 可航水域。
- **风险与影响**：标准 IHO S-102 水深、S-104 水位/趋势和 S-111 流速/流向 HDF5 文件在无任何报错的情况下发生静默数值损坏，并显示“解析成功”。
- **整改方案**：基于 HDF5 `dtype` 元数据按具名复合字段精确解码（校验 `depth`/`uncertainty`、`waterLevelHeight`/`waterLevelTrend`、`surfaceCurrentSpeed`/`surfaceCurrentDirection`）；完整保留正负号与垂直基准面语义（禁止对水深取绝对值）；引入真实复合结构 HDF5 测试样本并执行逐格点数值断言。

### P0-06 — 极端 BBOX 触发 WMS 经纬网死循环与无界 ZIP/HDF5 解压内存耗尽

- **代码证据**：
  1. `server/gis/projections.ts:145-164` 仅校验 BBOX 四个数字为 `Number.isFinite`，未限制世界坐标范围；`server/gis/s52Renderer.ts:589-605` 在 `grid=true`（客户端可通过查询参数开启，见 `expressRoutes.ts:362-364`）时采用浮点步进循环。当请求 `bbox=-1e20,0,1e20,1&grid=true` 时，浮点精度下 `1e20 + 0.5 === 1e20`，同步渲染循环永不终止，直接卡死整个 Node 事件循环。
  2. `server/gis/s100Parser.ts:957-1047` 在检查文件扩展名前即将 ZIP 内所有条目全量解压到内存缓冲区，且无条目数、单文件解压体积、总展开体积与压缩比限制；HDF5 读取同样先全量展开 `.value` 与 `Array.from`（`s100Parser.ts:206-234`），50 MiB 压缩上传包可在内存中展开至 GB 级别。
- **风险与影响**：单个未鉴权或普通公开请求即可导致服务进程 CPU 100% 挂死或 OOM 崩溃，影响同进程所有海图服务。
- **整改方案**：严格校验 BBOX 落在目标 CRS 的合法世界范围内且 `min < max`，经纬网改用有上限的整数循环计数；ZIP 解压先过滤扩展名并采用流式解压严格校验实际输出字节数、条目数与压缩比；HDF5 读取先查维度与数据类型大小并采用超切片（hyperslab）分块读取；将解析与渲染隔离至带内存和超时上限的独立工作进程。

---

## P1 高危缺陷

### P1-01 — 私有 GIS 服务响应全部标记 `Cache-Control: public`，存在共享缓存越权泄漏风险

- **代码证据**：WMS、WMTS（KVP/REST）、XYZ、TMS 响应分别在 `server/gis/expressRoutes.ts:520-524,715-719,783-787,840-844,918-922` 无条件输出 `Cache-Control: public, max-age=120/300`，未按 `service.accessMode` 分支，也未设置凭证相关 `Vary` 策略。
- **风险**：依据 RFC 9111，`public` 允许前置 CDN 或共享反代缓存携带 `Authorization` 或 `X-API-Key` 的响应，后续匿名请求命中同一 URL 缓存将直接绕过源站鉴权。
- **整改方案**：私有服务或携带认证凭证的响应一律下发 `Cache-Control: private, no-store`；在反代/CDN 层配置针对 `Authorization`、`X-API-Key` 和密钥查询参数的缓存绕过策略，并在真实代理环境下完成“已鉴权请求后立即匿名复测”验证。

### P1-02 — API Key 暴露于请求 URL 与开发采集日志，切换服务未清理

- **代码证据**：`client/src/pages/Preview.tsx:197-214,323-326,411-415`、`Services.tsx:102-105,408-411`、`Integrate.tsx:82-86,166,201,262` 均把 API Key 拼入 URL 查询参数；开发日志采集器按原样记录 URL 并落盘（`client/public/__manus__/debug-collector.js:533-564`、`vite.config.ts:52-68`）；预览页切换服务时不重置状态中的密钥，甚至附带到公开服务触发鉴权校验（`Preview.tsx:62,101-110`）。
- **整改方案**：WFS 与 `GetFeatureInfo` 改走请求头鉴权；图片/瓦片请求改用同源会话代理或短时效、单服务受限临时令牌；对日志中的密钥参数统一脱敏；切换服务时清空临时密钥，并在集成代码示例中默认隐藏明文密钥。

### P1-03 — GeoTIFF 像素从未渲染且投影范围失真；MBTiles 格式全标 PNG 且依赖临时目录

- **代码证据**：`server/gis/parsers.ts:400-510` 仅扫描部分 TIFF Tag，未解码栅格像素、波段与重采样，直接用单个 12–35m 合成 `DEPARE` 矩形替代，且把投影坐标（如 UTM/EPSG:3857 米制）当作经纬度校验导致超限回退上海范围。MBTiles 瓦片固定标为 `image/png`（`tileEngine.ts:174-183`），无法正确服务 JPEG/WebP 或解码 MVT/PBF，且落盘在 `/tmp/chartpub-uploads`（`expressRoutes.ts:386,1140-1145`），容器重建或多副本部署时本地文件丢失后会静默降级为合成海图。
- **整改方案**：接入真实栅格瓦片引擎（如 COG/GDAL 窗口读取与坐标重投影），未实现前暂停对外宣称 GeoTIFF 像素渲染；持久化记录 MBTiles 实际格式并输出正确 MIME（MVT 作为矢量源发布），将原始包存入持久化对象存储并按需拉取至托管本地缓存，缺瓦片时返回 404/透明瓦片而非假海图。

### P1-04 — HDF5 格网半格偏移、nodata 漏判、时间组覆盖及降采样丢弃孤立浅滩

- **代码证据**：`server/gis/s100Parser.ts:145-205` 在遍历 HDF5 树时用全局变量覆盖原点与步长，易将第一个实例的数据与最后一个实例的坐标错配；默认边界用 `origin + count * spacing` 并在单元格中心采样（`s100Parser.ts:283-342`），违背 S-102 节点配准导致整体偏移半个网格；未读取 `Group_F` 定义的缺测值（如 S-104 的 `-9999` 会被当成真实水位）；按步长抽样（10,000×10,000 仅取 361 点，丢弃 99.9996% 节点）未做最小水深保守聚合，可能直接抹除孤立浅滩。
- **整改方案**：按特征实例与时间组独立解析并保留时间维度；以 `origin + (count - 1) * spacing` 精确计算节点坐标；解析 `Group_F` nodata 掩膜；构建多分辨率金字塔概览时对水深采用“最小水深（最浅优先）”保守聚合策略。

### P1-05 — GML 解析丢弃孔洞与多部件几何，并忽略要素级 `srsName` 轴序

- **代码证据**：`server/gis/s100Parser.ts:539-624,671-675` 仅根据文档根 `Envelope` 判断经纬度轴序，忽略单个要素上的局部 `srsName`（实测根为 `EPSG:4326` 而局部为 `CRS:84` 的点 `[10, 20]` 被错翻为 `[20, 10]`）；多边形仅保留外环丢失内环孔洞；`MultiPoint`/`MultiSurface`/`MultiCurve` 仅取第一个子部件；`parsePosList` 硬编码两两配对忽略 3D `srsDimension`。
- **整改方案**：采用命名空间感知的 GML 3.2 几何解析器，逐要素继承并解析 `srsName` 与 `srsDimension`，完整保留内环孔洞、多部件集合与坐标重投影，对不支持的 CRS 明确报错。

### P1-06 — 同步栅格化阻塞事件循环，冷缓存全表拉取与线性扫描无法扩展

- **代码证据**：`server/gis/s52Renderer.ts:612-626` 在 HTTP 主线程同步构造 SVG 并调用 `@resvg/resvg-js` 渲染 PNG；`server/gis/tileEngine.ts:58-70,198-212` 虽有 60 秒内存缓存，但冷启动/过期时会拉取整个数据集全部要素，且每次未命中渲染、WMS、WFS 和 `GetFeatureInfo` 都线性扫描全量数组，已创建的复合 BBOX 索引从未用于 SQL 过滤。实测 50,000 水深点渲染单张 256px 瓦片阻塞 **15.10 秒**，20 个并发冷请求即累积超 300 秒串行 CPU 阻塞。
- **整改方案**：将渲染迁移至有界 Worker Thread/独立进程池（或结合 `renderAsync` 与并发队列、单飞去重和超时中止）；在 SQL 查询下推 `minLon/maxLon/minLat/maxLat` 空间过滤与 `layerCode` 过滤，中大规模矢量数据引入空间索引（MySQL `SPATIAL INDEX` 或 PostGIS）；按缩放级别执行抽稀裁剪与顶点数上限保护。

### P1-07 — 瓦片预渲染任务不可持久化、600 瓦片静默截断且先清空后重建

- **代码证据**：`server/gis/tileEngine.ts:322-336,376-452` 使用进程内 `setImmediate` 与内存 `Set` 跟踪取消状态，重启即丢失任务且多副本无法跨节点取消；单次任务硬截断为 600 张瓦片并直接标记 `completed`（实测近岸 z6–z16 估算 40,387 张仅处理 1.49%，z14–z16 为零）；全量重建先执行 `DELETE` 清空现有缓存再生成截断子集，同时无服务级并发锁，重复触发会导致互相清空缓存。
- **整改方案**：引入持久化任务队列（含租约、心跳、断点游标与跨节点取消）；采用分批续跑处理完整金字塔，未完成全量前明确标注部分覆盖；改为“新版本生成 + 原子切换 + 异步清理旧代”机制，禁止先清空线上可用缓存；施加每服务单活跃重建锁。

### P1-08 — 持久化瓦片永不过期且未绑定数据集与渲染器版本

- **代码证据**：`server/gis/tileEngine.ts:89-100,138-171` 的缓存键仅含 `serviceId + scheme + styleHash + z/x/y`，未包含数据集内容版本、瓦片尺寸、实际格式与渲染引擎版本，数据库命中无 TTL 检查；版本递增（`routers.ts:340-354`）与服务配置变更未触发缓存失效，清除缓存与在途渲染之间无代际屏障，易发生旧图回填。
- **整改方案**：将数据集内容修订号、渲染器版本号、瓦片尺寸与格式纳入不可变缓存键及版本号 URL；引入代际号（generation ID）阻断旧渲染结果写回；建立存储字节配额与 LRU/TTL 淘汰策略。

### P1-09 — Express 4 异步 GIS 路由未包裹异常传递，错误可导致进程崩溃

- **代码证据**：项目运行在 Express 4（`package.json:62`）与 Node 22（`Dockerfile:1,12`）之上，但 `server/gis/expressRoutes.ts:408-412,651-655,805-809,882-886,1079-1080` 的异步路由处理器没有统一 `try/catch` 或 `asyncHandler` 转发至 `next(err)`，且 `server/_core/index.ts` 未注册兜底错误中间件。数据库瞬断或畸形几何抛出异常将成为 `UnhandledPromiseRejection`，按 Node 22 默认策略直接终止整个服务进程。
- **整改方案**：为全部 Express 4 异步路由封装 `asyncHandler`（或升级至 Express 5），统一注册协议感知错误处理中间件（区分 OGC XML/JSON 错误并隐藏内部堆栈）。

### P1-10 — 数据集入库非事务化且对象存储失败被静默忽略

- **代码证据**：`server/gis/expressRoutes.ts:1130-1237` 先上传对象存储（失败被空 `catch` 吞掉），随后独立插入 `status: "ready"` 的主表记录，再以每批 100 条独立写入要素表与审计日志。中途失败时主表仍处于 `ready` 状态且记录虚高的要素总数，客户端重试会产生重复数据集；删库逻辑（`routers.ts:371-392`）同样非事务化，且从未清理对象存储和本地 MBTiles 文件。
- **整改方案**：主表初始状态设为 `processing`，在 `db.transaction` 内完成元数据、要素与审计写入后再原子翻转为 `ready`；生产环境下将原始文件持久化存储设为强依赖，失败即回滚；引入外键约束与补偿清理任务回收孤儿文件。

### P1-11 — WMTS 地理矩阵集轴序错误，WFS 2.0 缺少分页、GML 输出与完整 Schema

- **代码证据**：
  1. `server/gis/ogcXml.ts:226-229` 中 `WorldCRS84Quad` 声明了 `urn:ogc:def:crs:EPSG::4326`，但 `TopLeftCorner` 为 `-180 90`（经度在前，应为 `CRS84` 而非纬度在前的 `EPSG:4326`）；WMTS KVP/REST 对 `TileMatrixSet` 使用子串猜测而非精确匹配（`expressRoutes.ts:679-686`）。
  2. WFS（`expressRoutes.ts:973-1065`）忽略 `STARTINDEX`（超 2,000 条要素永远无法翻页）、忽略 `OUTPUTFORMAT` 与 `RESULTTYPE=hits`、忽略带第 5 位 CRS 参数的 `BBOX`，固定输出带过时 `crs` 字段的 GeoJSON；`DescribeFeatureType` 缺少 GML 命名空间与要素声明。
- **整改方案**：将经度在前的地理矩阵集 CRS 更正为 `urn:ogc:def:crs:OGC:1.3:CRS84` 并严格校验 WMTS 必填参数；WFS 下推 SQL `LIMIT/OFFSET` 或游标分页并支持 `STARTINDEX`、`RESULTTYPE=hits` 与 GML 3.2/GeoJSON 内容协商（若暂不支持完整 WFS 2.0，则将其定位与文档更名为标准 GeoJSON/OGC API Features 接口）。

### P1-12 — 前端加载失败伪装为空态/加载中、操作竞态与移动端预览不可用

- **代码证据**：`Overview.tsx:38-50` 在查询失败时仍显示加载动画；`Datasets.tsx:210-214,410-424` 与 `Services.tsx:133-140` 将接口报错渲染为“暂无数据”；`Security.tsx:37-40` 与 `Tiles.tsx:39-46` 未解构错误状态；`Services.tsx:243-341` 与 `Security.tsx:261-269` 的启停/公开私有开关未在请求期间禁用，易产生并发覆盖与状态延迟。移动端下，`Preview.tsx:447-449` 左侧固定 `w-80`（320px）不可折叠，卷帘对比仅监听鼠标事件无法触控拖动，地图 HUD 的 `z-[550]` 压过移动端导航抽屉的 `z-50`（`AppShell.tsx:149-156`）。
- **整改方案**：为全部页面拆分“首次加载 / 无权限 / 可重试错误 / 真正空数据”四种状态；变更期间锁定按钮并采用乐观更新或等待刷新落地；移动端将控制栏与要素面板改为可折叠抽屉/底部面板，卷帘改用 Pointer Events 并提供键盘滑块，为地图容器建立独立层叠上下文。

### P1-13 — 自动化测试严重不足，无法守住生产质量底线

- **代码证据**：`vitest.config.ts:15-18` 仅扫描服务端测试，当前 20 项用例不包含接口鉴权、API Key 作用域/过期/吊销/限流、文件上传 413/畸形包、真实海事机构 ENC 样本、复合 HDF5 数值断言、瓦片任务重启/取消、前端组件状态及 Playwright 端到端流程；`server/gis.test.ts:58-81` 宣称的点面测试实际仅含点要素，OGC 能力文档测试仅做子串包含检查未做 XSD/DTD 校验。
- **整改方案**：建立基于临时数据库的 HTTP 集成测试套件、真实/合规海图标准样本库、OGC Schema 校验、前端组件测试与 Playwright 核心链路 E2E 测试，并在 CI 中设立强制覆盖率与测试门禁。

---

## P2 中危改进项

| 编号 | 维度 | 核心问题与代码证据 | 建议修复 |
| --- | --- | --- | --- |
| **P2-01** | 安全 | Multipart 自定义 `code` 未做字符集校验即拼接本地路径（`expressRoutes.ts:1124-1145`），实测 `code=../escape` 可逃逸出 `/tmp/chartpub-uploads` 目录。 | 严格校验 `code` 为 `^[A-Z0-9][A-Z0-9_-]{0,63}$`，本地临时文件名改用服务端随机 UUID 并校验 `realpath` 归属。 |
| **P2-02** | 安全 | 全局 JSON/URL body 上限达 50MB（`server/_core/index.ts:16-18`）；Multer 仅限单文件大小未限字段数/内存并发；GeoJSON 与 BBOX 递归遍历无深度上限（`parsers.ts:68-158`）。 | 普通管理 API 降至 256KB；上传改流式落盘并限制字段数、嵌套深度与顶点数。 |
| **P2-03** | 安全 | 文件格式分发仅信任扩展名（`expressRoutes.ts:1095-1116`），对象存储信任客户端 MIME，畸形文件仍可入库标记 `ready`。 | 基于文件魔数与结构校验识别格式，服务端推导 MIME，畸形输入直接返回 422。 |
| **P2-04** | 安全 | API Key 限流为进程内 `Map` 固定窗口（`expressRoutes.ts:58-59,275-301`），多副本各自计数且不清理冷键，公开服务匿名请求无限流。 | 迁移至 Redis 令牌桶/滑动窗口限流，补充按 IP 的预鉴权及公开服务限流，429 响应附加 `Retry-After`。 |
| **P2-05** | 安全 | 域名白名单依赖可伪造的 `Origin/Referer`（`expressRoutes.ts:227-251`），非浏览器客户端可轻易绕过。 | 在文档与 UI 明确其仅作浏览器端防盗链约束，服务端集成改用独立凭证、IP 白名单或 mTLS。 |
| **P2-06** | 安全 | `security.listKeys` 返回完整表字段含 `keyHash`（`routers.ts:757-759`），数据集查询暴露 `localFilePath`，请求日志含 `clientIp`。 | 使用显式 DTO 投影，严禁返回 `keyHash` 与服务器内部路径，按策略脱敏 IP。 |
| **P2-07** | 性能/存储 | 瓦片缓存以 `MEDIUMTEXT` Base64 存于 MySQL（`schema.ts:194`），100 万张 10KB 瓦片膨胀至约 13.66 GB；内存缓存按条数 FIFO 非真正 LRU；`sql.js` MBTiles 实例 Map 永不释放（`parsers.ts:644-661`）；每次命中仍同步写库更新计数。 | 瓦片实体迁至对象存储/CDN（SQL 仅存元数据）；改用字节上限 LRU 并支持 SQLite 句柄关闭回收；异步批量汇总遥测计数。 |
| **P2-08** | 可靠性 | MySQL 连接池未设 `queueLimit`（默认无限排队）与查询超时（`server/db.ts:24-31`），对象存储与通知 `fetch` 无 `AbortSignal` 超时（`storage.ts:61-83`）。 | 配置有限 `queueLimit`、连接与查询超时、生产强制校验证书 TLS，出站请求统一加 `AbortSignal.timeout`。 |
| **P2-09** | 运维安全 | 缺失 Helmet/CSP/HSTS/`X-Content-Type-Options` 且暴露 `X-Powered-By: Express`；`/api/health` 恒返 200 未探库；无 `SIGTERM` 优雅停机；`Dockerfile` 以 root 运行且无 `HEALTHCHECK`。 | 启用 Helmet 与关闭 `X-Powered-By`；拆分 `/healthz` 与探库 `/readyz`；监听信号完成停流、任务收尾与池关闭；容器切非 root 用户并加探针。 |
| **P2-10** | OGC 合规 | WMS 1.3.0 用坐标绝对值猜测轴序（`projections.ts:157-161`），静默钳制 `WIDTH/HEIGHT` 至 64–2048，忽略 `BGCOLOR`、图层绘制顺序与请求格式（一律返 PNG）；WMS 1.1.1 缺 `<Exception>`，1.3.0 缺 `ContactPerson`；错误均返 JSON 而非 OGC XML Exception。 | 严格校验版本、CRS/SRS 与必填参数；按规范生成版本化 ServiceExceptionReport/OWS ExceptionReport；CI 中引入 XSD/DTD 校验。 |
| **P2-11** | OGC 合规 | `GetFeatureInfo` 未校验 `I/J/X/Y` 范围，容差下限 0.008°×1.8（约 1.6 km）过大导致高缩放误中远处航标，多边形点击检测忽略孔洞（`projections.ts:224-258`）。 | 改为屏幕像素/投影空间容差计算，支持含内环的真实点在面内判定，遵守 `FEATURE_COUNT` 与 `QUERY_LAYERS` 可见性。 |
| **P2-12** | OGC 合规 | TileJSON/WMTS 允许服务配置 `webp` 或非 256 尺寸但实际仅产出 PNG 且矩阵固定 256；Express 默认 ETag/304 发生在完整渲染之后，未省 CPU 且日志仍记 200（`expressRoutes.ts:509-524,845-852`）。 | 统一元数据与实际输出契约；在读体/渲染前校验不可变修订版 ETag 实现前置 304；在 `res.on('finish')` 按真实状态码记录指标。 |
| **P2-13** | 制图合规 | S-52 缺少 Display Base/Standard/Other 强制分级（允许关闭海岸线/安全等深线）；安全等深线仅匹配 ±0.5m 未按标准取“下一更深等深线”（舟山示范配置 15m 在 10/20m 数据中无高亮）；未实现 `SCAMIN`、水深 12.96 进位错误（输出 `12.10`）、无标注避让与多边形绕向规范。 | 在专业版规划中接入 IHO S-52 显示库/条件符号规则或明确标注当前为轻量化演示渲染；先修复水深进位、`even-odd` 孔洞填充、下一更深等深线选择与标注碰撞过滤。 |
| **P2-14** | S-100 | 交换集 ZIP 不强制验证 `CATALOG.XML` 索引与校验和，不支持 `.001` 更新链，合并多数据集时未给 `featureUid` 加命名空间导致跨文件冲突（`s100Parser.ts:1012-1072`）。 | 以 `CATALOG.XML` 驱动入库并校验完整性与更新序列，多子集保留独立谱系并对要素 ID 加源前缀。 |
| **P2-15** | 前端性能 | 数据集/服务/日志/任务均无分页与虚拟滚动（10 万条日志仅见最新 50/80 条且过滤在截断后执行）；`AppShell` 全站每 30 秒拉取完整概览包，`Tiles` 闲置仍每 12 秒轮询；入口包达 836.18 kB（含首屏直引的 Recharts）。 | 接口改游标分页与 SQL 侧过滤；顶栏拆分轻量状态接口并按需轮询；延迟加载 Overview 图表块并设置 CI 体积预算。 |
| **P2-16** | 前端体验 | 监控看板仅采样最新 2,000 行却标注 `requests24h`，无数据时默认造出 `14ms/42ms` 延迟（`routers.ts:140-142`）；顶栏状态恒显 `ONLINE`；请求状态码一律绿色展示。 | 计数与延迟采样分离聚合，无数据返回 `null` 显示 `--`，按 `/readyz` 反映在线/降级状态，按 2xx/4xx/5xx 区分颜色。 |
| **P2-17** | 前端体验 | 预览页 `mousemove` 全组件重渲染，调节透明度或逐字输入 Key 反复重建图层；无活跃服务时不清空旧图层；`GetFeatureInfo` 点击无 `AbortController` 易被慢响应覆盖；忽略服务已禁用的协议开关。 | 隔离坐标 HUD 并节流，透明度改调用 `setOpacity`，密钥确认后生效；为请求加 `AbortController` 与递增序号；按服务能力动态禁用协议按钮并提示 WFS 截断。 |
| **P2-18** | 前端表单 | 前端未同步后端 slug/缩放区间/等深线顺序校验；上传弹窗未前端校验 50MB 上限、无传输进度、点取消不中止上传且默认按 JSON 解析中间件错误；跨页缓存刷新不完整；调试器泄漏 `ObjectURL` 且 `Number("0") \|\| 9` 误将缩放 0 转为 9。 | 复用 shared Zod 校验；上传改支持进度的传输并绑定中止信号；统一按领域资源失效缓存；释放 Blob URL 并用 `Number.isInteger` 解析缩放级别。 |
| **P2-19** | 无障碍 | `client/index.html:5-8` 设置 `maximum-scale=1` 禁止缩放；移动端抽屉无 dialog 语义与焦点管理；服务卡片与上传区使用可点击 `div` 且多项表单标签缺 `htmlFor`。 | 允许浏览器缩放，替换抽屉为 Radix Sheet/Dialog，采用语义化按钮与关联标签并通过 axe 检查。 |
| **P2-20** | 运维/依赖 | 缺少 `.env.example`、`docker-compose.yml` 与启动前自动迁移门禁；底图硬编码 CARTO/OSM 外网地址；日志为纯 `console.log` 且无 Prometheus 指标；`ErrorBoundary` 直接展示原始堆栈；`pnpm audit` 报告 4 条构建/测试工具链 Critical 告警（`tar`、`vitest`、`tinypool`）。 | 补齐 `.env.example`、编排模板、独立迁移 Job 与可配置/离线底图；接入 pino JSON 日志与 `/metrics`；隐藏生产错误堆栈；升级 `vitest` 与锁文件修复工具链漏洞。 |

---

## P3 低危优化项

1. **补充目标二级索引**：`gis_services(datasetId)` 缺失索引（关联查询与删库扫描全表），后续按服务/密钥查遥测时应补建 `service_metrics(serviceId, createdAt)`、`service_metrics(apiKeyId, createdAt)` 与 `audit_logs(action, createdAt)`（`drizzle/schema.ts:141-175,277-318`）。
2. **版本递增并发竞态**：`datasets.bumpVersion`（`server/routers.ts:331-345`）为读改写模式无行锁或乐观锁，并发调用会产出重复版本号。
3. **反向代理头污染与 TileJSON 密钥透传**：`getBaseUrl` 直接信任 `X-Forwarded-Host/Proto`（`expressRoutes.ts:72-75`）可污染能力文档中的服务地址；TileJSON 密钥透传与鉴权字段命名不一致（`apikey` vs `api_key`/Bearer）。应采用显式配置的规范公网域名。
4. **超长会话与无服务端撤销**：OAuth 会话有效期长达 1 年（`shared/const.ts:2`），登出仅清浏览器 Cookie 无服务端黑名单/版本号校验，Cookie 采用 `SameSite=None`；建议缩短有效期、引入会话版本号并优先采用 `SameSite=Lax`。
5. **审计追踪与错误信息规范**：审计日志默认写死“系统管理员”而非不可变用户 ID（`routers.ts:41-56`、`expressRoutes.ts:1216-1222`），上传异常直接向客户端回显原始内部错误消息；应记录不可变主体 ID、关联请求 ID 并统一脱敏报错。
6. **图例接口缺失**：WMS 暂未提供 `GetLegendGraphic` 与 `LegendURL`（非核心强制，但有助于客户端展示动态安全等深线色标）。
7. **示范数据与真实遥测混用**：`seedData.ts` 自动生成的模拟数据与历史遥测指标未标记为“合成演示”，易与生产真实指标混淆；`shared/nautical.ts:247-253` 中 S-102 等版本标注需对照 IHO 注册表最新现行版本（如 S-102 3.0.0）核对。
8. **冗余模板代码与工程门禁**：未路由引用的 `Home.tsx`、`ComponentShowcase.tsx`、`DashboardLayout.tsx`、`Map.tsx`、`chart.tsx` 及多个仅用于展示的依赖可清理；`tsconfig.json` 排除了测试与根目录配置文件，且缺少 ESLint 门禁；`Progress`、`Carousel` 与中文输入法组合 Hook 存在轻微生命周期清理遗漏。

---

## 已核实的正面控制与排除项

为避免整改时产生误判，以下机制经源码逐行验证与探针实测确认**已正确实现**：

- **API Key 加密存储与全协议校验**：密钥以 18 字节随机数生成并仅存 SHA-256 摘要（`routers.ts:774-777`），WMS、WMTS（KVP/REST）、XYZ、TMS、TileJSON、WFS 和直接 GeoJSON 全部经过统一鉴权，校验服务启用状态、协议开关、密钥状态、过期时间与 `serviceIds` 范围，超限确实返回 HTTP 429。
- **能力文档与 SVG 标签防注入**：`ogcXml.ts:5-10` 与 `s52Renderer.ts:143-159` 已对服务标题、摘要、URL 和要素名称执行 XML 转义，未发现能力文档 XML 注入或 SVG 渲染 XSS。
- **XML 外部实体与 SQL/命令注入防护**：当前安装的 `fast-xml-parser 5.12.1` 默认拦截了 `SYSTEM file:///etc/passwd` 外部实体探针；Drizzle 全程参数化且 MBTiles 使用绑定参数；`ogr2ogr` 调用采用 `execFileSync` 参数数组与随机临时目录，不存在常规 Shell 注入（但仍需显式设置 `processEntities: false` 并限制 GDAL 驱动与虚拟文件系统）。
- **核心投影与基础协议正确性**：TMS/MBTiles Y 轴翻转 `2^z - 1 - y`、XYZ/TMS 坐标越界检查、WMTS `WebMercatorQuad` 的 0.28 mm 标准比例尺分母、常规 `h5wasm` MEMFS `finally` 释放以及前端路由懒加载和 Leaflet `map.remove()` 卸载清理均已正确实现。

---

## 分阶段整改路线图与上线准出清单

### Phase 1：上线阻断项清零（预计 1–2 周，上线前必达）

1. **安全封堵**：全量管理端 tRPC 接口与 `/api/datasets/upload` 接入严格认证与角色/资源鉴权；移除生产启动种子密钥；修复 `GetFeatureInfo` HTML 与 Leaflet `bindTooltip` 存储型 XSS；私有 GIS 响应改为 `Cache-Control: private, no-store`；修复 `code` 路径逃逸与 Express 4 异步异常崩溃；限制 BBOX 范围、经纬网迭代次数以及 ZIP/HDF5 解压预算。
2. **数据保真**：修复 HDF5 复合字段解码、负值干出高度与节点坐标配准；移除 S-57/S-101/GeoTIFF 生产合成假数据兜底（接入经验证的真实解码器，暂不支持的格式明确拒收）；入库改造为事务 + `processing -> ready` 状态机。

### Phase 2：高可用架构、真实海图引擎与运维就绪（预计 2–4 周）

1. **渲染与任务异步化**：将 SVG/PNG 栅格化迁至 Worker 池并增加单飞去重与超时控制；SQL 查询下推空间过滤或引入 PostGIS/空间索引；瓦片预渲染迁至持久化队列（支持全量分批、断点续跑、跨节点取消与原子代际切换）；瓦片实体与 MBTiles 迁至持久化对象存储。
2. **生产部署与安全加固**：接入 Redis 分布式限流；补齐 Helmet 安全头、`/readyz` 探库探针、优雅停机、非 root Docker 镜像、`.env.example`、`docker-compose.yml`、自动迁移门禁、pino JSON 日志与 Prometheus 指标；升级 `vitest` 修复构建链漏洞。

### Phase 3：OGC 严格合规、制图增强与体验打磨（预计 2–3 周）

1. **协议与制图**：修正 WMTS `WorldCRS84Quad` CRS 标识与 KVP 校验；补齐 WFS 分页与 GML/Schema 合规（或明确切换为 OGC API Features）；实现 OGC XML 异常文档与前置 ETag 304；修复水深进位、下一更深安全等深线、孔洞点击/填充与标注避让。
2. **前端与测试门禁**：补全所有页面错误态与开关防重；完成列表游标分页、移动端预览适配与无障碍修复；拆减首屏 836 kB 主包；建设覆盖鉴权、真实 ENC/HDF5 样本、OGC Schema 校验、5 万要素压测与核心 E2E 的 CI 自动化质量门禁。

### 生产发布验收门禁（Go-Live Checklist）

- [ ] 匿名用户与普通用户调用所有管理变更、上传、密钥与审计接口均返回 401/403。
- [ ] 恶意 HTML 要素在 `GetFeatureInfo` 与 Leaflet Tooltip 中完全纯文本渲染，无脚本执行。
- [ ] 经反向代理/CDN 实测，私有服务在携带密钥请求后立即匿名请求同一 URL 仍返回 401/403。
- [ ] 真实海事机构 S-57 单元与标准复合结构 S-102/S-104/S-111 HDF5 样本逐要素数值校验 100% 准确，畸形文件返回 422 且不入库。
- [ ] 50,000 要素并发冷瓦片突发压测下事件循环无长时间卡死，`/readyz` 响应稳定，完整金字塔预渲染任务在进程重启后可自动恢复完成。
- [ ] 容器重建后 MBTiles 与已发布服务无数据丢失，全部集成测试、XSD 校验与 E2E 测试在 CI 中全绿通过。
