// 从设计稿 scripts/design-icon.png 生成 EasyMD 应用图标 src-tauri/app-icon.png（1024x1024 RGBA），
// 供 `tauri icon` 派生全套尺寸（package.json: npm run icon）。
// 纯 Node 实现（zlib + 手写 PNG 编解码），无第三方依赖。
//
// 处理步骤：
//  1. 解码设计稿（2048x2048，白底，圆角低多边形图形 + 中心深色卡片 "EM"）。
//  2. 修补右下角生成器水印（约 x[1684..2040] y[1938..2012] 的灰蓝文字）：
//     边缘形状按左右镜像的实测行边缘重建，底色从左侧同高度纯色带平移拷贝，保持噪点纹理。
//  3. 按白底包围盒裁切（内缩 3px 去掉抗锯齿白边），面积平均缩放到 1024。
//  4. 圆角 alpha 蒙版（实测圆角半径 ~192px，4x 超采样抗锯齿）。
import { deflateSync, inflateSync } from "node:zlib";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// ---- 水印修补参数（基于 2048 设计稿的实测值）----
const WM_PATCH = { x0: 1670, y0: 1934, x1: 2047, y1: 2016 }; // 修补区域（含边界）
const WM_SRC_SHIFT = 380;   // 底色源 = 同行左侧 380px 处（纯深蓝带）
const EDGE_THRESHOLD = 720; // r+g+b < 该值视为图形像素（白底为 765）

// ---- PNG 解码（支持真彩色 RGB/RGBA）----
function decodePng(buf) {
  let pos = 8;
  const idat = [];
  let W = 0, H = 0, colorType = 0;
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("ascii", pos + 4, pos + 8);
    if (type === "IHDR") {
      W = buf.readUInt32BE(pos + 8);
      H = buf.readUInt32BE(pos + 12);
      colorType = buf[pos + 8 + 9]; // IHDR 内偏移 9 的 colorType 字节
    }
    if (type === "IDAT") idat.push(buf.subarray(pos + 8, pos + 8 + len));
    pos += 12 + len;
  }
  const bpp = colorType === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(idat));
  const stride = W * bpp;
  const img = Buffer.alloc(H * stride);
  for (let y = 0; y < H; y++) {
    const f = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride);
    const row = y * stride, prev = row - stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? img[row + x - bpp] : 0;
      const b = y > 0 ? img[prev + x] : 0;
      const c = y > 0 && x >= bpp ? img[prev + x - bpp] : 0;
      let v = src[x];
      if (f === 1) v = (v + a) & 0xff;
      else if (f === 2) v = (v + b) & 0xff;
      else if (f === 3) v = (v + ((a + b) >> 1)) & 0xff;
      else if (f === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v = (v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)) & 0xff;
      }
      img[row + x] = v;
    }
  }
  return { img, W, H, bpp };
}

const srcPath = fileURLToPath(new URL("./design-icon.png", import.meta.url));
const { img, W, H, bpp } = decodePng(readFileSync(srcPath));
const px = (x, y) => {
  const i = (y * W + x) * bpp;
  return [img[i], img[i + 1], img[i + 2]];
};

// ---- 步骤 2：水印修补 ----
// 行左边缘（从左扫第一个非白像素）；右下角边缘与左下角镜像对称（实测误差 ±1px）
function leftEdge(y) {
  for (let x = 0; x < 400; x++) {
    const [r, g, b] = px(x, y);
    if (r + g + b < EDGE_THRESHOLD) return x;
  }
  return -1;
}
// 先校验底色源带（x-380 区域）确为纯图形色，防止设计稿更换后静默出错
{
  let bad = 0;
  for (let y = WM_PATCH.y0; y <= WM_PATCH.y1; y += 2) {
    for (let x = WM_PATCH.x0 - WM_SRC_SHIFT; x < WM_PATCH.x1 - WM_SRC_SHIFT; x += 2) {
      const [r, g, b] = px(x, y);
      // 深蓝族：#012550~#052b5b
      if (!(r < 40 && g >= 30 && g <= 60 && b >= 70 && b <= 105)) bad++;
    }
  }
  if (bad > 40) throw new Error(`design-icon.png 底色源带校验失败（${bad} 个异常像素），设计稿可能已更换，请重新校准 WM_PATCH`);
}
for (let y = WM_PATCH.y0; y <= WM_PATCH.y1; y++) {
  const edge = 2049 - leftEdge(y); // 镜像 + 1px 阈值偏移修正
  for (let x = WM_PATCH.x0; x <= WM_PATCH.x1; x++) {
    // 覆盖度取自镜像位置的边缘 AA 分布（形状与右下角一致）
    const [mr, mg, mb] = px(2047 - x, y);
    const mSum = mr + mg + mb;
    const cov = mSum <= 420 ? 1 : mSum >= 750 ? 0 : (750 - mSum) / 330;
    // 底色取同行左侧纯色带，保留噪点纹理
    const i = (y * W + x) * bpp;
    const s = (y * W + (x - WM_SRC_SHIFT)) * bpp;
    const r = img[s] * cov + 255 * (1 - cov);
    const g = img[s + 1] * cov + 255 * (1 - cov);
    const b = img[s + 2] * cov + 255 * (1 - cov);
    img[i] = r; img[i + 1] = g; img[i + 2] = b;
  }
}

