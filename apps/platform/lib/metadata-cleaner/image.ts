// Keep compressed pixels and colour profiles. Decoding and re-encoding would change JPEGs.
export function cleanImage(bytes: Uint8Array, png: boolean) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const pieces: Uint8Array[] = [];
  let cursor = 0;
  function keepThrough(end: number) {
    if (end > bytes.length) throw new Error("Truncated image");
    pieces.push(bytes.subarray(cursor, end));
    cursor = end;
  }
  function checkOrientation(start: number, end: number) {
    const tiff = new DataView(view.buffer, view.byteOffset + start, end - start);
    const little = tiff.getUint16(0) === 0x4949;
    if (tiff.getUint16(2, little) !== 42) return;
    const dir = tiff.getUint32(4, little);
    const count = tiff.getUint16(dir, little);
    for (let i = 0; i < count; i++) {
      const entry = dir + 2 + 12 * i;
      if (tiff.getUint16(entry, little) === 274 && tiff.getUint16(entry + 8, little) > 1) {
        throw new Error("orientation");
      }
    }
  }

  if (png) {
    if (view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a) throw new Error("PNG");
    keepThrough(8);
    let data = false;
    while (true) {
      const end = cursor + 12 + view.getUint32(cursor);
      const type = String.fromCharCode(...bytes.subarray(cursor + 4, cursor + 8));
      if (cursor === 8 && type !== "IHDR") throw new Error("PNG header");
      if (type === "eXIf") checkOrientation(cursor + 8, end - 4);
      if (type === "IDAT") data = true;
      if (["eXIf", "tEXt", "iTXt", "zTXt", "tIME"].includes(type)) cursor = end;
      else keepThrough(end);
      if (type === "IEND") break;
    }
    if (!data) throw new Error("Empty PNG");
  } else {
    if (view.getUint16(0) !== 0xffd8) throw new Error("JPEG");
    keepThrough(2);
    let scan = false;
    while (true) {
      let p = cursor;
      if (bytes[p] !== 255) throw new Error("JPEG marker");
      while (bytes[p] === 255) p++;
      const marker = bytes[p++]!;
      if (marker === 0xd9) {
        keepThrough(p);
        break;
      }
      const length = view.getUint16(p);
      const end = p + length;
      if (length < 2 || end > bytes.length) throw new Error("JPEG length");
      const tag = String.fromCharCode(...bytes.subarray(p + 2, Math.min(end, p + 14)));
      if (marker === 0xe1 && tag.startsWith("Exif\0\0") && length >= 16) checkOrientation(p + 8, end);
      const profile = marker === 0xe2 && tag === "ICC_PROFILE\0";
      const adobe = marker === 0xee && tag.startsWith("Adobe") && length === 14;
      const jfif = marker === 0xe0 && tag.startsWith("JFIF\0") && length === 16;
      if (marker === 0xfe || (marker >= 0xe0 && marker <= 0xef && !profile && !adobe && !jfif)) cursor = end;
      else keepThrough(end);
      if (marker === 0xda) {
        scan = true;
        let next = end;
        // Progressive JPEGs can carry metadata between scans.
        while (next < bytes.length) {
          if (bytes[next] === 255 && bytes[next + 1] !== 0 && !(bytes[next + 1] >= 0xd0 && bytes[next + 1] <= 0xd7)) break;
          next++;
        }
        keepThrough(next);
      }
    }
    if (!scan) throw new Error("Empty JPEG");
  }
  const result = new Uint8Array(pieces.reduce((n, piece) => n + piece.length, 0));
  let offset = 0;
  for (const piece of pieces) {
    result.set(piece, offset);
    offset += piece.length;
  }
  return result;
}
