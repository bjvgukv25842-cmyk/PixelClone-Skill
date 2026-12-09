import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { createOriginalAssetCollector, makeLocalMediaResponse, readLocalOriginalMediaManifest } from './reference-assets.mjs';

function response(url, type, body, contentType = 'application/octet-stream') {
  return {
    url: () => url, status: () => 200,
    request: () => ({ resourceType: () => type }),
    headers: () => ({ 'content-type': contentType }),
    body: async () => body
  };
}

async function withCollector(check, options) {
  const output = mkdtempSync(join(tmpdir(), 'pixelclone-assets-'));
  const page = new EventEmitter();
  const collector = createOriginalAssetCollector(page, output, options);
  try { await check(page, collector, output); }
  finally { rmSync(output, { recursive: true, force: true }); }
}

test('local media routing preserves single byte-range response semantics', () => {
  const original = Buffer.from('0123456789');
  const complete = makeLocalMediaResponse(original, null);
  assert.equal(complete.status, 200);
  assert.equal(complete.headers['content-length'], '10');
  assert.deepEqual(complete.body, original);
  const range = makeLocalMediaResponse(original, 'bytes=2-5');
  assert.equal(range.status, 206);
  assert.equal(range.headers['content-range'], 'bytes 2-5/10');
  assert.equal(range.headers['content-length'], '4');
  assert.deepEqual(range.body, Buffer.from('2345'));
  const suffix = makeLocalMediaResponse(original, 'bytes=-3');
  assert.equal(suffix.status, 206);
  assert.equal(suffix.headers['content-range'], 'bytes 7-9/10');
  assert.deepEqual(suffix.body, Buffer.from('789'));
  const unsatisfiable = makeLocalMediaResponse(original, 'bytes=12-');
  assert.equal(unsatisfiable.status, 416);
  assert.equal(unsatisfiable.headers['content-range'], 'bytes */10');
  assert.equal(unsatisfiable.body.length, 0);
});

