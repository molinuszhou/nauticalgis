# ChartPub 公开海图测试数据指南

*作者：Manus AI*

测试 ChartPub 时，最稳妥的做法是直接使用各国海道测量机构公开分发的免费数据。这份指南按数据格式整理了经过验证的官方公开数据源，说明各类样本与 ChartPub 解析器的实测兼容性，并附带了一份已验证可直接导入的测试压缩包 `chartpub_public_test_data.zip`。

## 已验证可直接导入的官方测试包

为方便立即测试系统上传、切片和图元渲染链路，配套的 `chartpub_public_test_data.zip`（6.17 MB）收录了 5 份官方公开样本。所有样本均已通过 ChartPub 内置的 `parseGeoJsonBuffer`、`parseGeoTiffBuffer`、`parseS100Hdf5Buffer` 和 `parseS100ExchangeSetZip` 解析校验，解压后可直接通过后台上传接口导入。

- `BSH_S111_DE.zip` 来自德国联邦海事和水文局（BSH）S-100 测试服务器，为 IHO S-111 表层海流标准交换集，实测解析出 3,254 个真实海流矢量要素，覆盖北海德意志湾海域 [1]。
- `BSH_S122_MPA.zip` 同样来自德国 BSH 测试服务器，为 IHO S-122 海洋保护区 GML 交换集，实测解析出 161 个保护区多边形要素，覆盖德国北海与波罗的海海域 [1]。
- `NOAA_S111_111US00_CBOFS_US4VA1AE.h5` 来自美国国家海洋和大气管理局（NOAA）AWS 开放数据桶，为单个 IHO S-111 HDF5 表层海流切片文件，覆盖美国弗吉尼亚州切萨皮克湾海域 [2]。
- `EMODnet_Baltic_Bathymetry_WGS84.tif` 取自欧盟海洋观测与数据网络（EMODnet）公开水深服务，为 WGS84 坐标系的地理配准 GeoTIFF 栅格，覆盖波罗的海罗斯托克近海 [3]。
- `NOAA_ENC_NYHarbor_MultiLayer.geojson` 采集自 NOAA ENC Direct to GIS 公开地图服务，整合了纽约港 287 个真实港湾电子海图要素，包含水深区（DEPARE）、等深线（DEPCNT）、侧面浮标（BOYLAT）、灯标（LIGHTS）、侧面立标（BCNLAT）和沉船（WRECKS）6 个标准图层 [4]。

## IHO S-100 公开数据源

目前面向公众免费开放的 IHO S-100 官方测试数据主要集中在 NOAA、德国 BSH 和国际海道测量组织（IHO）三个渠道，无需商业授权即可匿名下载。

NOAA 在 AWS Open Data Registry 上免费托管了两套持续更新的 S-100 开放数据桶，使用 HTTP 或 AWS CLI 匿名参数即可拉取。其中 `noaa-s102-pds` 提供 S-102 3.0.0 版本的高精度水深表面 HDF5 文件（`.h5`）及配套目录文件 `CATALOG.XML` [5]。另一套 `noaa-s111-pds` 提供 S-111 1.0.1 版本的表层海流预报 HDF5 网格文件与交换集压缩包，单块区域切片体积通常在 200 KB 左右，适合高频测试 [2]。

德国 BSH 维护了一台公开的 S-100 测试数据服务器，按产品规范提供了未加密的测试压缩包 [1]。该目录涵盖 S-101 电子海图、S-102 高精度水深、S-104 水位信息、S-111 表层海流、S-122 海洋保护区、S-125 助航服务、S-127 海事交通管理、S-128 航海产品目录和 S-131 海洋港湾基础设施，其中罗斯托克（Rostock）港区的多规范组合样本非常适合做多图层叠加测试 [1]。

IHO 官方在 GitHub 上维护着 S-100 资源汇总页 `S100Resources` 和 S-101 测试数据集仓库 `S-101-Test-Datasets` [6] [7]。前者汇集了英国海道测量局（UKHO）、法国海道测量局（Shom）、加拿大海道测量局（CHS）、德国 BSH 和 NOAA 发布的 S-101、S-102、S-104、S-111 与 S-124 样本入口 [6]。后者直接提供符合 S-101 2.0.0 规范与 S-164 测试标准的电子海图图幅文件 [7]。

在导入真实 S-100 样本时，需要留意投影坐标系的差异。实测 NOAA 的 S-102 样本（如 `102US004AK5SF262267.h5`）和德国 BSH 的 S-102、S-104 样本均在 HDF5 头部写入了 UTM 平面投影坐标（如 EPSG:32608 和 EPSG:32632，单位为米），而非 WGS84 经纬度。ChartPub 当前的 HDF5 解析器会对地理范围执行严格的 WGS84 经纬度校验，因此 WGS84 坐标的 S-111 与 S-122 文件可直接导入，UTM 投影的 S-102 和 S-104 样本则需要先转换为 WGS84 或后续在解析器中增加投影坐标转换后再导入。

## S-57 电子海图与 GeoJSON 数据源

美国 NOAA 海岸测量办公室每周免费发布全美海域的官方 S-57 电子海图（`.000`），提供按单个图幅、按州、按海岸警卫队辖区或全美打包下载 [8]。单州测试包体积适中，例如印第安纳州与伊利诺伊州数据包仅 1 至 2 MB，罗德岛州约 5 MB，全美打包文件约 762 MB [8]。美国陆军工程兵团（USACE）同时免费提供内河 S-57 电子海图（Inland ENC），可用于测试内河航道与船闸要素 [9]。

