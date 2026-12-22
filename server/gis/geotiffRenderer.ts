import fs from "node:fs";
import zlib from "node:zlib";
import type { S52Palette, S52RenderOptions } from "../../shared/nautical";
import { mercatorToLonLat, lonLatToMercator, projectFromWgs84, parseUtmEpsg, type BBox } from "./projections";

const MAX_RASTER_PIXELS = 16_000_000;
const MAX_CACHE_RASTERS = 6;
const MAX_CACHE_BYTES = 64 * 1024 * 1024; // 64 MiB

// ============================================================================
// Minimal Spec-Compliant RGBA PNG Encoder (CRC-32 + zlib.deflateSync)
// ============================================================================

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const len = data.length;
  const out = Buffer.allocUnsafe(len + 12);
  out.writeUInt32BE(len, 0);
  out.write(type, 4, 4, "ascii");
  Buffer.from(data.buffer, data.byteOffset, data.byteLength).copy(out, 8);
  const crc = crc32(out.subarray(4, len + 8));
  out.writeUInt32BE(crc, len + 8);
  return out;
}

export function encodeRgbaPng(rgba: Uint8Array, width: number, height: number): Buffer {
  const stride = width * 4;
  const raw = Buffer.allocUnsafe((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter type 0 (None)
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), rowStart + 1);
  }
  const idat = zlib.deflateSync(raw, { level: 6 });

  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([sig, pngChunk("IHDR", ihdr), pngChunk("IDAT", idat), pngChunk("IEND", new Uint8Array(0))]);
}

// ============================================================================
// Classic GeoTIFF Decoder (II / MM, Strips & Tiles, Uncompressed/Deflate/PackBits)
// ============================================================================

export interface DecodedGeoTiff {
  width: number;
  height: number;
  crs: string;
  samplesPerPixel: number;
  photometric: number;
  isNumericDem: boolean;
  isElevationNegativeDown: boolean;
  rgba?: Uint8Array;
  dem?: Float32Array;
  nodata: number | null;
  // Affine: mx = a*col + b*row + c, my = d*col + e*row + f
  gt: [number, number, number, number, number, number];
  invGt: [number, number, number, number, number, number];
  byteSize: number;
}

function decodePackBits(src: Uint8Array, expectedLen: number): Uint8Array {
  const out = new Uint8Array(expectedLen);
  let i = 0;
  let o = 0;
  while (i < src.length && o < expectedLen) {
    const header = (src[i++] << 24) >> 24; // signed int8
    if (header >= 0) {
      const count = header + 1;
      for (let k = 0; k < count && i < src.length && o < expectedLen; k++) {
        out[o++] = src[i++];
      }
    } else if (header !== -128) {
      const count = 1 - header;
      const val = i < src.length ? src[i++] : 0;
      for (let k = 0; k < count && o < expectedLen; k++) {
        out[o++] = val;
      }
    }
  }
  return out;
}

function applyHorizontalPredictor(
  buf: Uint8Array,
  rowCount: number,
  rowWidth: number,
  samples: number,
  bytesPerSample: number
) {
  if (bytesPerSample === 1) {
    const rowBytes = rowWidth * samples;
    for (let r = 0; r < rowCount; r++) {
      const base = r * rowBytes;
      for (let i = samples; i < rowBytes && base + i < buf.length; i++) {
        buf[base + i] = (buf[base + i] + buf[base + i - samples]) & 0xff;
      }
    }
  } else if (bytesPerSample === 2) {
    const rowBytes = rowWidth * samples * 2;
    const step = samples * 2;
    for (let r = 0; r < rowCount; r++) {
      const base = r * rowBytes;
      for (let c = step; c + 1 < rowBytes && base + c + 1 < buf.length; c += 2) {
        // Big-endian predictor fallback isn't needed for standard TIFFs; LE sample sum:
        const cur = buf[base + c] | (buf[base + c + 1] << 8);
        const prev = buf[base + c - step] | (buf[base + c - step + 1] << 8);
        const sum = (cur + prev) & 0xffff;
        buf[base + c] = sum & 0xff;
        buf[base + c + 1] = (sum >> 8) & 0xff;
      }
    }
  }
}

