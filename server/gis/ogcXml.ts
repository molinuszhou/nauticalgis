import type { ChartDataset, GisService } from "../../drizzle/schema";
import { S57_LAYERS } from "../../shared/nautical";
import { lonLatToMercator } from "./projections";

function esc(val: string | number | null | undefined): string {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * OGC WMS ServiceExceptionReport XML (1.1.1 & 1.3.0)
 */
export function buildWmsExceptionXml(
  code: string,
  message: string,
  version = "1.3.0"
): string {
  if (version.startsWith("1.1")) {
    return `<?xml version="1.0" encoding="UTF-8"?>
<ServiceExceptionReport version="1.1.1">
  <ServiceException code="${esc(code)}">${esc(message)}</ServiceException>
</ServiceExceptionReport>`;
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<ServiceExceptionReport version="1.3.0" xmlns="http://www.opengis.net/ogc">
  <ServiceException code="${esc(code)}">${esc(message)}</ServiceException>
</ServiceExceptionReport>`;
}

/**
 * OGC OWS 1.1 ExceptionReport XML (WMTS / WFS)
 */
export function buildOwsExceptionXml(
  exceptionCode: string,
  message: string,
  locator?: string
): string {
  const locAttr = locator ? ` locator="${esc(locator)}"` : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<ows:ExceptionReport xmlns:ows="http://www.opengis.net/ows/1.1" version="1.1.0">
  <ows:Exception exceptionCode="${esc(exceptionCode)}"${locAttr}>
    <ows:ExceptionText>${esc(message)}</ows:ExceptionText>
  </ows:Exception>
</ows:ExceptionReport>`;
}

/**
 * Generate OGC WMS 1.3.0 / 1.1.1 GetCapabilities XML
 */
export function buildWmsCapabilitiesXml(
  service: GisService,
  dataset: ChartDataset,
  baseUrl: string,
  version = "1.3.0"
): string {
  const endpoint = `${baseUrl}/api/gis/wms/${service.serviceCode}`;
  const [minMx, minMy] = lonLatToMercator(dataset.bboxMinLon, dataset.bboxMinLat);
  const [maxMx, maxMy] = lonLatToMercator(dataset.bboxMaxLon, dataset.bboxMaxLat);

  const enabledSet = new Set(service.enabledLayers);
  const subLayers = S57_LAYERS.filter(l => enabledSet.has(l.code));

  const subLayersXml = subLayers
    .map(
      l => `      <Layer queryable="1">
        <Name>${esc(l.code)}</Name>
        <Title>${esc(l.nameZh)} (${esc(l.nameEn)})</Title>
        <Abstract>${esc(l.description)}</Abstract>
      </Layer>`
    )
    .join("\n");

  if (version.startsWith("1.1")) {
    return `<?xml version="1.0" encoding="UTF-8"?>
<WMT_MS_Capabilities version="1.1.1">
  <Service>
    <Name>OGC:WMS</Name>
    <Title>${esc(service.title)}</Title>
    <Abstract>${esc(service.abstract || dataset.description || "Nautical Chart WMS Service")}</Abstract>
    <OnlineResource xmlns:xlink="http://www.w3.org/1999/xlink" xlink:type="simple" xlink:href="${esc(endpoint)}"/>
  </Service>
  <Capability>
    <Request>
      <GetCapabilities>
        <Format>application/vnd.ogc.wms_xml</Format>
        <DCPType><HTTP><Get><OnlineResource xmlns:xlink="http://www.w3.org/1999/xlink" xlink:type="simple" xlink:href="${esc(endpoint)}?"/></Get></HTTP></DCPType>
      </GetCapabilities>
      <GetMap>
        <Format>image/png</Format>
        <Format>image/svg+xml</Format>
        <DCPType><HTTP><Get><OnlineResource xmlns:xlink="http://www.w3.org/1999/xlink" xlink:type="simple" xlink:href="${esc(endpoint)}?"/></Get></HTTP></DCPType>
      </GetMap>
      <GetFeatureInfo>
        <Format>application/json</Format>
        <Format>text/html</Format>
        <Format>text/plain</Format>
        <DCPType><HTTP><Get><OnlineResource xmlns:xlink="http://www.w3.org/1999/xlink" xlink:type="simple" xlink:href="${esc(endpoint)}?"/></Get></HTTP></DCPType>
      </GetFeatureInfo>
    </Request>
    <Exception>
      <Format>application/vnd.ogc.se_xml</Format>
    </Exception>
    <Layer queryable="1">
      <Name>${esc(service.serviceCode)}</Name>
      <Title>${esc(service.title)}</Title>
      <SRS>EPSG:3857</SRS>
      <SRS>EPSG:4326</SRS>
      <LatLonBoundingBox minx="${dataset.bboxMinLon}" miny="${dataset.bboxMinLat}" maxx="${dataset.bboxMaxLon}" maxy="${dataset.bboxMaxLat}"/>
      <BoundingBox SRS="EPSG:3857" minx="${minMx.toFixed(2)}" miny="${minMy.toFixed(2)}" maxx="${maxMx.toFixed(2)}" maxy="${maxMy.toFixed(2)}"/>
      <Style><Name>day</Name><Title>S-52 Day Palette</Title></Style>
      <Style><Name>dusk</Name><Title>S-52 Dusk Palette</Title></Style>
      <Style><Name>night</Name><Title>S-52 Night Palette</Title></Style>
${subLayersXml}
    </Layer>
  </Capability>
</WMT_MS_Capabilities>`;
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<WMS_Capabilities version="1.3.0" xmlns="http://www.opengis.net/wms" xmlns:xlink="http://www.w3.org/1999/xlink">
  <Service>
    <Name>WMS</Name>
    <Title>${esc(service.title)}</Title>
    <Abstract>${esc(service.abstract || dataset.description || "IHO S-57/S-52 Nautical Chart Web Map Service")}</Abstract>
    <KeywordList>
      <Keyword>ENC</Keyword>
      <Keyword>S-57</Keyword>
      <Keyword>S-52</Keyword>
      <Keyword>Nautical Chart</Keyword>
      <Keyword>${esc(dataset.code)}</Keyword>
    </KeywordList>
    <OnlineResource xlink:type="simple" xlink:href="${esc(endpoint)}"/>
    <ContactInformation>
      <ContactPersonPrimary>
        <ContactPerson>Hydrographic Data Operations</ContactPerson>
        <ContactOrganization>${esc(dataset.agency)}</ContactOrganization>
      </ContactPersonPrimary>
    </ContactInformation>
  </Service>
  <Capability>
    <Request>
      <GetCapabilities>
        <Format>text/xml</Format>
        <DCPType><HTTP><Get><OnlineResource xlink:type="simple" xlink:href="${esc(endpoint)}?"/></Get></HTTP></DCPType>
      </GetCapabilities>
      <GetMap>
        <Format>image/png</Format>
        <Format>image/svg+xml</Format>
        <DCPType><HTTP><Get><OnlineResource xlink:type="simple" xlink:href="${esc(endpoint)}?"/></Get></HTTP></DCPType>
      </GetMap>
      <GetFeatureInfo>
        <Format>application/json</Format>
        <Format>text/html</Format>
        <Format>text/plain</Format>
        <DCPType><HTTP><Get><OnlineResource xlink:type="simple" xlink:href="${esc(endpoint)}?"/></Get></HTTP></DCPType>
      </GetFeatureInfo>
    </Request>
    <Exception>
      <Format>XML</Format>
    </Exception>
    <Layer queryable="1">
      <Name>${esc(service.serviceCode)}</Name>
      <Title>${esc(service.title)}</Title>
      <Abstract>Chart Cell ${esc(dataset.code)} | Scale 1:${dataset.compilationScale} | Version ${esc(dataset.version)}</Abstract>
      <CRS>EPSG:3857</CRS>
      <CRS>EPSG:4326</CRS>
      <EX_GeographicBoundingBox>
        <westBoundLongitude>${dataset.bboxMinLon}</westBoundLongitude>
        <eastBoundLongitude>${dataset.bboxMaxLon}</eastBoundLongitude>
        <southBoundLatitude>${dataset.bboxMinLat}</southBoundLatitude>
        <northBoundLatitude>${dataset.bboxMaxLat}</northBoundLatitude>
      </EX_GeographicBoundingBox>
      <BoundingBox CRS="EPSG:3857" minx="${minMx.toFixed(2)}" miny="${minMy.toFixed(2)}" maxx="${maxMx.toFixed(2)}" maxy="${maxMy.toFixed(2)}"/>
      <BoundingBox CRS="EPSG:4326" minx="${dataset.bboxMinLat}" miny="${dataset.bboxMinLon}" maxx="${dataset.bboxMaxLat}" maxy="${dataset.bboxMaxLon}"/>
      <Style><Name>day</Name><Title>S-52 Day Palette</Title></Style>
      <Style><Name>dusk</Name><Title>S-52 Dusk Palette</Title></Style>
      <Style><Name>night</Name><Title>S-52 Night Palette</Title></Style>
${subLayersXml}
    </Layer>
  </Capability>
</WMS_Capabilities>`;
}

/**
 * Generate OGC WMTS 1.0.0 GetCapabilities XML
 */
export function buildWmtsCapabilitiesXml(
  service: GisService,
  dataset: ChartDataset,
  baseUrl: string
): string {
  const endpoint = `${baseUrl}/api/gis/wmts/${service.serviceCode}`;

  const mercatorMatrices: string[] = [];
  const tileDim = service.tileSize || 256;
  const scaleFactor = tileDim / 256;
  for (let z = service.minZoom; z <= service.maxZoom; z++) {
    const scaleDenom = ((559082264.0287178 / scaleFactor) / Math.pow(2, z)).toFixed(6);
    const dim = Math.pow(2, z);
    mercatorMatrices.push(`      <TileMatrix>
        <ows:Identifier>${z}</ows:Identifier>
        <ScaleDenominator>${scaleDenom}</ScaleDenominator>
        <TopLeftCorner>-20037508.342789244 20037508.342789244</TopLeftCorner>
        <TileWidth>${tileDim}</TileWidth>
        <TileHeight>${tileDim}</TileHeight>
        <MatrixWidth>${dim}</MatrixWidth>
        <MatrixHeight>${dim}</MatrixHeight>
      </TileMatrix>`);
  }

  const crs84Matrices: string[] = [];
  for (let z = service.minZoom; z <= service.maxZoom; z++) {
    const scaleDenom = ((279541132.0143589 / scaleFactor) / Math.pow(2, z)).toFixed(6);
    crs84Matrices.push(`      <TileMatrix>
        <ows:Identifier>${z}</ows:Identifier>
        <ScaleDenominator>${scaleDenom}</ScaleDenominator>
        <TopLeftCorner>-180.0 90.0</TopLeftCorner>
        <TileWidth>${tileDim}</TileWidth>
        <TileHeight>${tileDim}</TileHeight>
        <MatrixWidth>${Math.pow(2, z + 1)}</MatrixWidth>
        <MatrixHeight>${Math.pow(2, z)}</MatrixHeight>
      </TileMatrix>`);
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<Capabilities xmlns="http://www.opengis.net/wmts/1.0"
  xmlns:ows="http://www.opengis.net/ows/1.1"
  xmlns:xlink="http://www.w3.org/1999/xlink"
  version="1.0.0">
  <ows:ServiceIdentification>
    <ows:Title>${esc(service.title)}</ows:Title>
    <ows:Abstract>${esc(service.abstract || dataset.description || "OGC WMTS Nautical Chart Tile Pyramid Service")}</ows:Abstract>
    <ows:ServiceType>OGC WMTS</ows:ServiceType>
    <ows:ServiceTypeVersion>1.0.0</ows:ServiceTypeVersion>
  </ows:ServiceIdentification>
  <ows:OperationsMetadata>
    <ows:Operation name="GetCapabilities">
      <ows:DCP><ows:HTTP><ows:Get xlink:href="${esc(endpoint)}?"><ows:Constraint name="GetEncoding"><ows:AllowedValues><ows:Value>KVP</ows:Value></ows:AllowedValues></ows:Constraint></ows:Get></ows:HTTP></ows:DCP>
    </ows:Operation>
    <ows:Operation name="GetTile">
      <ows:DCP><ows:HTTP><ows:Get xlink:href="${esc(endpoint)}?"><ows:Constraint name="GetEncoding"><ows:AllowedValues><ows:Value>KVP</ows:Value></ows:AllowedValues></ows:Constraint></ows:Get></ows:HTTP></ows:DCP>
    </ows:Operation>
  </ows:OperationsMetadata>
  <Contents>
    <Layer>
      <ows:Title>${esc(service.title)}</ows:Title>
      <ows:Identifier>${esc(service.serviceCode)}</ows:Identifier>
      <ows:WGS84BoundingBox>
        <ows:LowerCorner>${dataset.bboxMinLon} ${dataset.bboxMinLat}</ows:LowerCorner>
        <ows:UpperCorner>${dataset.bboxMaxLon} ${dataset.bboxMaxLat}</ows:UpperCorner>
      </ows:WGS84BoundingBox>
      <Style isDefault="true">
        <ows:Identifier>${esc(service.s52Palette)}</ows:Identifier>
      </Style>
      <Format>image/png</Format>
      <TileMatrixSetLink><TileMatrixSet>WebMercatorQuad</TileMatrixSet></TileMatrixSetLink>
      <TileMatrixSetLink><TileMatrixSet>WorldCRS84Quad</TileMatrixSet></TileMatrixSetLink>
      <ResourceURL format="image/png" resourceType="tile" template="${esc(endpoint)}/{TileMatrixSet}/{TileMatrix}/{TileRow}/{TileCol}.png"/>
    </Layer>
    <TileMatrixSet>
      <ows:Identifier>WebMercatorQuad</ows:Identifier>
      <ows:SupportedCRS>urn:ogc:def:crs:EPSG::3857</ows:SupportedCRS>
${mercatorMatrices.join("\n")}
    </TileMatrixSet>
    <TileMatrixSet>
      <ows:Identifier>WorldCRS84Quad</ows:Identifier>
      <ows:SupportedCRS>urn:ogc:def:crs:OGC:1.3:CRS84</ows:SupportedCRS>
${crs84Matrices.join("\n")}
    </TileMatrixSet>
  </Contents>
</Capabilities>`;
}

/**
 * Generate Mapbox TileJSON 3.0.0 metadata document
 */
export function buildTileJson(
  service: GisService,
  dataset: ChartDataset,
  baseUrl: string,
  apiKey?: string
) {
  const rawCenterLon = (dataset.bboxMinLon + dataset.bboxMaxLon) / 2;
  const rawCenterLat = (dataset.bboxMinLat + dataset.bboxMaxLat) / 2;
  const centerLon = Math.min(dataset.bboxMaxLon, Math.max(dataset.bboxMinLon, Number(rawCenterLon.toFixed(6))));
  const centerLat = Math.min(dataset.bboxMaxLat, Math.max(dataset.bboxMinLat, Number(rawCenterLat.toFixed(6))));
  const defaultZoom = Math.min(
    service.maxZoom,
    Math.max(service.minZoom, Math.round((service.minZoom + service.maxZoom) / 2))
  );
  const keySuffix = apiKey ? `?api_key=${encodeURIComponent(apiKey)}` : "";
  const keyAmp = apiKey ? `&api_key=${encodeURIComponent(apiKey)}` : "";
  const actualFormat = "png";
  const tileTemplates = service.enableXyz
    ? [`${baseUrl}/api/gis/xyz/${service.serviceCode}/{z}/{x}/{y}.${actualFormat}${keySuffix}`]
    : service.enableTms
      ? [`${baseUrl}/api/gis/tms/${service.serviceCode}/{z}/{x}/{y}.${actualFormat}${keySuffix}`]
      : [];

  return {
    tilejson: "3.0.0",
    id: service.serviceCode,
    name: service.title,
    description: service.abstract || dataset.description || "",
    version: `${dataset.version}-${dataset.edition}.${dataset.updateNumber}`,
    attribution: dataset.agency,
    scheme: service.enableXyz ? "xyz" : "tms",
    format: actualFormat,
    tiles: tileTemplates,
    ...(service.enableTms
      ? { tms: [`${baseUrl}/api/gis/tms/${service.serviceCode}/{z}/{x}/{y}.${actualFormat}${keySuffix}`] }
      : {}),
    ...(service.enableWms ? { wms: `${baseUrl}/api/gis/wms/${service.serviceCode}${keySuffix}` } : {}),
    ...(service.enableWmts
      ? { wmts: `${baseUrl}/api/gis/wmts/${service.serviceCode}?SERVICE=WMTS&REQUEST=GetCapabilities${keyAmp}` }
      : {}),
    ...(service.enableWfs
      ? { wfs: `${baseUrl}/api/gis/wfs/${service.serviceCode}?SERVICE=WFS&REQUEST=GetFeature${keyAmp}` }
      : {}),
    minzoom: service.minZoom,
    maxzoom: service.maxZoom,
    bounds: [
      dataset.bboxMinLon,
      dataset.bboxMinLat,
      dataset.bboxMaxLon,
      dataset.bboxMaxLat,
    ],
    center: [centerLon, centerLat, defaultZoom],
    s52: {
      palette: service.s52Palette,
      safetyContour: service.safetyContour,
      enabledLayers: service.enabledLayers,
    },
  };
}

/**
 * Generate OSGeo TMS tilemapresource.xml
 */
export function buildTmsResourceXml(
  service: GisService,
  dataset: ChartDataset,
  baseUrl: string
): string {
  const hrefBase = `${baseUrl}/api/gis/tms/${service.serviceCode}`;
  const [minMx, minMy] = lonLatToMercator(dataset.bboxMinLon, dataset.bboxMinLat);
  const [maxMx, maxMy] = lonLatToMercator(dataset.bboxMaxLon, dataset.bboxMaxLat);
  const sets: string[] = [];
  for (let z = service.minZoom; z <= service.maxZoom; z++) {
    const unitsPerPixel = (156543.03392804097 / Math.pow(2, z)).toFixed(8);
    sets.push(
      `    <TileSet href="${esc(hrefBase)}/${z}" units-per-pixel="${unitsPerPixel}" order="${z}"/>`
    );
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<TileMap version="1.0.0" tilemapservice="${esc(baseUrl)}/api/gis/tms">
  <Title>${esc(service.title)}</Title>
  <Abstract>${esc(service.abstract || dataset.description || "")}</Abstract>
  <SRS>EPSG:3857</SRS>
  <BoundingBox minx="${minMx.toFixed(2)}" miny="${minMy.toFixed(2)}" maxx="${maxMx.toFixed(2)}" maxy="${maxMy.toFixed(2)}"/>
  <Origin x="-20037508.342789244" y="-20037508.342789244"/>
  <TileFormat width="${service.tileSize}" height="${service.tileSize}" mime-type="image/png" extension="png"/>
  <TileSets profile="mercator">
${sets.join("\n")}
  </TileSets>
</TileMap>`;
}

/**
 * Generate OGC WFS 2.0.0 GetCapabilities XML
 */
export function buildWfsCapabilitiesXml(
  service: GisService,
  dataset: ChartDataset,
  baseUrl: string
): string {
  const endpoint = `${baseUrl}/api/gis/wfs/${service.serviceCode}`;
  const enabledSet = new Set(service.enabledLayers);
  const featureTypes = S57_LAYERS.filter(l => enabledSet.has(l.code))
    .map(
      l => `    <wfs:FeatureType>
      <wfs:Name>${esc(l.code)}</wfs:Name>
      <wfs:Title>${esc(l.nameZh)} (${esc(l.nameEn)})</wfs:Title>
      <wfs:DefaultCRS>urn:ogc:def:crs:EPSG::4326</wfs:DefaultCRS>
      <ows:WGS84BoundingBox>
        <ows:LowerCorner>${dataset.bboxMinLon} ${dataset.bboxMinLat}</ows:LowerCorner>
        <ows:UpperCorner>${dataset.bboxMaxLon} ${dataset.bboxMaxLat}</ows:UpperCorner>
      </ows:WGS84BoundingBox>
    </wfs:FeatureType>`
    )
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<wfs:WFS_Capabilities version="2.0.0"
  xmlns:wfs="http://www.opengis.net/wfs/2.0"
  xmlns:ows="http://www.opengis.net/ows/1.1"
  xmlns:xlink="http://www.w3.org/1999/xlink">
  <ows:ServiceIdentification>
    <ows:Title>${esc(service.title)} - WFS</ows:Title>
    <ows:Abstract>${esc(service.abstract || "OGC WFS 2.0.0 Nautical Chart Vector Service")}</ows:Abstract>
    <ows:ServiceType>WFS</ows:ServiceType>
    <ows:ServiceTypeVersion>2.0.0</ows:ServiceTypeVersion>
  </ows:ServiceIdentification>
  <ows:OperationsMetadata>
    <ows:Operation name="GetCapabilities">
      <ows:DCP><ows:HTTP><ows:Get xlink:href="${esc(endpoint)}?"/></ows:HTTP></ows:DCP>
    </ows:Operation>
    <ows:Operation name="GetFeature">
      <ows:DCP><ows:HTTP><ows:Get xlink:href="${esc(endpoint)}?"/></ows:HTTP></ows:DCP>
    </ows:Operation>
    <ows:Operation name="DescribeFeatureType">
      <ows:DCP><ows:HTTP><ows:Get xlink:href="${esc(endpoint)}?"/></ows:HTTP></ows:DCP>
    </ows:Operation>
  </ows:OperationsMetadata>
  <wfs:FeatureTypeList>
${featureTypes}
  </wfs:FeatureTypeList>
</wfs:WFS_Capabilities>`;
}
