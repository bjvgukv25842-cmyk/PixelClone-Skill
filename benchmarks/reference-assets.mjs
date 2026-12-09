import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { auditAssetBuffer, auditInputAssets } from './input-audit.mjs';

const allowed = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.woff', '.woff2', '.ttf', '.otf', '.mp4', '.webm', '.gltf', '.glb']);
const mimeExtensions = new Map([
  ['image/png', '.png'], ['image/jpeg', '.jpg'], ['image/gif', '.gif'],
  ['image/webp', '.webp'], ['image/avif', '.avif'],
  ['font/woff', '.woff'], ['font/woff2', '.woff2'], ['font/ttf', '.ttf'],
  ['font/otf', '.otf'], ['application/font-woff', '.woff'],
  ['video/mp4', '.mp4'], ['video/webm', '.webm'],
  ['model/gltf+json', '.gltf'], ['model/gltf-binary', '.glb']
]);
const sha256 = data => createHash('sha256').update(data).digest('hex');

export function makeLocalMediaResponse(buffer, rangeHeader, contentType = 'video/mp4') {
  if (!Buffer.isBuffer(buffer)) throw new Error('Local media must be a Buffer');
  const size = buffer.length;
  const commonHeaders = { 'accept-ranges': 'bytes', 'content-type': contentType };
  if (!rangeHeader) {
    return { status: 200, headers: { ...commonHeaders, 'content-length': String(size) }, body: buffer };
  }
  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
  const invalid = () => ({
    status: 416,
    headers: { ...commonHeaders, 'content-range': `bytes */${size}`, 'content-length': '0' },
    body: Buffer.alloc(0)
  });
  if (!match || (!match[1] && !match[2])) return invalid();
  let start;
  let end;
  if (!match[1]) {
    const suffixLength = Number(match[2]);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return invalid();
    start = Math.max(0, size - suffixLength);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Number(match[2]) : size - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start) return invalid();
    end = Math.min(end, size - 1);
  }
  const body = buffer.subarray(start, end + 1);
  return {
    status: 206,
    headers: { ...commonHeaders, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(body.length) },
    body
  };
}

export function readLocalOriginalMediaManifest(manifestPath, { maxBytes = 50 * 1024 * 1024 } = {}) {
  const path = resolve(manifestPath);
  const manifest = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(manifest.files) || !manifest.files.length) {
    throw new Error('Local original media manifest needs a non-empty files array');
  }
  const sources = new Set();
  const files = new Set();
  return manifest.files.map(entry => {
    if (!entry || typeof entry.file !== 'string' || !entry.file || isAbsolute(entry.file) ||
        entry.file.split(/[\\/]/).some(part => !part || part === '.' || part === '..') ||
        typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256) ||
        typeof entry.sourceUrl !== 'string' || entry.contentType !== 'video/mp4') {
      throw new Error('Invalid local original media manifest entry');
    }
    const source = new URL(entry.sourceUrl);
    if (source.protocol !== 'https:' || source.username || source.password || source.search || source.hash ||
        extname(source.pathname).toLowerCase() !== '.mp4') {
      throw new Error('Local original media source must be a public HTTPS MP4 URL without query data');
    }
    const canonicalSource = `${source.origin}${source.pathname}`;
    if (sources.has(canonicalSource) || files.has(entry.file)) {
      throw new Error('Duplicate local original media source or file');
    }
    sources.add(canonicalSource);
    files.add(entry.file);
    const mediaPath = resolve(dirname(path), entry.file);
    if (statSync(mediaPath).size > maxBytes) throw new Error('Local original media exceeds size limit');
    const buffer = readFileSync(mediaPath);
    if (sha256(buffer) !== entry.sha256) throw new Error(`Local original media SHA-256 mismatch: ${entry.file}`);
    const failures = auditAssetBuffer(buffer, '.mp4');
    if (failures.length) throw new Error(`Local original media failed input audit: ${failures.join(', ')}`);
    return {
      buffer,
      sourceUrl: canonicalSource,
      resourceType: 'media',
      contentType: 'video/mp4',
      sha256: entry.sha256
    };
  });
}