function readTagTypeByteSize(type: number): number {
  switch (type) {
    case 1: // BYTE
    case 2: // ASCII
    case 6: // SBYTE
    case 7: // UNDEFINED
      return 1;
    case 3: // SHORT
    case 8: // SSHORT
      return 2;
    case 4: // LONG
    case 9: // SLONG
    case 11: // FLOAT
      return 4;
    case 5: // RATIONAL
    case 10: // SRATIONAL
    case 12: // DOUBLE
      return 8;
    default:
      return 1;
  }
}

function decompressBlock(
  raw: Uint8Array,
  compression: number,
  expectedLen: number,
  predictor: number,
  blockRows: number,
  blockWidth: number,
  samplesInBlock: number,
  bytesPerSample: number
): Uint8Array {
  let out: Uint8Array;
  if (compression === 1) {
    out = raw;
  } else if (compression === 8 || compression === 32946) {
    const inflated = zlib.inflateSync(raw);
    out = new Uint8Array(inflated.buffer, inflated.byteOffset, inflated.byteLength);
  } else if (compression === 32773) {
    out = decodePackBits(raw, expectedLen);
  } else {
    throw new Error(`暂不支持的 GeoTIFF 压缩方式: ${compression}（支持无压缩/Deflate/PackBits）`);
  }

  if (predictor === 2 && (bytesPerSample === 1 || bytesPerSample === 2)) {
    const copy = new Uint8Array(out);
    applyHorizontalPredictor(copy, blockRows, blockWidth, samplesInBlock, bytesPerSample);
    return copy;
  }
  return out;
}

function readSampleValue(
  buf: Uint8Array,
  offset: number,
  bits: number,
  sampleFormat: number,
  le: boolean
): number {
  if (offset >= buf.length) return Number.NaN;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (bits === 8) {
    return sampleFormat === 2 ? view.getInt8(offset) : view.getUint8(offset);
  }
  if (bits === 16 && offset + 2 <= buf.length) {
    return sampleFormat === 2 ? view.getInt16(offset, le) : view.getUint16(offset, le);
  }
  if (bits === 32 && offset + 4 <= buf.length) {
    if (sampleFormat === 3) return view.getFloat32(offset, le);
    return sampleFormat === 2 ? view.getInt32(offset, le) : view.getUint32(offset, le);
  }
  if (bits === 64 && offset + 8 <= buf.length && sampleFormat === 3) {
    return view.getFloat64(offset, le);
  }
  return view.getUint8(offset);
}

function readTagNumbers(
  buffer: Buffer,
  type: number,
  count: number,
  inlineOffset: number,
  le: boolean
): number[] {
  const elemSize = readTagTypeByteSize(type);
  const totalBytes = elemSize * count;
  const start = totalBytes <= 4 ? inlineOffset : le ? buffer.readUInt32LE(inlineOffset) : buffer.readUInt32BE(inlineOffset);
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    const off = start + i * elemSize;
    if (off + elemSize > buffer.length) break;
    if (type === 3) out.push(le ? buffer.readUInt16LE(off) : buffer.readUInt16BE(off));
    else if (type === 4) out.push(le ? buffer.readUInt32LE(off) : buffer.readUInt32BE(off));
    else if (type === 12) out.push(le ? buffer.readDoubleLE(off) : buffer.readDoubleBE(off));
    else if (type === 1 || type === 7) out.push(buffer.readUInt8(off));
    else if (type === 5) {
      const num = le ? buffer.readUInt32LE(off) : buffer.readUInt32BE(off);
      const den = le ? buffer.readUInt32LE(off + 4) : buffer.readUInt32BE(off + 4);
      out.push(den !== 0 ? num / den : 0);
    }
  }
  return out;
}

