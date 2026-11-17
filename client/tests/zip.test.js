/** vLabs packages (.zip): the reader's limits and the writer (client/src/lib/zip.js). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { ZIP_LIMITS, ZipError, buildZip, readPackage, unsafeEntryName } from '../src/lib/zip.js';

const TEMPLATE = JSON.stringify({ kind: 'lab', title: 'Zip test', content: [] });
const PNG = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  ),
);

/** Overwrite a 32-bit field of the named entry's central (and local) record. */
function patchSizes(zip, name, { size, compressedSize }) {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const encoded = new TextEncoder().encode(name);
  for (let i = 0; i + 4 <= zip.length; i++) {
    const sig = view.getUint32(i, true);
    const isCentral = sig === 0x02014b50;
    const isLocal = sig === 0x04034b50;
    if (!isCentral && !isLocal) continue;
    const nameAt = i + (isCentral ? 46 : 30);
    const nameLen = view.getUint16(i + (isCentral ? 28 : 26), true);
    if (nameLen !== encoded.length) continue;
    if (!encoded.every((b, k) => zip[nameAt + k] === b)) continue;
    const base = isCentral ? i + 20 : i + 18;
    if (compressedSize !== undefined) view.setUint32(base, compressedSize, true);
    if (size !== undefined) view.setUint32(base + 4, size, true);
  }
  return zip;
}

async function refused(zip, re) {
  await assert.rejects(readPackage(zip), (err) => {
    assert.ok(err instanceof ZipError, `ZipError, got ${err}`);
    assert.match(err.message, re);
    return true;
  });
}

test('a vLabs package reads back: template.json and images, template.md skipped', async () => {
  const zip = await buildZip([
    { name: 'template.md', data: '# readable copy' },
    { name: 'template.json', data: TEMPLATE },
    { name: 'images/', data: new Uint8Array(0) },
    { name: 'images/rack.png', data: PNG },
    { name: 'images/Bench 2.JPG', data: PNG },
    { name: '__MACOSX/._rack.png', data: 'junk' },
    { name: 'notes.txt', data: 'not read' },
  ]);
  const pkg = await readPackage(zip);
  assert.equal(pkg.templateJson, TEMPLATE);
  assert.deepEqual(
    pkg.images.map((i) => i.name),
    ['rack.png', 'Bench 2.JPG'],
  );
  assert.deepEqual([...pkg.images[0].bytes], [...PNG]);
  assert.deepEqual(pkg.leftOut, ['notes.txt']);
  // A Blob works as well as bytes (what a file picker gives).
  assert.equal((await readPackage(new Blob([zip]))).templateJson, TEMPLATE);
});

test('entry names that escape a folder refuse the whole package', async () => {
  for (const name of [
    '../evil.png',
    'images/../../evil.png',
    'images/..\\..\\evil.png',
    '/etc/passwd',
    '\\windows\\evil.png',
    'C:/evil.png',
    'c:evil.png',
  ]) {
    assert.ok(unsafeEntryName(name), name);
    const zip = await buildZip([
      { name: 'template.json', data: TEMPLATE },
      { name, data: 'x' },
    ]);
    await refused(zip, /refused/);
  }
  for (const name of ['template.json', 'images/a.png', 'images/a..b.png']) {
    assert.equal(unsafeEntryName(name), '', name);
  }
});

test(`more than ${ZIP_LIMITS.entries} entries are refused`, async () => {
  const files = [{ name: 'template.json', data: TEMPLATE }];
  for (let i = 0; i < ZIP_LIMITS.entries; i++) files.push({ name: `images/${i}.png`, data: PNG });
  await refused(await buildZip(files), /at most 200/);
  files.pop();
  assert.equal((await readPackage(await buildZip(files))).images.length, ZIP_LIMITS.entries - 1);
});

test('an image over 3 MB is refused before it is inflated', async () => {
  const big = new Uint8Array(randomBytes(ZIP_LIMITS.imageBytes + 1));
  const zip = await buildZip([
    { name: 'template.json', data: TEMPLATE },
    { name: 'images/huge.png', data: big },
  ]);
  await refused(zip, /images can be at most 3 MB/);
});

test('a package declaring more than 50 MB in all is refused from its directory alone', async () => {
  const files = [{ name: 'template.json', data: TEMPLATE }];
  for (let i = 0; i < 20; i++) files.push({ name: `images/${i}.png`, data: PNG });
  const zip = await buildZip(files);
  // Claim ~2.9 MB per image (the data stays tiny): 20 × 2.9 MB > 50 MB.
  for (let i = 0; i < 20; i++) patchSizes(zip, `images/${i}.png`, { size: 2.9 * 1024 * 1024 });
  await refused(zip, /more than 50 MB/);
});

test('a zip bomb (over 100:1) is refused, and a lying entry stops inflating', async () => {
  const zeros = new Uint8Array(20 * 1024 * 1024);
  const bomb = await buildZip([
    { name: 'template.json', data: TEMPLATE },
    { name: 'images/bomb.png', data: zeros.subarray(0, 2 * 1024 * 1024) },
  ]);
  await refused(bomb, /100:1/);

  // The directory says 1 KB; the data inflates to 20 MB. Inflating stops at 1 KB.
  const liar = await buildZip([
    { name: 'template.json', data: TEMPLATE },
    { name: 'images/liar.png', data: zeros },
  ]);
  patchSizes(liar, 'images/liar.png', { size: 1024 });
  await refused(liar, /larger than the package says/);
});

test('packages without template.json, or not zips at all, are refused clearly', async () => {
  await refused(await buildZip([{ name: 'template.md', data: '# lab' }]), /no template\.json/);
  await refused(new TextEncoder().encode('just text'), /not a \.zip file/);
  const damaged = await buildZip([{ name: 'template.json', data: TEMPLATE }]);
  damaged[30 + 'template.json'.length + 2] ^= 0xff; // inside the compressed data
  await assert.rejects(readPackage(damaged), ZipError);
});
