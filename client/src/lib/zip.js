/**
 * vLabs packages (.zip): a small, dependency-free reader and writer.
 *
 * The reader is deliberately strict because a package comes from whoever sent
 * it. Everything is decided from the central directory BEFORE anything is
 * inflated, and inflating stops the moment an entry outgrows what it declared
 * or a cap is hit:
 *
 *  - only `template.json` and `images/<name>` are read; `template.md` (which
 *    vLabs writes for people to read), the `images/` folder entry and macOS
 *    metadata are skipped, anything else is listed as left out;
 *  - a name with a `..` segment, a leading `/` or `\`, a drive letter or a NUL
 *    refuses the whole package (it is built to escape a folder);
 *  - at most ZIP_LIMITS.entries entries, ZIP_LIMITS.imageBytes per image (the
 *    server's own image limit), ZIP_LIMITS.totalBytes uncompressed in all, and
 *    no entry above ZIP_LIMITS.ratio : 1 compression (a zip bomb);
 *  - encrypted, ZIP64 and multi-disk archives are refused.
 *
 * Works in browsers and in Node 22 (CompressionStream / DecompressionStream
 * are built in to both), so the rules are unit-tested (tests/zip.test.js).
 */

export const ZIP_LIMITS = Object.freeze({
  entries: 200,
  imageBytes: 3 * 1024 * 1024,
  totalBytes: 50 * 1024 * 1024,
  ratio: 100,
  // Below this size a high ratio is harmless (and common for tiny files).
  ratioMinBytes: 64 * 1024,
  templateBytes: 2 * 1024 * 1024,
});

const IMAGE_RE = /^images\/([^/]+\.(?:png|jpe?g|gif|webp))$/i;

/** A package that cannot be read; `message` is written for the person importing it. */
export class ZipError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ZipError';
  }
}

/* ------------------------------------------------------------------------ */
/*  CRC-32                                                                   */
/* ------------------------------------------------------------------------ */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/* ------------------------------------------------------------------------ */
/*  Helpers                                                                  */
/* ------------------------------------------------------------------------ */

async function toBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (input && typeof input.arrayBuffer === 'function') {
    return new Uint8Array(await input.arrayBuffer());
  }
  throw new ZipError('Not a file');
}

const mb = (n) => `${Math.round((n / 1024 / 1024) * 10) / 10} MB`;

/**
 * Why an entry name is unsafe, or '' when it is fine. Checked on every
 * entry, read or not: a package carrying such a name was made to escape the
 * folder it is unpacked into, so none of it is trusted.
 */
export function unsafeEntryName(name) {
  if (!name) return 'an entry has no name';
  if (name.includes('\0')) return `"${name}" contains a NUL character`;
  if (/^[/\\]/.test(name)) return `"${name}" starts with a slash`;
  if (/^[A-Za-z]:/.test(name)) return `"${name}" starts with a drive letter`;
  if (name.split(/[/\\]/).some((part) => part === '..')) return `"${name}" contains ".."`;
  return '';
}

/** Entries that are expected in a package but not read. */
function skippable(name) {
  return (
    name === 'template.md' ||
    name === 'images/' ||
    name.startsWith('__MACOSX/') ||
    /(^|\/)\.DS_Store$/.test(name)
  );
}

/* ------------------------------------------------------------------------ */
/*  Central directory                                                        */
/* ------------------------------------------------------------------------ */

function findEndOfCentralDirectory(view) {
  const min = Math.max(0, view.byteLength - (22 + 0xffff));
  for (let i = view.byteLength - 22; i >= min; i--) {
    if (view.getUint32(i, true) === 0x06054b50) return i;
  }
  return -1;
}

/**
 * The central directory: one record per entry, with the sizes it declares.
 * Nothing is inflated here.
 */
export function listEntries(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = findEndOfCentralDirectory(view);
  if (eocd < 0) throw new ZipError('This is not a .zip file (or it is damaged).');
  const disk = view.getUint16(eocd + 4, true);
  const cdDisk = view.getUint16(eocd + 6, true);
  const count = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (disk !== 0 || cdDisk !== 0)
    throw new ZipError('Split (multi-part) archives are not supported.');
  if (count === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw new ZipError('ZIP64 archives are not supported.');
  }
  if (count > ZIP_LIMITS.entries) {
    throw new ZipError(
      `The package has ${count} entries; at most ${ZIP_LIMITS.entries} are accepted.`,
    );
  }
  if (cdOffset + cdSize > eocd) throw new ZipError('The .zip file is damaged.');

  const decoder = new TextDecoder();
  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > eocd || view.getUint32(p, true) !== 0x02014b50) {
      throw new ZipError('The .zip file is damaged.');
    }
    const flags = view.getUint16(p + 8, true);
    const method = view.getUint16(p + 10, true);
    const crc = view.getUint32(p + 16, true);
    const compressedSize = view.getUint32(p + 20, true);
    const size = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localOffset = view.getUint32(p + 42, true);
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    if (compressedSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) {
      throw new ZipError('ZIP64 archives are not supported.');
    }
    entries.push({ name, flags, method, crc, compressedSize, size, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/* ------------------------------------------------------------------------ */
/*  Inflating                                                                */
/* ------------------------------------------------------------------------ */

/**
 * Inflate one entry, refusing to produce more than it declared (so a lying
 * header cannot smuggle a bomb past the checks made on the declared sizes).
 */
async function inflateEntry(bytes, entry) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const at = entry.localOffset;
  if (at + 30 > bytes.byteLength || view.getUint32(at, true) !== 0x04034b50) {
    throw new ZipError(`"${entry.name}" is damaged.`);
  }
  const start = at + 30 + view.getUint16(at + 26, true) + view.getUint16(at + 28, true);
  const end = start + entry.compressedSize;
  if (end > bytes.byteLength) throw new ZipError(`"${entry.name}" is damaged.`);
  const raw = bytes.subarray(start, end);

  let out;
  if (entry.method === 0) {
    if (raw.length !== entry.size) throw new ZipError(`"${entry.name}" is damaged.`);
    out = raw.slice();
  } else if (entry.method === 8) {
    const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    const reader = stream.getReader();
    out = new Uint8Array(entry.size);
    let filled = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (filled + value.length > entry.size) {
          throw new ZipError(`"${entry.name}" is larger than the package says; it was not read.`);
        }
        out.set(value, filled);
        filled += value.length;
      }
    } catch (err) {
      reader.cancel().catch(() => {});
      if (err instanceof ZipError) throw err;
      throw new ZipError(`"${entry.name}" is damaged.`);
    }
    if (filled !== entry.size) throw new ZipError(`"${entry.name}" is damaged.`);
  } else {
    throw new ZipError(`"${entry.name}" uses a compression method vLabs cannot read.`);
  }
  if (crc32(out) !== entry.crc) throw new ZipError(`"${entry.name}" is damaged (checksum).`);
  return out;
}