export function decodeGeoTiff(buffer: Buffer): DecodedGeoTiff {
  if (buffer.length < 16) throw new Error("GeoTIFF 文件体积过小");
  const byteOrder = buffer.subarray(0, 2).toString("ascii");
  if (byteOrder !== "II" && byteOrder !== "MM") throw new Error("无效的 TIFF 字节序标记");
  const le = byteOrder === "II";
  const readU16 = (off: number) => (le ? buffer.readUInt16LE(off) : buffer.readUInt16BE(off));
  const readU32 = (off: number) => (le ? buffer.readUInt32LE(off) : buffer.readUInt32BE(off));
  if (readU16(2) !== 42) throw new Error("仅支持 Classic GeoTIFF (magic=42)");

  const ifdOffset = readU32(4);
  if (ifdOffset <= 0 || ifdOffset + 2 > buffer.length) throw new Error("GeoTIFF IFD 偏移无效");
  const entryCount = readU16(ifdOffset);

  let width = 0;
  let height = 0;
  let bitsPerSample: number[] = [8];
  let compression = 1;
  let photometric = 2;
  let samplesPerPixel = 1;
  let rowsPerStrip = 0;
  let planarConfig = 1;
  let predictor = 1;
  let sampleFormats: number[] = [1];
  let colorMap: number[] | null = null;
  let stripOffsets: number[] = [];
  let stripByteCounts: number[] = [];
  let tileWidth = 0;
  let tileLength = 0;
  let tileOffsets: number[] = [];
  let tileByteCounts: number[] = [];
  let pixelScale: number[] | null = null;
  let tiePoint: number[] | null = null;
  let modelTransform: number[] | null = null;
  let nodata: number | null = null;
  let crs = "EPSG:4326";

  for (let i = 0; i < entryCount; i++) {
    const off = ifdOffset + 2 + i * 12;
    if (off + 12 > buffer.length) break;
    const tag = readU16(off);
    const type = readU16(off + 2);
    const count = readU32(off + 4);
    const valOff = off + 8;

    const firstNum = () => readTagNumbers(buffer, type, 1, valOff, le)[0] ?? 0;

    if (tag === 256) width = firstNum();
    else if (tag === 257) height = firstNum();
    else if (tag === 258) bitsPerSample = readTagNumbers(buffer, type, count, valOff, le);
    else if (tag === 259) compression = firstNum();
    else if (tag === 262) photometric = firstNum();
    else if (tag === 273) stripOffsets = readTagNumbers(buffer, type, count, valOff, le);
    else if (tag === 277) samplesPerPixel = firstNum();
    else if (tag === 278) rowsPerStrip = firstNum();
    else if (tag === 279) stripByteCounts = readTagNumbers(buffer, type, count, valOff, le);
    else if (tag === 284) planarConfig = firstNum();
    else if (tag === 317) predictor = firstNum();
    else if (tag === 320) colorMap = readTagNumbers(buffer, type, count, valOff, le);
    else if (tag === 322) tileWidth = firstNum();
    else if (tag === 323) tileLength = firstNum();
    else if (tag === 324) tileOffsets = readTagNumbers(buffer, type, count, valOff, le);
    else if (tag === 325) tileByteCounts = readTagNumbers(buffer, type, count, valOff, le);
    else if (tag === 339) sampleFormats = readTagNumbers(buffer, type, count, valOff, le);
    else if (tag === 33550 && count >= 2) pixelScale = readTagNumbers(buffer, type, count, valOff, le);
    else if (tag === 33922 && count >= 6) tiePoint = readTagNumbers(buffer, type, count, valOff, le);
    else if (tag === 34264 && count >= 16) modelTransform = readTagNumbers(buffer, type, 16, valOff, le);
    else if (tag === 34735 && count >= 4) {
      const keys = readTagNumbers(buffer, type, count, valOff, le);
      const numKeys = keys[3] ?? 0;
      for (let k = 0; k < numKeys; k++) {
        const base = 4 + k * 4;
        const keyId = keys[base];
        const tiffTagLoc = keys[base + 1];
        const keyVal = keys[base + 3];
        if (tiffTagLoc === 0) {
          if (keyId === 3072 && keyVal > 0 && keyVal !== 32767) crs = `EPSG:${keyVal}`;
          else if (keyId === 2048 && keyVal === 4326 && crs === "EPSG:4326") crs = "EPSG:4326";
        }
      }
    } else if (tag === 42113 && count > 0) {
      const start = count <= 4 ? valOff : readU32(valOff);
      if (start + count <= buffer.length) {
        const str = buffer.subarray(start, start + count).toString("ascii").replace(/\0+$/, "").trim();
        const num = Number(str);
        if (str !== "" && Number.isFinite(num)) nodata = num;
      }
    }
  }

  if (width <= 0 || height <= 0) throw new Error("GeoTIFF 缺少有效的宽高标签");
  const totalPixels = width * height;
  if (totalPixels > MAX_RASTER_PIXELS) {
    throw new Error(`GeoTIFF 像元数 (${totalPixels.toLocaleString()}) 超过解码上限 (${MAX_RASTER_PIXELS.toLocaleString()})`);
  }

  // Compute affine geotransform
  let gt: [number, number, number, number, number, number];
  if (modelTransform && modelTransform.length >= 16) {
    gt = [
      modelTransform[0],
      modelTransform[1],
      modelTransform[3],
      modelTransform[4],
      modelTransform[5],
      modelTransform[7],
    ];
  } else if (pixelScale && tiePoint && pixelScale[0] > 0 && pixelScale[1] > 0) {
    const originX = tiePoint[3] - tiePoint[0] * pixelScale[0];
    const originY = tiePoint[4] + tiePoint[1] * pixelScale[1];
    gt = [pixelScale[0], 0, originX, 0, -pixelScale[1], originY];
  } else {
    throw new Error("GeoTIFF 缺少地理配准变换信息");
  }

  const det = gt[0] * gt[4] - gt[1] * gt[3];
  if (!Number.isFinite(det) || Math.abs(det) < 1e-18) {
    throw new Error("GeoTIFF 地理仿射矩阵不可逆");
  }
  const invA = gt[4] / det;
  const invB = -gt[1] / det;
  const invC = (gt[1] * gt[5] - gt[4] * gt[2]) / det;
  const invD = -gt[3] / det;
  const invE = gt[0] / det;
  const invF = (gt[3] * gt[2] - gt[0] * gt[5]) / det;
  const invGt: [number, number, number, number, number, number] = [invA, invB, invC, invD, invE, invF];

  const bps0 = bitsPerSample[0] ?? 8;
  const fmt0 = sampleFormats[0] ?? 1;
  const bytesPerSample0 = Math.max(1, Math.ceil(bps0 / 8));
  const isNumericDem =
    samplesPerPixel === 1 &&
    photometric !== 3 &&
    (fmt0 === 3 || bps0 === 16 || bps0 === 32 || bps0 === 64);

  const rgba = isNumericDem ? undefined : new Uint8Array(totalPixels * 4);
  const dem = isNumericDem ? new Float32Array(totalPixels) : undefined;
  if (dem) dem.fill(Number.NaN);

  const paletteSize = colorMap ? Math.floor(colorMap.length / 3) : 0;
  const mapPixel = (col: number, row: number, sVals: number[]) => {
    const idx = row * width + col;
    if (isNumericDem && dem) {
      const v = sVals[0];
      if (!Number.isFinite(v) || (nodata !== null && Math.abs(v - nodata) <= Math.max(1e-4, Math.abs(nodata) * 1e-6))) {
        dem[idx] = Number.NaN;
      } else {
        dem[idx] = v;
      }
      return;
    }
    if (!rgba) return;
    const o = idx * 4;
    if (photometric === 3 && colorMap && paletteSize > 0) {
      const pIdx = Math.max(0, Math.min(paletteSize - 1, Math.round(sVals[0])));
      if (nodata !== null && sVals[0] === nodata) {
        rgba[o + 3] = 0;
        return;
      }
      rgba[o] = (colorMap[pIdx] ?? 0) >> 8;
      rgba[o + 1] = (colorMap[paletteSize + pIdx] ?? 0) >> 8;
      rgba[o + 2] = (colorMap[paletteSize * 2 + pIdx] ?? 0) >> 8;
      rgba[o + 3] = 255;
      return;
    }
    if (samplesPerPixel >= 3) {
      const r = Math.max(0, Math.min(255, Math.round(sVals[0] ?? 0)));
      const g = Math.max(0, Math.min(255, Math.round(sVals[1] ?? 0)));
      const b = Math.max(0, Math.min(255, Math.round(sVals[2] ?? 0)));
      const a = samplesPerPixel >= 4 ? Math.max(0, Math.min(255, Math.round(sVals[3] ?? 255))) : 255;
      if (nodata !== null && samplesPerPixel === 3 && r === nodata && g === nodata && b === nodata) {
        rgba[o + 3] = 0;
        return;
      }
      rgba[o] = r;
      rgba[o + 1] = g;
      rgba[o + 2] = b;
      rgba[o + 3] = a;
    } else {
      const rawG = sVals[0] ?? 0;
      if (nodata !== null && rawG === nodata) {
        rgba[o + 3] = 0;
        return;
      }
      const v = photometric === 0 ? 255 - rawG : rawG;
      const g8 = Math.max(0, Math.min(255, Math.round(v)));
      rgba[o] = g8;
      rgba[o + 1] = g8;
      rgba[o + 2] = g8;
      rgba[o + 3] = 255;
    }
  };

  // Decode tiled or stripped TIFF
  if (tileWidth > 0 && tileLength > 0 && tileOffsets.length > 0) {
    const tilesAcross = Math.ceil(width / tileWidth);
    const tilesDown = Math.ceil(height / tileLength);
    const totalTiles = tilesAcross * tilesDown;
    const samplesInBlock = planarConfig === 2 ? 1 : samplesPerPixel;
    const pixelBytes = samplesInBlock * bytesPerSample0;
    const expectedLen = tileWidth * tileLength * pixelBytes;

    const planeCount = planarConfig === 2 ? samplesPerPixel : 1;
    const tempPlanes: Uint8Array[][] = Array.from({ length: totalTiles }, () => []);

    for (let p = 0; p < planeCount; p++) {
      for (let t = 0; t < totalTiles; t++) {
        const idx = p * totalTiles + t;
        const off = tileOffsets[idx] ?? 0;
        const cnt = tileByteCounts[idx] ?? 0;
        if (off <= 0 || cnt <= 0 || off + cnt > buffer.length) continue;
        const raw = new Uint8Array(buffer.buffer, buffer.byteOffset + off, cnt);
        tempPlanes[t][p] = decompressBlock(
          raw,
          compression,
          expectedLen,
          predictor,
          tileLength,
          tileWidth,
          samplesInBlock,
          bytesPerSample0
        );
      }
    }

    for (let ty = 0; ty < tilesDown; ty++) {
      for (let tx = 0; tx < tilesAcross; tx++) {
        const t = ty * tilesAcross + tx;
        const blocks = tempPlanes[t];
        if (!blocks[0]) continue;
        for (let lr = 0; lr < tileLength; lr++) {
          const row = ty * tileLength + lr;
          if (row >= height) break;
          for (let lc = 0; lc < tileWidth; lc++) {
            const col = tx * tileWidth + lc;
            if (col >= width) break;
            const sVals: number[] = [];
            if (planarConfig === 2) {
              for (let s = 0; s < samplesPerPixel; s++) {
                const b = blocks[s];
                sVals.push(
                  b
                    ? readSampleValue(
                        b,
                        (lr * tileWidth + lc) * bytesPerSample0,
                        bitsPerSample[s] ?? bps0,
                        sampleFormats[s] ?? fmt0,
                        le
                      )
                    : 0
                );
              }
            } else {
              const base = (lr * tileWidth + lc) * pixelBytes;
              let cursor = base;
              for (let s = 0; s < samplesPerPixel; s++) {
                const sb = bitsPerSample[s] ?? bps0;
                sVals.push(readSampleValue(blocks[0], cursor, sb, sampleFormats[s] ?? fmt0, le));
                cursor += Math.max(1, Math.ceil(sb / 8));
              }
            }
            mapPixel(col, row, sVals);
          }
        }
      }
    }
  } else if (stripOffsets.length > 0) {
    const effRowsPerStrip = rowsPerStrip > 0 ? rowsPerStrip : height;
    const stripsPerPlane = Math.ceil(height / effRowsPerStrip);
    const planeCount = planarConfig === 2 ? samplesPerPixel : 1;
    const samplesInBlock = planarConfig === 2 ? 1 : samplesPerPixel;
    const pixelBytes = samplesInBlock * bytesPerSample0;

    for (let st = 0; st < stripsPerPlane; st++) {
      const startRow = st * effRowsPerStrip;
      const stripRows = Math.min(effRowsPerStrip, height - startRow);
      const expectedLen = stripRows * width * pixelBytes;

      const blocks: Array<Uint8Array | null> = [];
      for (let p = 0; p < planeCount; p++) {
        const idx = p * stripsPerPlane + st;
        const off = stripOffsets[idx] ?? 0;
        const cnt = stripByteCounts[idx] ?? expectedLen;
        if (off <= 0 || cnt <= 0 || off + cnt > buffer.length) {
          blocks.push(null);
          continue;
        }
        const raw = new Uint8Array(buffer.buffer, buffer.byteOffset + off, cnt);
        blocks.push(
          decompressBlock(
            raw,
            compression,
            expectedLen,
            predictor,
            stripRows,
            width,
            samplesInBlock,
            bytesPerSample0
          )
        );
      }

      if (!blocks[0]) continue;
      for (let lr = 0; lr < stripRows; lr++) {
        const row = startRow + lr;
        for (let col = 0; col < width; col++) {
          const sVals: number[] = [];
          if (planarConfig === 2) {
            for (let s = 0; s < samplesPerPixel; s++) {
              const b = blocks[s];
              sVals.push(
                b
                  ? readSampleValue(
                      b,
                      (lr * width + col) * bytesPerSample0,
                      bitsPerSample[s] ?? bps0,
                      sampleFormats[s] ?? fmt0,
                      le
                    )
                  : 0
              );
            }
          } else {
            let cursor = (lr * width + col) * pixelBytes;
            for (let s = 0; s < samplesPerPixel; s++) {
              const sb = bitsPerSample[s] ?? bps0;
              sVals.push(readSampleValue(blocks[0], cursor, sb, sampleFormats[s] ?? fmt0, le));
              cursor += Math.max(1, Math.ceil(sb / 8));
            }
          }
          mapPixel(col, row, sVals);
        }
      }
    }
  } else {
    throw new Error("GeoTIFF 缺少有效的 StripOffsets 或 TileOffsets 像元数据");
  }

  // Detect elevation sign convention for DEM bathymetry (negative-down vs positive depth)
  let isElevationNegativeDown = false;
  if (dem) {
    let valid = 0;
    let neg = 0;
    let maxV = -Infinity;
    const step = Math.max(1, Math.floor(dem.length / 4096));
    for (let i = 0; i < dem.length; i += step) {
      const v = dem[i];
      if (!Number.isFinite(v)) continue;
      valid++;
      if (v < 0) neg++;
      if (v > maxV) maxV = v;
    }
    if (valid > 0 && neg / valid > 0.6 && maxV <= 15) {
      isElevationNegativeDown = true;
    }
  }

  // Normalize CRS for projection dispatch
  const normCrs =
    parseUtmEpsg(crs) !== null || crs === "EPSG:3857" || crs === "EPSG:4326"
      ? crs
      : Math.abs(gt[2]) > 180 || Math.abs(gt[5]) > 90
        ? "EPSG:3857"
        : "EPSG:4326";

  const byteSize = (rgba?.byteLength ?? 0) + (dem?.byteLength ?? 0);
  return {
    width,
    height,
    crs: normCrs,
    samplesPerPixel,
    photometric,
    isNumericDem,
    isElevationNegativeDown,
    rgba,
    dem,
    nodata,
    gt,
    invGt,
    byteSize,
  };
}

