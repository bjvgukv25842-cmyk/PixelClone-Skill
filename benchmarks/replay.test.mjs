import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertLocalCandidateUrl, isCandidateRequestAllowed } from './candidate-origin.mjs';
import { verifyDynamicReplays } from './records.mjs';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';

test('candidate replay accepts only a local origin', () => {
  assert.equal(assertLocalCandidateUrl('http://127.0.0.1:3000/').hostname, '127.0.0.1');
  assert.throws(() => assertLocalCandidateUrl('https://example.com/'), /local candidate URL/);
  assert.throws(() => assertLocalCandidateUrl('file:///tmp/page.html'), /local candidate URL/);
  assert.equal(isCandidateRequestAllowed('http://127.0.0.1:3000/', 'http://127.0.0.1:3000/image.png'), true);
  assert.equal(isCandidateRequestAllowed('http://127.0.0.1:3000/', 'http://127.0.0.1:3001/image.png'), false);
});

test('candidate replay blocks external page resources and records the failure', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'pixelclone-replay-origin-'));
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end('<!doctype html><title>Candidate</title><img src="https://example.com/reference.png">');
  });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const tracePath = join(temp, 'trace.json');
    const output = join(temp, 'output');
    writeFileSync(tracePath, JSON.stringify({ pointerType: 'mouse',
      viewport: { width: 390, height: 844, deviceScaleFactor: 1 },
      events: [{ type: 'capture', label: 'initial', atMs: 200 }] }));
    const script = fileURLToPath(new URL('./replay.mjs', import.meta.url));
    const url = `http://127.0.0.1:${server.address().port}/`;
    const child = spawn(process.execPath, [script, url, tracePath, output]);
    const status = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });
    assert.equal(status, 2);
    const replay = JSON.parse(readFileSync(join(output, 'replay.json'), 'utf8'));
    assert.ok(replay.diagnostics.some(item => item.type === 'external-request-blocked' &&
      item.url === 'https://example.com/reference.png'));
  } finally {
    await new Promise(resolve => server.close(resolve));
    rmSync(temp, { recursive: true, force: true });
  }
});

test('dynamic pass requires intact desktop and touch recordings and frames', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'pixelclone-dynamic-evidence-'));
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Candidate</title><main>Page</main>');
  });
  const run = { id: 'run-1' };
  const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${server.address().port}/`;
    const dynamicReplays = {};
    for (const [device, viewport, pointerType] of [
      ['desktop', { width: 1440, height: 900, deviceScaleFactor: 1 }, 'mouse'],
      ['touch', { width: 390, height: 844, deviceScaleFactor: 1 }, 'touch']
    ]) {
      const relativePath = `benchmarks/runs/evaluations/${run.id}/submission-0/${device}/replay.json`;
      const output = join(temp, `benchmarks/runs/evaluations/${run.id}/submission-0/${device}`);
      mkdirSync(output, { recursive: true });
      const tracePath = join(temp, `${device}-trace.json`);
      writeFileSync(tracePath, JSON.stringify({ pointerType, viewport, events: [
        { type: 'capture', label: 'start', atMs: 100 },
        { type: 'pause', atMs: 250 },
        { type: 'capture', label: 'end', atMs: 500 }
      ] }));
      const script = fileURLToPath(new URL('./replay.mjs', import.meta.url));
      const child = spawn(process.execPath, [script, url, tracePath, output]);
      const status = await new Promise((resolve, reject) => {
        child.on('error', reject);
        child.on('close', resolve);
      });
      assert.equal(status, 0);
      dynamicReplays[device] = { path: relativePath, sha256: hash(join(temp, relativePath)) };
    }
    const data = { dynamic: true, dynamicReplays };
    const touchReplayPath = join(temp, dynamicReplays.touch.path);
    const originalTouchReplay = readFileSync(touchReplayPath, 'utf8');
    const browserVersion = JSON.parse(originalTouchReplay).browserVersion;
    const verify = () => verifyDynamicReplays(run, data, 0, temp, browserVersion);
    const mutateReplay = change => {
      const replay = JSON.parse(originalTouchReplay);
      change(replay);
      writeFileSync(touchReplayPath, JSON.stringify(replay));
      dynamicReplays.touch.sha256 = hash(touchReplayPath);
    };
    assert.doesNotThrow(verify);
    assert.throws(() => verifyDynamicReplays(run, data, 0, temp, 'wrong-browser'), /browser version/);
    mutateReplay(replay => { replay.finalObservation.failedImages = ['missing.png']; });
    assert.throws(verify, /failed assets/);
    mutateReplay(replay => { replay.finalObservation.horizontalOverflowCssPx = 12; });
    assert.throws(verify, /overflow/);
    mutateReplay(replay => { replay.finalObservation.fonts[0] = { status: 'error' }; });
    assert.throws(verify, /failed assets/);
    const capturePath = join(temp, 'benchmarks/runs/evaluations/run-1/submission-0/touch/start.json');
    const originalCapture = readFileSync(capturePath, 'utf8');
    const capture = JSON.parse(originalCapture);
    capture.observation.pendingImages = ['late.png'];
    writeFileSync(capturePath, JSON.stringify(capture));
    mutateReplay(replay => { replay.evidence.captures.start.observationSha256 = hash(capturePath); });
    assert.throws(verify, /capture start has failed assets/);
    writeFileSync(capturePath, originalCapture);
    writeFileSync(touchReplayPath, originalTouchReplay);
    dynamicReplays.touch.sha256 = hash(touchReplayPath);
    assert.throws(() => verifyDynamicReplays(run, { ...data, dynamicReplays: { desktop: dynamicReplays.desktop } }, 0, temp), /desktop and touch/);
    const frame = join(temp, 'benchmarks/runs/evaluations/run-1/submission-0/touch/end.png');
    writeFileSync(frame, Buffer.from('altered'));
    assert.throws(() => verifyDynamicReplays(run, data, 0, temp), /capture hash mismatch/);
  } finally {
    await new Promise(resolve => server.close(resolve));
    rmSync(temp, { recursive: true, force: true });
  }
});