/* ------------------------------------------------------------------------ */
/*  Reading a package                                                        */
/* ------------------------------------------------------------------------ */

/**
 * Read a vLabs package.
 *
 * @param {Uint8Array|ArrayBuffer|Blob} input
 * @returns {Promise<{ templateJson: string, images: {name: string, bytes: Uint8Array}[], leftOut: string[] }>}
 * @throws {ZipError} with a message to show as is.
 */
export async function readPackage(input) {
  const bytes = await toBytes(input);
  const entries = listEntries(bytes);

  // 1. Every check that needs no inflating, over every entry: names, then
  //    the declared total, then each entry's size and compression ratio.
  let total = 0;
  for (const e of entries) {
    const unsafe = unsafeEntryName(e.name);
    if (unsafe) throw new ZipError(`The package was refused: ${unsafe}.`);
    if (e.flags & 1) throw new ZipError('Encrypted packages are not supported.');
    total += e.size;
  }
  if (total > ZIP_LIMITS.totalBytes) {
    throw new ZipError(
      `The package unpacks to more than ${mb(ZIP_LIMITS.totalBytes)}; it was not read.`,
    );
  }
  const leftOut = [];
  let template = null;
  const images = [];
  const seen = new Set();
  for (const e of entries) {
    if (e.size >= ZIP_LIMITS.ratioMinBytes && e.size > e.compressedSize * ZIP_LIMITS.ratio) {
      throw new ZipError(
        `"${e.name}" is compressed more than ${ZIP_LIMITS.ratio}:1, which only a zip bomb does; the package was not read.`,
      );
    }
    if (e.name === 'template.json') {
      if (e.size > ZIP_LIMITS.templateBytes) {
        throw new ZipError(`template.json is larger than ${mb(ZIP_LIMITS.templateBytes)}.`);
      }
      template = e;
      continue;
    }
    const image = IMAGE_RE.exec(e.name);
    if (image) {
      if (e.size > ZIP_LIMITS.imageBytes) {
        throw new ZipError(
          `${image[1]} is ${mb(e.size)}; images can be at most ${mb(ZIP_LIMITS.imageBytes)}.`,
        );
      }
      const key = image[1].toLowerCase();
      if (seen.has(key)) throw new ZipError(`The package has ${image[1]} twice.`);
      seen.add(key);
      images.push({ entry: e, name: image[1] });
      continue;
    }
    if (!skippable(e.name) && !e.name.endsWith('/')) leftOut.push(e.name);
  }
  if (!template) {
    throw new ZipError(
      'There is no template.json in this package. Import the .md or .json file on its own instead.',
    );
  }

  // 2. Inflate only what is read.
  const templateJson = new TextDecoder().decode(await inflateEntry(bytes, template));
  const out = [];
  for (const img of images)
    out.push({ name: img.name, bytes: await inflateEntry(bytes, img.entry) });
  return { templateJson, images: out, leftOut };
}

/* ------------------------------------------------------------------------ */
/*  Writing a package                                                        */
/* ------------------------------------------------------------------------ */

async function deflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Build a .zip from files ({ name, data: Uint8Array|string }), deflating each
 * one unless that would not make it smaller.
 *
 * @returns {Promise<Uint8Array>}
 */
export async function buildZip(files) {
  const encoder = new TextEncoder();
  const locals = [];
  const centrals = [];
  let offset = 0;
  // DOS date/time for "now" (zip has no time zone; local time as tools expect).
  const d = new Date();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();

  for (const f of files) {
    const name = encoder.encode(f.name);
    const data = typeof f.data === 'string' ? encoder.encode(f.data) : f.data;
    const crc = crc32(data);
    const deflated = data.length ? await deflateRaw(data) : data;
    const useDeflate = deflated.length < data.length;
    const body = useDeflate ? deflated : data;
    const method = useDeflate ? 8 : 0;

    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 names
    lv.setUint16(8, method, true);
    lv.setUint16(10, time, true);
    lv.setUint16(12, date, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, body.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);

    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, body.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);

    locals.push(local, body);
    centrals.push(central);
    offset += local.length + body.length;
  }

  const cdSize = centrals.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const out = new Uint8Array(offset + cdSize + end.length);
  let p = 0;
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, p);
    p += part.length;
  }
  return out;
}