// ============================================================================
// Byte-Bounded LRU Decoded Raster Cache
// ============================================================================

let currentRasterCacheBytes = 0;
const rasterCache = new Map<string, DecodedGeoTiff>();

export function evictGeoTiffCache(filePath?: string) {
  if (!filePath) {
    rasterCache.clear();
    currentRasterCacheBytes = 0;
    return;
  }
  const existing = rasterCache.get(filePath);
  if (existing) {
    currentRasterCacheBytes = Math.max(0, currentRasterCacheBytes - existing.byteSize);
    rasterCache.delete(filePath);
  }
}

export function loadGeoTiffRaster(filePath: string): DecodedGeoTiff | null {
  const cached = rasterCache.get(filePath);
  if (cached) {
    rasterCache.delete(filePath);
    rasterCache.set(filePath, cached);
    return cached;
  }
  try {
    if (!fs.existsSync(filePath)) return null;
    const buf = fs.readFileSync(filePath);
    const decoded = decodeGeoTiff(buf);
    while (
      rasterCache.size >= MAX_CACHE_RASTERS ||
      (currentRasterCacheBytes + decoded.byteSize > MAX_CACHE_BYTES && rasterCache.size > 0)
    ) {
      const oldest = rasterCache.keys().next().value;
      if (!oldest) break;
      const entry = rasterCache.get(oldest);
      if (entry) currentRasterCacheBytes = Math.max(0, currentRasterCacheBytes - entry.byteSize);
      rasterCache.delete(oldest);
    }
    rasterCache.set(filePath, decoded);
    currentRasterCacheBytes += decoded.byteSize;
    return decoded;
  } catch {
    return null;
  }
}