export function createOriginalAssetCollector(page, output, { maxBytes = 50 * 1024 * 1024, waitMs = 15000 } = {}) {
  const directory = resolve(output, 'assets');
  const files = new Map();
  const excluded = [];
  const rejected = [];
  const localSources = new Set();
  const pending = [];
  let sealed = false;
  let finishing;
  mkdirSync(directory, { recursive: true });

  async function collect(response) {
    const request = response.request();
    const type = request.resourceType();
    if (!['image', 'font', 'media', 'fetch', 'xhr'].includes(type) || response.status() < 200 || response.status() >= 300) return;
    let url;
    try { url = new URL(response.url()); }
    catch { return; }
    if (!['http:', 'https:'].includes(url.protocol)) return;
    const contentType = (response.headers()['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    const extension = extname(url.pathname).toLowerCase() || mimeExtensions.get(contentType);
    if (!allowed.has(extension)) return;
    const source = `${url.origin}${url.pathname}`;
    if (localSources.has(source)) return;
    if (response.status() === 206 || response.headers()['content-range']) {
      excluded.push({ source, reason: 'partial response cannot be frozen as a complete asset' });
      return;
    }
    const declaredSize = Number(response.headers()['content-length']);
    if (declaredSize > maxBytes) {
      excluded.push({ source, reason: 'asset exceeds size limit' });
      return;
    }
    try {
      const body = await response.body();
      // An outstanding browser response must not mutate a finalized package.
      if (sealed) return;
      if (!body.length || body.length > maxBytes) {
        excluded.push({ source, reason: 'empty or oversized asset' });
        return;
      }
      const digest = sha256(body);
      const name = `${digest}${extension}`;
      const failures = auditAssetBuffer(body, extension);
      if (failures.length) {
        rejected.push(...failures.map(reason => `${name}: ${reason}`));
        excluded.push({ source, reason: 'asset failed input audit' });
        return;
      }
      if (!files.has(name)) {
        writeFileSync(resolve(directory, name), body);
        files.set(name, { path: name, sha256: digest, source, contentType, resourceType: type });
      }
    } catch {
      if (!sealed) excluded.push({ source, reason: 'asset body unavailable' });
    }
  }

  const onResponse = response => { pending.push(collect(response)); };
  page.on('response', onResponse);
  return {
    addOriginalAsset({ buffer, sourceUrl, resourceType, contentType }) {
      if (sealed) throw new Error('Cannot add an original asset after collection is sealed');
      if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > maxBytes) {
        throw new Error('Local original asset is empty or exceeds the size limit');
      }
      const url = new URL(sourceUrl);
      if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Original asset needs an HTTP source URL');
      const source = `${url.origin}${url.pathname}`;
      const normalizedType = contentType.split(';')[0].trim().toLowerCase();
      const extension = extname(url.pathname).toLowerCase() || mimeExtensions.get(normalizedType);
      if (!allowed.has(extension)) throw new Error('Original asset type is not allowed');
      const failures = auditAssetBuffer(buffer, extension);
      if (failures.length) throw new Error(`Original asset failed input audit: ${failures.join(', ')}`);
      const digest = sha256(buffer);
      const name = `${digest}${extension}`;
      if (!files.has(name)) {
        writeFileSync(resolve(directory, name), buffer);
        files.set(name, { path: name, sha256: digest, source, contentType: normalizedType, resourceType });
      }
      localSources.add(source);
      return { path: name, sha256: digest, source };
    },
    finish() {
      finishing ??= finish();
      return finishing;
    }
  };

  async function finish() {
    page.off('response', onResponse);
    let timer;
    const completed = await Promise.race([
      Promise.all(pending).then(() => true),
      new Promise(resolveTimeout => { timer = setTimeout(() => resolveTimeout(false), waitMs); })
    ]);
    clearTimeout(timer);
    sealed = true;
    if (!completed) excluded.push({ source: null, reason: 'asset collection timed out' });
    const manifest = { files: [...files.values()].sort((a, b) => a.path.localeCompare(b.path)) };
    const manifestPath = resolve(output, 'assets.json');
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    return {
      directory, manifestPath, manifestSha256: sha256(readFileSync(manifestPath)),
      count: manifest.files.length, completed, excluded,
      auditFailures: [...rejected, ...auditInputAssets(directory, manifest)]
    };
  }
}
