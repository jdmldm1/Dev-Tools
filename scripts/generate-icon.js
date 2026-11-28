// Generates a valid 128x128 PNG icon for VS Code extension manifest
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const width = 128;
const height = 128;

// RGBA buffer (128x128x4)
const pixels = Buffer.alloc(width * height * 4);

function setPixel(x, y, r, g, b, a = 255) {
  if (x < 0 || x >= width || y < 0 || y >= height) return;
  const idx = (y * width + x) * 4;
  pixels[idx] = r;
  pixels[idx + 1] = g;
  pixels[idx + 2] = b;
  pixels[idx + 3] = a;
}

function drawLine(x0, y0, x1, y1, r, g, b, thickness = 6) {
  const dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
  const dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  let curX = x0, curY = y0;

  while (true) {
    const half = Math.floor(thickness / 2);
    for (let ox = -half; ox <= half; ox++) {
      for (let oy = -half; oy <= half; oy++) {
        if (ox * ox + oy * oy <= half * half + 1) {
          setPixel(curX + ox, curY + oy, r, g, b, 255);
        }
      }
    }
    if (curX === x1 && curY === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; curX += sx; }
    if (e2 <= dx) { err += dx; curY += sy; }
  }
}

// 1. Draw rounded background box (#0d1117)
const cornerRadius = 24;
for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    let inside = true;
    if (x < cornerRadius && y < cornerRadius) {
      inside = (x - cornerRadius) ** 2 + (y - cornerRadius) ** 2 <= cornerRadius ** 2;
    } else if (x >= width - cornerRadius && y < cornerRadius) {
      inside = (x - (width - cornerRadius - 1)) ** 2 + (y - cornerRadius) ** 2 <= cornerRadius ** 2;
    } else if (x < cornerRadius && y >= height - cornerRadius) {
      inside = (x - cornerRadius) ** 2 + (y - (height - cornerRadius - 1)) ** 2 <= cornerRadius ** 2;
    } else if (x >= width - cornerRadius && y >= height - cornerRadius) {
      inside = (x - (width - cornerRadius - 1)) ** 2 + (y - (height - cornerRadius - 1)) ** 2 <= cornerRadius ** 2;
    }
    if (inside) {
      setPixel(x, y, 0x0d, 0x11, 0x17, 255);
    }
  }
}

// 2. Draw "<" (blue #58a6ff)
// SVG was (190, 150) -> (84, 256) -> (190, 362) on 512x512
// Scaled to 128: (48, 38) -> (21, 64) -> (48, 90)
drawLine(48, 38, 22, 64, 0x58, 0xa6, 0xff, 7);
drawLine(22, 64, 48, 90, 0x58, 0xa6, 0xff, 7);

// 3. Draw ">" (blue #58a6ff)
// Scaled to 128: (80, 38) -> (106, 64) -> (80, 90)
drawLine(80, 38, 106, 64, 0x58, 0xa6, 0xff, 7);
drawLine(106, 64, 80, 90, 0x58, 0xa6, 0xff, 7);

// 4. Draw "/" (white #e6edf3)
// SVG was (286, 130) -> (226, 382)
// Scaled to 128: (72, 33) -> (56, 95)
drawLine(72, 33, 56, 95, 0xe6, 0xed, 0xf3, 6);

// Encode to PNG format
function crc32(buf) {
  let c;
  const table = [];
  for (let n = 0; n < 256; n++) {
    c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  let crc = 0 ^ -1;
  for (let i = 0; i < buf.length; i++) {
    crc = (crc >>> 8) ^ table[(crc ^ buf[i]) & 0xff];
  }
  return (crc ^ -1) >>> 0;
}

function makeChunk(type, data) {
  const len = data.length;
  const buf = Buffer.alloc(12 + len);
  buf.writeUInt32BE(len, 0);
  buf.write(type, 4, 4, "ascii");
  data.copy(buf, 8);
  const crc = crc32(buf.subarray(4, 8 + len));
  buf.writeUInt32BE(crc, 8 + len);
  return buf;
}

// PNG scanlines with filter byte 0
const scanlines = Buffer.alloc(height * (1 + width * 4));
for (let y = 0; y < height; y++) {
  scanlines[y * (1 + width * 4)] = 0; // Filter: None
  pixels.copy(scanlines, y * (1 + width * 4) + 1, y * width * 4, (y + 1) * width * 4);
}

const idatData = zlib.deflateSync(scanlines, { level: 9 });

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(width, 0);
ihdr.writeUInt32BE(height, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // color type RGBA
ihdr[10] = 0; // compression
ihdr[11] = 0; // filter
ihdr[12] = 0; // interlace

const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const chunkIHDR = makeChunk("IHDR", ihdr);
const chunkIDAT = makeChunk("IDAT", idatData);
const chunkIEND = makeChunk("IEND", Buffer.alloc(0));

const finalPng = Buffer.concat([pngSig, chunkIHDR, chunkIDAT, chunkIEND]);
const dest = path.join(__dirname, "..", "assets", "icon.png");
fs.writeFileSync(dest, finalPng);
console.log(`Generated ${dest} (${finalPng.length} bytes)`);