// ============================================================================
// Raster Viewport / Tile Renderer with S-52 Day/Dusk/Night Styling
// ============================================================================

const PALETTE_RGB: Record<
  S52Palette,
  {
    bg: [number, number, number];
    intertidal: [number, number, number];
    veryShallow: [number, number, number];
    medShallow: [number, number, number];
    medDeep: [number, number, number];
    deepWater: [number, number, number];
  }
> = {
  day: {
    bg: [245, 251, 255],
    intertidal: [163, 207, 160],
    veryShallow: [106, 182, 230],
    medShallow: [156, 208, 240],
    medDeep: [211, 236, 250],
    deepWater: [245, 251, 255],
  },
  dusk: {
    bg: [11, 30, 46],
    intertidal: [53, 83, 62],
    veryShallow: [33, 88, 128],
    medShallow: [24, 65, 97],
    medDeep: [17, 45, 68],
    deepWater: [11, 30, 46],
  },
  night: {
    bg: [4, 11, 20],
    intertidal: [27, 48, 34],
    veryShallow: [18, 52, 82],
    medShallow: [12, 35, 56],
    medDeep: [7, 21, 36],
    deepWater: [4, 11, 20],
  },
};

export interface GeoTiffRenderRequest {
  bbox4326: BBox;
  width: number;
  height: number;
  crs: "EPSG:3857" | "EPSG:4326";
  transparent: boolean;
  options: S52RenderOptions;
}

