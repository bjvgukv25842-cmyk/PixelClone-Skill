import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';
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

export function createOriginalAssetCollector(page, output, { maxBytes = 50 * 1024 * 1024, waitMs = 15000 } = {}) {
  const directory = resolve(output, 'assets');
  const files = new Map();
  const excluded = [];
  const rejected = [];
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