若部署环境未安装 GDAL/OGR 驱动，ChartPub 会校验 S-57 `.000` 文件的 ISO/IEC 8211 头结构，但不会在缺少真实坐标解码能力时伪造要素。此时建议在本地使用 GDAL 将 `.000` 文件转换为 GeoJSON 后上传，再由 ChartPub 发布为 WMS、WMTS 和 XYZ 瓦片服务。转换命令如下：

```bash
ogr2ogr -f GeoJSON -t_srs EPSG:4326 output_depare.geojson US2GRLAB.000 DEPARE
```

若希望跳过本地转换直接获取真实官方矢量海图，可以直接调用 NOAA ENC Direct to GIS 的公开 ArcGIS REST 接口 [4]。该接口支持按经纬度范围筛选水深区、等深线、浮标、灯标和沉船等独立图层，并直接在查询参数中指定 `f=geojson` 导出标准 WGS84 GeoJSON 文件，配套测试包中的纽约港样本即由此方式获取 [4]。

## GeoTIFF 与 MBTiles 栅格数据源

公开的海洋水深与海图 GeoTIFF 数据可从三个权威机构获取，全部支持按区域裁剪以控制文件体积。

欧盟 EMODnet 水深门户提供覆盖欧洲海域的高分辨率公开水深网格，并开放标准 OGC WMS 与 WCS 服务接口 [3]。向其 WMS 接口传入 `SRS=EPSG:4326` 和 `FORMAT=image/geotiff` 参数即可按指定经纬度框直接下载带有地理配准标签的 WGS84 GeoTIFF 文件，单张样本可控制在 1 MB 以内 [3]。

全球海底地形图（GEBCO）在公共领域协议下提供全球 15 弧秒分辨率的水深数据，支持在官方下载页自定义任意经纬度矩形区域，并直接选择 Data GeoTIFF 格式导出 [10]。新西兰土地信息局（LINZ）则开放了新西兰及南太平洋海域的官方地理配准纸质海图 GeoTIFF 与水文矢量图层，适合测试传统扫描海图的瓦片发布效果 [11]。

对于 MBTiles 离线瓦片包，NOAA 海图显示服务（NCDS）每周基于最新官方 ENC 数据生成分区域离线 `.mbtiles` 栅格包 [12]。用户在地图界面点选目标海域并下载 Baseline 链接即可获得标准 `.mbtiles` 文件 [12]。需要注意 ChartPub 默认单文件上传上限为 50 MB，测试时应挑选小区域海域包，或用 `gdal_translate` 将超大区域的 GeoTIFF 与 MBTiles 裁剪至 50 MB 以内。

## 在 ChartPub 中导入与验证

下载或解压测试数据后，按以下步骤即可完成全链路功能验证。

1. 使用管理员账号登录 ChartPub 后台，进入数据管理页面，点击上传按钮并依次导入解压后的 `.geojson`、`.tif`、`.h5` 和 `.zip` 样本文件。
2. 等待系统解析完成，确认数据集列表中已自动识别格式（GeoJSON、GeoTIFF、S-111、S-122）、要素数量与 WGS84 边界框。
3. 在服务发布页面为刚导入的数据集开启 WMS、WMTS 和 XYZ 瓦片服务，并在内置地图预览窗口点击定位按钮缩放至对应海域（纽约港、波罗的海或北海）。
4. 使用 QGIS 或浏览器分别请求生成的 `GetCapabilities`、`GetMap` 与 `/tiles/{z}/{x}/{y}.png` 端点，检查瓦片渲染与透明通道表现。

上述公开测试数据集仅用于海图发布系统的软件研发、格式解析与地图渲染测试，严禁用于实际船舶航行决策。

## References

[1]: https://linchart60.bsh.de/chartserver/S-100/index.html "BSH Germany S-100 Test Data Server"
[2]: https://noaa-s111-pds.s3.amazonaws.com/README.html "NOAA S-111 Surface Water Currents on AWS Open Data"
[3]: https://portal.emodnet-bathymetry.eu/ "EMODnet Bathymetry Portal and OGC Web Services"
[4]: https://encdirect.noaa.gov/arcgis/rest/services/encdirect/enc_harbour/MapServer "NOAA Office of Coast Survey ENC Direct to GIS Harbour MapServer"
[5]: https://noaa-s102-pds.s3.amazonaws.com/README.html "NOAA S-102 Bathymetric Surface on AWS Open Data"
[6]: https://iho-ohi.github.io/S100Resources/ "IHO S-100 Official Resources and Test Datasets Directory"
[7]: https://github.com/iho-ohi/S-101-Test-Datasets "IHO Official S-101 Test Datasets Repository on GitHub"
[8]: https://charts.noaa.gov/ENCs/ENCs.shtml "NOAA Electronic Navigational Charts Weekly Downloads"
[9]: https://ienccloud.us/ienc_s57.html "USACE Inland Electronic Navigational Charts S-57 Downloads"
[10]: https://download.gebco.net/ "GEBCO Gridded Bathymetry Data Download Application"
[11]: https://www.linz.govt.nz/products-services/charts/where-find-charts "LINZ Open Nautical Charts and Hydrographic Data"
[12]: https://distribution.charts.noaa.gov/ncds/index.html "NOAA Chart Display Service MBTiles Download"