export function renderDecodedGeoTiffToPng(
  raster: DecodedGeoTiff,
  req: GeoTiffRenderRequest
): Buffer {
  const { bbox4326, width, height, crs, transparent, options } = req;
  const pal = PALETTE_RGB[options.palette] ?? PALETTE_RGB.day;
  const out = new Uint8Array(width * height * 4);

  let minX: number;
  let minY: number;
  let maxX: number;
  let maxY: number;
  if (crs === "EPSG:3857") {
    [minX, minY] = lonLatToMercator(bbox4326[0], bbox4326[1]);
    [maxX, maxY] = lonLatToMercator(bbox4326[2], bbox4326[3]);
  } else {
    [minX, minY, maxX, maxY] = bbox4326;
  }

  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const [invA, invB, invC, invD, invE, invF] = raster.invGt;
  const sameCrs = crs === raster.crs;
  const bgA = transparent ? 0 : 255;

  const isDusk = options.palette === "dusk";
  const isNight = options.palette === "night";

  for (let py = 0; py < height; py++) {
    const gy = maxY - ((py + 0.5) / height) * spanY;
    for (let px = 0; px < width; px++) {
      const gx = minX + ((px + 0.5) / width) * spanX;
      const o = (py * width + px) * 4;

      let sx: number;
      let sy: number;
      if (sameCrs) {
        sx = gx;
        sy = gy;
      } else {
        const [lon, lat] = crs === "EPSG:3857" ? mercatorToLonLat(gx, gy) : [gx, gy];
        const proj = projectFromWgs84(lon, lat, raster.crs);
        if (!proj) {
          out[o] = pal.bg[0];
          out[o + 1] = pal.bg[1];
          out[o + 2] = pal.bg[2];
          out[o + 3] = bgA;
          continue;
        }
        sx = proj[0];
        sy = proj[1];
      }

      const col = Math.floor(invA * sx + invB * sy + invC);
      const row = Math.floor(invD * sx + invE * sy + invF);

      if (col < 0 || col >= raster.width || row < 0 || row >= raster.height) {
        out[o] = pal.bg[0];
        out[o + 1] = pal.bg[1];
        out[o + 2] = pal.bg[2];
        out[o + 3] = bgA;
        continue;
      }

      const idx = row * raster.width + col;
      if (raster.isNumericDem && raster.dem) {
        const raw = raster.dem[idx];
        if (!Number.isFinite(raw)) {
          out[o] = pal.bg[0];
          out[o + 1] = pal.bg[1];
          out[o + 2] = pal.bg[2];
          out[o + 3] = bgA;
          continue;
        }
        const depth = raster.isElevationNegativeDown ? -raw : raw;
        const c =
          depth <= 0
            ? pal.intertidal
            : depth < options.shallowContour
              ? pal.veryShallow
              : depth < options.safetyContour
                ? pal.medShallow
                : depth < options.deepContour
                  ? pal.medDeep
                  : pal.deepWater;
        out[o] = c[0];
        out[o + 1] = c[1];
        out[o + 2] = c[2];
        out[o + 3] = 255;
      } else if (raster.rgba) {
        const si = idx * 4;
        const a = raster.rgba[si + 3];
        if (a === 0) {
          out[o] = pal.bg[0];
          out[o + 1] = pal.bg[1];
          out[o + 2] = pal.bg[2];
          out[o + 3] = bgA;
          continue;
        }
        let r = raster.rgba[si];
        let g = raster.rgba[si + 1];
        let b = raster.rgba[si + 2];
        if (isDusk) {
          r = Math.round(r * 0.55);
          g = Math.round(g * 0.62);
          b = Math.round(b * 0.78);
        } else if (isNight) {
          r = Math.round(r * 0.25);
          g = Math.round(g * 0.34);
          b = Math.round(b * 0.52);
        }
        out[o] = r;
        out[o + 1] = g;
        out[o + 2] = b;
        out[o + 3] = a;
      }
    }
  }

  return encodeRgbaPng(out, width, height);
}

export function renderGeoTiffBufferToPng(
  buffer: Buffer,
  req: GeoTiffRenderRequest
): Buffer {
  const decoded = decodeGeoTiff(buffer);
  return renderDecodedGeoTiffToPng(decoded, req);
}

export function renderGeoTiffFileToPng(
  filePath: string,
  req: GeoTiffRenderRequest
): Buffer | null {
  const raster = loadGeoTiffRaster(filePath);
  if (!raster) return null;
  return renderDecodedGeoTiffToPng(raster, req);
}
