import zlib from "node:zlib";

export interface Bitmap {
  width: number;
  height: number;
  /** RGB, satır satır. */
  data: Buffer;
}

/** Tarayıcının ürettiği PNG: 8 bit RGB(A), geçmeli değil. Başkası kabul edilmez. */
export function decodePng(file: Buffer, maxPixels = 40_000_000): Bitmap {
  if (file.readUInt32BE(0) !== 0x89504e47) throw new Error("PNG değil");
  let width = 0, height = 0, channels = 0;
  const parts: Buffer[] = [];
  for (let at = 8; at + 8 <= file.length; ) {
    const size = file.readUInt32BE(at), type = file.toString("latin1", at + 4, at + 8), body = file.subarray(at + 8, at + 8 + size);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      channels = body[9] === 6 ? 4 : body[9] === 2 ? 3 : 0;
      if (body[8] !== 8 || !channels || body[12] !== 0 || width * height > maxPixels || !width || !height) throw new Error("PNG biçimi desteklenmiyor");
    } else if (type === "IDAT") parts.push(body);
    else if (type === "IEND") break;
    at += size + 12;
  }
  const stride = width * channels;
  const raw = zlib.inflateSync(Buffer.concat(parts), { maxOutputLength: (stride + 1) * height });
  if (raw.length !== (stride + 1) * height) throw new Error("PNG eksik");
  const data = Buffer.alloc(width * height * 3);
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? line[x - channels] : 0, up = previous[x], corner = x >= channels ? previous[x - channels] : 0;
      let add = 0;
      if (filter === 1) add = left;
      else if (filter === 2) add = up;
      else if (filter === 3) add = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - corner, a = Math.abs(p - left), b = Math.abs(p - up), c = Math.abs(p - corner);
        add = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      line[x] = (line[x] + add) & 255;
    }
    for (let x = 0; x < width; x++) line.copy(data, (y * width + x) * 3, x * channels, x * channels + 3);
    previous = Buffer.from(line);
  }
  return { width, height, data };
}

/**
 * İki ekran görüntüsünün değişen payı (0–1). 8×8 karelerin ortalama rengi
 * karşılaştırılır; bir pikselden kaymış yazı veya kenar yumuşatması fark sayılmaz.
 */
export function visualDifference(before: Bitmap, after: Bitmap): number {
  const cell = 8, width = Math.max(before.width, after.width), height = Math.max(before.height, after.height);
  const average = (image: Bitmap, left: number, top: number): number[] | null => {
    if (left >= image.width || top >= image.height) return null;
    const sum = [0, 0, 0];
    let count = 0;
    for (let y = top; y < Math.min(top + cell, image.height); y++) {
      for (let x = left; x < Math.min(left + cell, image.width); x++, count++) {
        const at = (y * image.width + x) * 3;
        for (let c = 0; c < 3; c++) sum[c] += image.data[at + c];
      }
    }
    return sum.map((value) => value / count);
  };
  let changed = 0, total = 0;
  for (let y = 0; y < height; y += cell) {
    for (let x = 0; x < width; x += cell, total++) {
      const a = average(before, x, y), b = average(after, x, y);
      if (!a || !b || Math.max(...a.map((value, c) => Math.abs(value - b[c]))) > 24) changed++;
    }
  }
  return changed / total;
}