test('local original media manifests verify complete files against exact public source URLs', async () => {
  const output = mkdtempSync(join(tmpdir(), 'pixelclone-media-manifest-'));
  try {
    const media = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftyp'), Buffer.alloc(16)]);
    const digest = createHash('sha256').update(media).digest('hex');
    writeFileSync(join(output, 'clip.mp4'), media);
    writeFileSync(join(output, 'media.json'), JSON.stringify({ files: [{
      file: 'clip.mp4',
      sourceUrl: 'https://cdn.example.test/clip.mp4',
      sha256: digest,
      contentType: 'video/mp4'
    }] }));
    const [asset] = readLocalOriginalMediaManifest(join(output, 'media.json'));
    assert.equal(asset.sourceUrl, 'https://cdn.example.test/clip.mp4');
    assert.deepEqual(asset.buffer, media);
    writeFileSync(join(output, 'media.json'), JSON.stringify({ files: [{
      file: 'clip.mp4', sourceUrl: 'https://cdn.example.test/clip.mp4', sha256: '0'.repeat(64), contentType: 'video/mp4'
    }] }));
    assert.throws(() => readLocalOriginalMediaManifest(join(output, 'media.json')), /SHA-256 mismatch/);
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
});

test('reference assets include only audited original binary resources with redacted source URLs', async () => {
  await withCollector(async (page, collector) => {
    const png = PNG.sync.write(new PNG({ width: 1, height: 1 }));
    page.emit('response', response('https://example.test/image.png?private-token=secret', 'image', png, 'image/png'));
    page.emit('response', response('https://example.test/font.woff2', 'font', Buffer.from('wOF2test'), 'font/woff2'));
    page.emit('response', response('https://example.test/app.js', 'script', Buffer.from('source code'), 'text/javascript'));
    page.emit('response', response('https://example.test/art.svg', 'image', Buffer.from('<svg/>'), 'image/svg+xml'));
    const result = await collector.finish();
    const manifest = JSON.parse(readFileSync(result.manifestPath, 'utf8'));
    assert.equal(result.count, 2);
    assert.equal(result.completed, true);
    assert.deepEqual(result.auditFailures, []);
    assert.ok(manifest.files.some(file => file.source === 'https://example.test/image.png'));
    assert.ok(manifest.files.some(file => file.source === 'https://example.test/font.woff2'));
    assert.ok(!readFileSync(result.manifestPath, 'utf8').includes('private-token'));
  });
});

test('verified local originals satisfy a browser response whose body is unavailable', async () => {
  await withCollector(async (page, collector) => {
    const original = PNG.sync.write(new PNG({ width: 1, height: 1 }));
    const sourceUrl = 'https://example.test/image.png?temporary-signature=secret';
    collector.addOriginalAsset({ buffer: original, sourceUrl, resourceType: 'image', contentType: 'image/png' });
    const unavailable = response(sourceUrl, 'image', null, 'image/png');
    unavailable.body = async () => { throw new Error('Fulfilled response body is unavailable'); };
    page.emit('response', unavailable);
    const result = await collector.finish();
    const manifest = JSON.parse(readFileSync(result.manifestPath, 'utf8'));
    assert.equal(result.count, 1);
    assert.deepEqual(result.excluded, []);
    assert.deepEqual(result.auditFailures, []);
    assert.equal(manifest.files[0].source, 'https://example.test/image.png');
    assert.deepEqual(readFileSync(join(result.directory, manifest.files[0].path)), original);
  });
});

test('disguised scripts and shader-bearing models are rejected before writing assets', async () => {
  await withCollector(async (page, collector) => {
    page.emit('response', response('https://example.test/fake.png', 'image', Buffer.from('source code'), 'image/png'));
    page.emit('response', response('https://example.test/model.gltf', 'fetch', Buffer.from(JSON.stringify({
      asset: { version: '2.0' }, extensionsUsed: ['KHR_techniques_webgl'], shaders: []
    })), 'model/gltf+json'));
    const result = await collector.finish();
    assert.equal(result.count, 0);
    assert.deepEqual(readdirSync(result.directory), []);
    assert.ok(result.auditFailures.some(reason => reason.includes('file signature mismatch')));
    assert.ok(result.auditFailures.some(reason => reason.includes('unapproved model extension')));
  });
});

test('a delayed response cannot write files or mutate results after collection timeout', async () => {
  await withCollector(async (page, collector) => {
    let completeBody;
    const delayed = response('https://example.test/late.png', 'image', null, 'image/png');
    delayed.body = () => new Promise(resolve => { completeBody = resolve; });
    page.emit('response', delayed);
    const result = await collector.finish();
    const before = JSON.stringify(result);
    assert.equal(result.completed, false);
    assert.match(result.excluded[0].reason, /timed out/);
    completeBody(PNG.sync.write(new PNG({ width: 1, height: 1 })));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(readdirSync(result.directory), []);
    assert.equal(JSON.stringify(result), before);
    assert.equal(await collector.finish(), result);
    assert.equal(page.listenerCount('response'), 0);
  }, { waitMs: 5 });
});

test('partial media is retained as a diagnostic and not as a complete video asset', async () => {
  await withCollector(async (page, collector) => {
    const partial = response('https://example.test/video.mp4?token=secret', 'media', Buffer.from('0000ftyp'));
    partial.status = () => 206;
    partial.body = () => { throw new Error('Partial body must not be read'); };
    page.emit('response', partial);
    const result = await collector.finish();
    assert.equal(result.count, 0);
    assert.match(result.excluded[0].reason, /partial response/);
    assert.equal(result.excluded[0].source, 'https://example.test/video.mp4');
  });
});

test('browser body errors cannot disclose query credentials in collector diagnostics', async () => {
  await withCollector(async (page, collector) => {
    const unavailable = response('https://example.test/image.png?token=secret', 'image', null, 'image/png');
    unavailable.body = async () => { throw new Error('Failed https://example.test/image.png?token=secret'); };
    page.emit('response', unavailable);
    const result = await collector.finish();
    assert.equal(result.excluded[0].reason, 'asset body unavailable');
    assert.ok(!JSON.stringify(result).includes('secret'));
  });
});

test('oversized original assets are excluded and reported', async () => {
  await withCollector(async (page, collector) => {
    page.emit('response', response('https://example.test/large.png', 'image', Buffer.alloc(12), 'image/png'));
    const result = await collector.finish();
    assert.equal(result.count, 0);
    assert.match(result.excluded[0].reason, /oversized/);
  }, { maxBytes: 8 });
});