// ---- 步骤 3：裁切 + 缩放 ----
// 白底包围盒
let bx0 = 1e9, by0 = 1e9, bx1 = -1, by1 = -1;
for (let y = 0; y < H; y += 2) {
  for (let x = 0; x < W; x += 2) {
    const [r, g, b] = px(x, y);
    if (255 - r > 20 || 255 - g > 20 || 255 - b > 20) {
      if (x < bx0) bx0 = x; if (x > bx1) bx1 = x;
      if (y < by0) by0 = y; if (y > by1) by1 = y;
    }
  }
}
const TRIM = 3; // 内缩去掉边缘抗锯齿白边
const cx0 = bx0 + TRIM, cy0 = by0 + TRIM, cx1 = bx1 - TRIM, cy1 = by1 - TRIM;
const cw = cx1 - cx0 + 1, ch = cy1 - cy0 + 1;

const OUT = 1024;
const out = new Float64Array(OUT * OUT * 4);
// 面积平均：目标像素对应源区域 [u0,u1)x[v0,v1)，边缘像素按覆盖比例加权
{
  const sx = cw / OUT, sy = ch / OUT;
  const acc = new Float64Array(OUT * OUT * 3);
  const wsum = new Float64Array(OUT * OUT);
  for (let y = 0; y < ch; y++) {
    const v0 = y / sy, v1 = (y + 1) / sy;
    const dy0 = Math.floor(v0), dy1 = Math.min(OUT - 1, Math.floor(v1 - 1e-9));
    for (let x = 0; x < cw; x++) {
      const [r, g, b] = px(cx0 + x, cy0 + y);
      const u0 = x / sx, u1 = (x + 1) / sx;
      const dx0 = Math.floor(u0), dx1 = Math.min(OUT - 1, Math.floor(u1 - 1e-9));
      for (let dy = dy0; dy <= dy1; dy++) {
        const wy = Math.min(v1, dy + 1) - Math.max(v0, dy);
        for (let dx = dx0; dx <= dx1; dx++) {
          const wx = Math.min(u1, dx + 1) - Math.max(u0, dx);
          const w = wx * wy;
          const k = (dy * OUT + dx);
          acc[k * 3] += r * w; acc[k * 3 + 1] += g * w; acc[k * 3 + 2] += b * w;
          wsum[k] += w;
        }
      }
    }
  }
  for (let k = 0; k < OUT * OUT; k++) {
    out[k * 4] = acc[k * 3] / wsum[k];
    out[k * 4 + 1] = acc[k * 3 + 1] / wsum[k];
    out[k * 4 + 2] = acc[k * 3 + 2] / wsum[k];
    out[k * 4 + 3] = 255;
  }
}

// ---- 步骤 4：圆角 alpha 蒙版 ----
// 实测设计稿圆角 ~192px；内缩 TRIM 后 ~189px，再按缩放比换算
const R = Math.round((192 - TRIM) * OUT / cw);
function coverageAt(fx, fy) {
  // 圆角正方形 SDF（fx/fy 为像素中心坐标）
  const half = OUT / 2 - R;
  const qx = Math.abs(fx - OUT / 2 + 0.5) - half;
  const qy = Math.abs(fy - OUT / 2 + 0.5) - half;
  const ax = Math.max(qx, 0), ay = Math.max(qy, 0);
  return Math.hypot(ax, ay) + Math.min(Math.max(qx, qy), 0) - R <= 0 ? 1 : 0;
}
for (let y = 0; y < OUT; y++) {
  for (let x = 0; x < OUT; x++) {
    // 仅四角区域需要计算蒙版
    const inCore = x >= R && x < OUT - R || y >= R && y < OUT - R;
    if (inCore) continue;
    let inside = 0;
    for (const [ox, oy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
      if (coverageAt(x + ox, y + oy)) inside++;
    }
    out[(y * OUT + x) * 4 + 3] = inside === 4 ? 255 : inside === 0 ? 0 : inside * 64;
  }
}

// ---- PNG 编码（RGBA）----
function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])));
  return Buffer.concat([len, typeBuf, data, crc]);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(OUT, 0);
ihdr.writeUInt32BE(OUT, 4);
ihdr[8] = 8;  // bit depth
ihdr[9] = 6;  // RGBA
const rawOut = Buffer.alloc(OUT * (1 + OUT * 4));
for (let y = 0; y < OUT; y++) {
  rawOut[y * (1 + OUT * 4)] = 0;
  for (let x = 0; x < OUT; x++) {
    const k = (y * OUT + x) * 4;
    const o = y * (1 + OUT * 4) + 1 + x * 4;
    rawOut[o] = Math.round(out[k]);
    rawOut[o + 1] = Math.round(out[k + 1]);
    rawOut[o + 2] = Math.round(out[k + 2]);
    rawOut[o + 3] = Math.round(out[k + 3]);
  }
}
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(rawOut, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);

const outPath = fileURLToPath(new URL("../src-tauri/app-icon.png", import.meta.url));
writeFileSync(outPath, png);
console.log(`icon written: ${outPath} (${OUT}x${OUT}, corner R=${R}px, source crop ${cw}x${ch})`);
