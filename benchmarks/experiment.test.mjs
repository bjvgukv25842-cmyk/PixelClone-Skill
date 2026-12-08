import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { PNG } from 'pngjs';
import { chromium } from 'playwright';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readJson, configPath, lockPath, buildRuns, verifyReferences, verifySpecs, readiness, assertBatchTwoLock } from './experiment.mjs';
import { applyEvent, assertEvaluationRequirements, outcome, recordEvent, summarize } from './records.mjs';
import { redIntroFraction, pixelSplashFraction } from './qualification-image.mjs';
import { publicId, internalRun, publicFeedback } from './review-public.mjs';
import { validateTrace, replayActions, observeFrame } from './replay.mjs';
import { auditInputAssets } from './input-audit.mjs';

const config = readJson(configPath);
const lock = readJson(lockPath);
const manifest = { runs: buildRuns(lock, config), groups: config.groups };

test('all eight reference files match the locked hashes', () => {
  const result = verifyReferences(lock);
  assert.deepEqual(result.failures, []);
  assert.equal(result.results.length, 8);
});

test('modified references fail verification', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pixelclone-refs-'));
  try {
    const caseItem = lock.cases[0];
    const dest = join(dir, caseItem.localReference);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, Buffer.alloc(24));
    const result = verifyReferences({ cases: [caseItem] }, dir);
    assert.ok(result.failures.some(item => item.includes('SHA-256 mismatch')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('first-batch static specifications are frozen against screenshots', () => {
  assert.deepEqual(verifySpecs(lock), []);
  const modified = structuredClone(lock);
  modified.cases.find(item => item.id === 'Design2Code-HARD:g0.png').specSha256 = 'incorrect';
  assert.match(verifySpecs(modified)[0], /hash mismatch/);
});

test('static specifications reject out-of-bounds and malformed geometry', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pixelclone-specs-'));
  const original = lock.cases.find(item => item.id === 'Design2Code-HARD:g0.png');
  const item = structuredClone(original);
  const spec = readJson(join(dirname(lockPath), 'specs/design2code-g0.json'));
  try {
    const referencePath = join(dir, item.localReference);
    const specPath = join(dir, item.specPath);
    mkdirSync(dirname(referencePath), { recursive: true });
    mkdirSync(dirname(specPath), { recursive: true });
    writeFileSync(referencePath, readFileSync(join(dirname(lockPath), '..', item.localReference)).subarray(0, 24));
    const check = changed => {
      const content = JSON.stringify(changed);
      writeFileSync(specPath, content);
      item.specSha256 = createHash('sha256').update(content).digest('hex');
      return verifySpecs({ cases: [item] }, dir);
    };
    assert.deepEqual(check(spec), []);
    for (const mutate of [
      value => { value.regions[0].x = -1; },
      value => { value.regions[0].width = value.viewport.width + 1; },
      value => { value.regions[0].height = 0; },
      value => { value.anchors[0].y = value.viewport.height; },
      value => { value.anchors[0].x = 0.5; }
    ]) {
      const changed = structuredClone(spec);
      mutate(changed);
      assert.match(check(changed)[0], /invalid static specification/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('run numbering is unique and candidate repeats are separate', () => {
  assert.equal(manifest.runs.length, 40);
  assert.equal(manifest.runs.filter(item => item.batch === 1).length, 16);
  assert.equal(manifest.runs.filter(item => item.groupId === 'C' && item.repeat === 2).length, 4);
  assert.equal(new Set(manifest.runs.map(item => item.id)).size, 40);
});

test('preparation cannot be mistaken for a frozen experiment', () => {
  const state = readiness(lock, config);
  assert.equal(state.ready, false);
  assert.ok(state.reasons.some(item => item.includes('dynamic reference')));
});

test('verification separates frozen input readiness from formal execution readiness', () => {
  const result = JSON.parse(execFileSync(process.execPath, [join(dirname(lockPath), 'verify.mjs')], { encoding: 'utf8' }));
  assert.equal(result.readyToFreezeInputs, false);
  assert.equal(result.readyForFormalRuns, false);
  assert.ok(result.inputBlockers.some(reason => reason.includes('dynamic reference')));
  assert.ok(result.executionBlockers.some(reason => reason.includes('network allowlist')));
});

test('first-batch freeze cannot write second-batch run records', () => {
  const firstBatchManifest = { ...manifest, status: 'frozen', frozenBatches: [1] };
  const secondBatchRun = manifest.runs.find(run => run.batch === 2);
  assert.throws(() => recordEvent(firstBatchManifest, {
    runId: secondBatchRun.id,
    type: 'submission',
    data: { status: 'complete', artifactPath: 'unused.png', elapsedSeconds: 1 }
  }), /Batch 2 inputs have not been frozen/);
});

test('batch-two lock preserves first-batch inputs and all case identities', () => {
  const second = structuredClone(lock);
  second.cases.find(item => item.batch === 2).specPath = 'benchmarks/specs/future.json';
  assert.doesNotThrow(() => assertBatchTwoLock(lock, second));
  second.cases[0].specSha256 = 'changed';
  assert.throws(() => assertBatchTwoLock(lock, second), /changed a first-batch case/);
  second.cases[0] = structuredClone(lock.cases[0]);
  second.cases.find(item => item.batch === 2).sha256 = 'changed';
  assert.throws(() => assertBatchTwoLock(lock, second), /changed a case identity or reference/);
});

test('batch-two readiness includes its missing specifications and dynamic references', () => {
  const state = readiness(lock, config, undefined, 2);
  assert.ok(state.reasons.some(reason => reason.includes('g20.png: missing static specification')));
  assert.ok(state.reasons.some(reason => reason.includes('palmo-scroll: dynamic reference is not frozen')));
  assert.ok(state.reasons.some(reason => reason.includes('kavieng-cards: dynamic reference is not frozen')));
});

test('red intro still visible at the nominal end fails visual qualification', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pixelclone-intro-'));
  try {
    const image = new PNG({ width: 10, height: 10 });
    for (let i = 0; i < image.data.length; i += 4) {
      image.data.set([207, 24, 48, 255], i);
    }
    const path = join(dir, 'intro.png');
    writeFileSync(path, PNG.sync.write(image));
    assert.equal(redIntroFraction(path), 1);
    image.data.set([0, 0, 0, 255], 0);
    writeFileSync(path, PNG.sync.write(image));
    assert.equal(redIntroFraction(path), 0.99);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('lettering over a red intro cannot hide a stuck preloader', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pixelclone-intro-lettering-'));
  try {
    const image = new PNG({ width: 10, height: 10 });
    for (let i = 0; i < image.data.length; i += 4) {
      image.data.set(i < image.data.length * 0.85 ? [207, 24, 48, 255] : [255, 255, 255, 255], i);
    }
    const path = join(dir, 'intro.png');
    writeFileSync(path, PNG.sync.write(image));
    assert.ok(redIntroFraction(path) > 0.5);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Pixel splash still visible after clicking menu fails qualification', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pixelclone-menu-splash-'));
  try {
    const image = new PNG({ width: 10, height: 10 });
    for (let i = 0; i < image.data.length; i += 4) image.data.set([255, 83, 84, 255], i);
    const path = join(dir, 'splash.png');
    writeFileSync(path, PNG.sync.write(image));
    assert.equal(pixelSplashFraction(path), 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('first submission is retained through corrections and limits apply', () => {
  const records = { runs: {} };
  const runId = manifest.runs[0].id;
  const submission = (artifactPath, elapsedSeconds = 60) => ({ runId, type: 'submission', data: { status: 'complete', artifactPath, elapsedSeconds } });
  applyEvent(records, manifest, submission('first'));
  applyEvent(records, manifest, submission('second'));
  applyEvent(records, manifest, submission('third'));
  assert.deepEqual(records.runs[runId].submissions.map(item => item.artifactPath), ['first', 'second', 'third']);
  assert.throws(() => applyEvent(records, manifest, submission('fourth')), /Correction limit/);
  applyEvent(records, manifest, { runId, type: 'infrastructure-retry', reason: 'Browser failed to launch' });
  assert.throws(() => applyEvent(records, manifest, { runId, type: 'infrastructure-retry', reason: 'Again' }), /retry limit/);
});

test('evaluations are retained separately for the first submission and each correction', () => {
  const records = { runs: {} };
  const run = manifest.runs[0];
  const evaluation = pass => ({ requirements: [{ id: 'layout', pass }], visual: pass, functional: true, dynamic: null });
  applyEvent(records, manifest, { runId: run.id, type: 'submission', data: { status: 'complete', artifactPath: 'first.png', elapsedSeconds: 1 } });
  applyEvent(records, manifest, { runId: run.id, type: 'evaluation', data: evaluation(false) });
  applyEvent(records, manifest, { runId: run.id, type: 'submission', data: { status: 'complete', artifactPath: 'second.png', elapsedSeconds: 1 } });
  applyEvent(records, manifest, { runId: run.id, type: 'evaluation', data: evaluation(true) });
  assert.deepEqual(records.runs[run.id].evaluations.map(item => item.submissionNumber), [0, 1]);
  assert.equal(outcome(run, records.runs[run.id]).completion, 1);
  assert.throws(() => applyEvent(records, manifest, { runId: run.id, type: 'evaluation', submissionNumber: 0, data: evaluation(true) }), /already recorded/);
});

test('unknown requirements and empty human acceptance do not count as success', () => {
  const records = { runs: {} };
  const run = manifest.runs[0];
  applyEvent(records, manifest, { runId: run.id, type: 'submission', data: { status: 'complete', artifactPath: 'first', elapsedSeconds: 1 } });
  applyEvent(records, manifest, { runId: run.id, type: 'evaluation', data: { requirements: [{ id: 'layout', pass: true }, { id: 'font', pass: null }], visual: true, functional: true, dynamic: null } });
  applyEvent(records, manifest, { runId: run.id, type: 'review', data: { accept: null, visualScore: 100, completenessScore: 100, motionScore: 100 } });
  assert.equal(outcome(run, records.runs[run.id]).success, null);
  assert.equal(outcome(run, records.runs[run.id]).completion, 0.5);
  assert.equal(summarize(manifest, records).finalSuccessRateAvailable, false);
});

test('an explicit acceptance still requires machine and requirement passes', () => {
  const records = { runs: {} };
  const run = manifest.runs[0];
  applyEvent(records, manifest, { runId: run.id, type: 'submission', data: { status: 'complete', artifactPath: 'first', elapsedSeconds: 1 } });
  applyEvent(records, manifest, { runId: run.id, type: 'evaluation', data: { requirements: [{ id: 'layout', pass: false }], visual: false, functional: true, dynamic: null } });
  applyEvent(records, manifest, { runId: run.id, type: 'review', data: { accept: true, visualScore: 100 } });
  assert.equal(outcome(run, records.runs[run.id]).success, false);
});

test('report keeps primary comparisons, second attempts, time and scores separate', () => {
  const runs = [
    { id: 'a-1', caseId: 'case-a', groupId: 'A', repeat: 1, batch: 1, inputTrack: 'screenshot-only', maxCorrections: 2, budgetMinutes: 30 },
    { id: 'c-1', caseId: 'case-a', groupId: 'C', repeat: 1, batch: 1, inputTrack: 'screenshot-only', maxCorrections: 2, budgetMinutes: 30 },
    { id: 'c-2', caseId: 'case-a', groupId: 'C', repeat: 2, batch: 1, inputTrack: 'screenshot-only', maxCorrections: 2, budgetMinutes: 30 },
    { id: 'a-2', caseId: 'case-b', groupId: 'A', repeat: 1, batch: 2, inputTrack: 'screenshot-only', maxCorrections: 2, budgetMinutes: 30 }
  ];
  const localManifest = { runs, groups: [{ id: 'A' }, { id: 'C' }] };
  const records = { runs: {} };
  const complete = (runId, elapsedSeconds, accept, visualScore) => {
    applyEvent(records, localManifest, { runId, type: 'submission', data: { status: 'complete', artifactPath: `${runId}-first`, elapsedSeconds } });
    applyEvent(records, localManifest, { runId, type: 'evaluation', data: { requirements: [{ id: 'layout', pass: true }], visual: true, functional: true, dynamic: null } });
    applyEvent(records, localManifest, { runId, type: 'review', data: { accept, visualScore } });
  };
  complete('a-1', 60, true, 80);
  complete('c-1', 70, true, 90);
  complete('c-2', 80, null, 100);
  let report = summarize(localManifest, records);
  assert.equal(report.byGroup.A.planned, 2);
  assert.equal(report.byGroup.A.completion.average, 1);
  assert.equal(report.byGroup.A.completion.pending, 1);
  assert.equal(report.byGroup.A.elapsedSeconds.total, 60);
  assert.equal(report.byGroup.A.scores.visual.average, 80);
  assert.equal(report.byBatch[1].A.successRate, 1);
  assert.equal(report.byGroup.A.successRate, null);
  assert.equal(report.secondRuns.scores.visual.average, 100);
  assert.equal(report.secondRuns.successRate, null);
  assert.equal(report.repeatStability[0].bothSuccessful, null);
  assert.equal(report.batchOneSuccessRateAvailable, false);
  assert.equal(report.finalSuccessRateAvailable, false);

  applyEvent(records, localManifest, { runId: 'c-2', type: 'review', data: { accept: true, visualScore: 100 } });
  report = summarize(localManifest, records);
  assert.equal(report.repeatStability[0].bothSuccessful, true);
  assert.equal(report.batchOneSuccessRateAvailable, true);
  assert.equal(report.finalSuccessRateAvailable, false);
  assert.equal(report.byGroup.C.successRate, 1);
  assert.equal(report.secondRuns.successRate, 1);
});

test('formal evaluation must cover every frozen requirement exactly once', () => {
  const run = manifest.runs.find(item => item.caseId === 'Design2Code-HARD:g0.png');
  const frozen = { ...manifest, cases: lock.cases };
  const requirements = readJson(join(dirname(lockPath), 'specs/design2code-g0.json')).requirements
    .map(item => ({ id: item.id, pass: true }));
  const event = { runId: run.id, data: { requirements } };
  assert.doesNotThrow(() => assertEvaluationRequirements(frozen, event));
  assert.throws(() => assertEvaluationRequirements(frozen, { ...event, data: { requirements: requirements.slice(0, 1) } }), /match the frozen specification/);
  assert.throws(() => assertEvaluationRequirements(frozen, { ...event, data: { requirements: [...requirements.slice(0, -1), requirements[0]] } }), /match the frozen specification/);
});

test('failed requirement cannot pass under human acceptance, and correction clears prior review', () => {
  const records = { runs: {} };
  const run = manifest.runs[0];
  applyEvent(records, manifest, { runId: run.id, type: 'submission', data: { status: 'complete', artifactPath: 'first', elapsedSeconds: 1 } });
  applyEvent(records, manifest, { runId: run.id, type: 'evaluation', data: { requirements: [{ id: 'layout', pass: false }], visual: true, functional: true, dynamic: null } });
  applyEvent(records, manifest, { runId: run.id, type: 'review', data: { accept: true } });
  assert.equal(outcome(run, records.runs[run.id]).success, false);
  applyEvent(records, manifest, { runId: run.id, type: 'submission', data: { status: 'complete', artifactPath: 'second', elapsedSeconds: 1 } });
  assert.equal(outcome(run, records.runs[run.id]).success, null);
  assert.equal(outcome(run, records.runs[run.id]).pendingReview, true);
  assert.equal(summarize(manifest, records).finalSuccessRateAvailable, false);
});

test('budget overrun requires timeout status', () => {
  const records = { runs: {} };
  const run = manifest.runs[0];
  assert.throws(() => applyEvent(records, manifest, { runId: run.id, type: 'submission', data: { status: 'complete', artifactPath: 'first', elapsedSeconds: run.budgetMinutes * 60 + 1 } }), /Budget exceeded/);
  applyEvent(records, manifest, { runId: run.id, type: 'submission', data: { status: 'timeout', artifactPath: 'first', elapsedSeconds: run.budgetMinutes * 60 + 1, failureReason: 'Generation exceeded the time budget' } });
  assert.equal(outcome(run, records.runs[run.id]).success, false);
});

test('infrastructure failures retain reasons and evidence without requiring an artifact', () => {
  const records = { runs: {} };
  const run = manifest.runs[0];
  const failure = { status: 'infrastructure-error', elapsedSeconds: 12,
    failureReason: 'Browser could not start', evidencePath: 'logs/browser-startup.json' };
  assert.throws(() => applyEvent(records, manifest, { runId: run.id, type: 'submission', data: { ...failure, failureReason: '' } }), /failureReason/);
  assert.throws(() => applyEvent(records, manifest, { runId: run.id, type: 'submission', data: { ...failure, artifactPath: '' } }), /artifactPath/);
  applyEvent(records, manifest, { runId: run.id, type: 'infrastructure-retry', reason: 'Browser startup failed', logPath: 'logs/browser-first.json' });
  applyEvent(records, manifest, { runId: run.id, type: 'submission', data: failure });
  const detail = summarize(manifest, records).details.find(item => item.id === run.id);
  assert.equal(detail.status, 'infrastructure-error');
  assert.equal(detail.failureReason, failure.failureReason);
  assert.equal(detail.evidencePath, failure.evidencePath);
  assert.equal(detail.artifactPath, null);
  assert.equal(detail.infrastructureRetries, 1);
  assert.equal(detail.success, false);
  assert.equal(summarize(manifest, records).byGroup[run.groupId].infrastructureErrors, 1);
});

test('non-complete submissions can preserve failure evidence without a generated artifact', () => {
  for (const status of ['incomplete', 'timeout', 'failed']) {
    const records = { runs: {} };
    const run = manifest.runs[0];
    const data = { status, elapsedSeconds: 3, failureReason: `${status} before output`, evidencePath: 'logs/run.json' };
    applyEvent(records, manifest, { runId: run.id, type: 'submission', data });
    const result = outcome(run, records.runs[run.id]);
    assert.equal(result.artifactPath, null);
    assert.equal(result.failureReason, data.failureReason);
    assert.equal(result.evidencePath, data.evidencePath);
    assert.equal(result.success, false);
  }
  assert.throws(() => applyEvent({ runs: {} }, manifest, { runId: manifest.runs[0].id, type: 'submission',
    data: { status: 'complete', elapsedSeconds: 3 } }), /artifactPath is required/);
});

test('public review IDs and backups do not expose internal group IDs', () => {
  const run = manifest.runs[0];
  const publicRunId = publicId({ ...manifest, cases: lock.cases }, run);
  assert.equal(publicRunId, '01-01-1');
  assert.equal(internalRun({ ...manifest, cases: lock.cases }, publicRunId).id, run.id);
  const backup = publicFeedback({ ...manifest, cases: lock.cases }, { runs: { [run.id]: { review: { accept: true, comment: 'OK' } } } });
  assert.equal(backup.feedback[0].id, publicRunId);
  assert.doesNotMatch(JSON.stringify(backup), /01-A-1/);
});

test('timed pointer replay validates sequence and records actual timing', async () => {
  const trace = {
    pointerType: 'mouse', viewport: { width: 390, height: 844, deviceScaleFactor: 1 },
    events: [
      { atMs: 0, type: 'move', x: 10, y: 10 },
      { atMs: 1, type: 'down', x: 10, y: 10 },
      { atMs: 2, type: 'move', x: 20, y: 20, durationMs: 16 },
      { atMs: 18, type: 'up', x: 20, y: 20 },
      { atMs: 19, type: 'scroll', deltaX: 0, deltaY: -50 },
      { atMs: 20, type: 'capture', label: 'reverse-end' }
    ]
  };
  const calls = [];
  const page = { mouse: {
    move: async (x, y) => calls.push(['move', x, y]),
    down: async () => calls.push(['down']),
    up: async () => calls.push(['up']),
    wheel: async (x, y) => calls.push(['wheel', x, y])
  } };
  const result = await replayActions(page, trace, async label => calls.push(['capture', label]));
  assert.deepEqual(calls.at(-1), ['capture', 'reverse-end']);
  assert.ok(calls.some(call => call[0] === 'wheel' && call[2] === -50));
  assert.ok(result.events.every(event => event.completedMs >= event.startedMs));
  assert.throws(() => validateTrace({ ...trace, events: trace.events.slice(0, 3) }), /pressed pointer/);
  assert.throws(() => validateTrace({ ...trace, events: [{ atMs: 0, type: 'capture', label: '../bad' }] }), /filename-safe/);
});

test('failed replay preserves completed actions and timing', async () => {
  const trace = {
    pointerType: 'mouse', viewport: { width: 390, height: 844, deviceScaleFactor: 1 },
    events: [
      { atMs: 0, type: 'move', x: 10, y: 10 },
      { atMs: 1, type: 'down', x: 10, y: 10 },
      { atMs: 2, type: 'up', x: 10, y: 10 }
    ]
  };
  const page = { mouse: {
    move: async () => {},
    down: async () => { throw new Error('Input dispatch failed'); },
    up: async () => {}
  } };
  await assert.rejects(() => replayActions(page, trace), error => {
    assert.match(error.message, /Input dispatch failed/);
    assert.deepEqual(error.replayEvents.map(event => event.type), ['move']);
    assert.ok(error.replayElapsedMs >= error.replayEvents[0].completedMs);
    return true;
  });
});

test('touch scroll moves the page with a real touch gesture', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    await page.goto('data:text/html,<meta name="viewport" content="width=device-width"><div style="height:3000px">Scroll target</div>');
    await replayActions(page, {
      pointerType: 'touch', viewport: { width: 390, height: 844, deviceScaleFactor: 1 },
      events: [{ atMs: 0, type: 'scroll', deltaX: 0, deltaY: 500 }]
    });
    await page.waitForTimeout(200);
    assert.ok(await page.evaluate(() => scrollY) > 100);
    await context.close();
  } finally {
    await browser.close();
  }
});

test('frame observation identifies failed images and mobile horizontal overflow', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    await page.goto('data:text/html,<meta name="viewport" content="width=device-width"><style>body{margin:0}.wide{width:500px;height:20px}</style><div class="wide"></div><img src="data:image/png;base64,invalid">');
    await page.locator('img').evaluate(image => image.decode().catch(() => {}));
    const frame = await observeFrame(page);
    assert.equal(frame.viewport.dpr, 1);
    assert.equal(frame.horizontalOverflowCssPx, 110);
    assert.ok(frame.viewport.scale < 1);
    assert.equal(frame.failedImages.length, 1);
    assert.deepEqual(frame.pendingImages, []);
  } finally {
    await browser.close();
  }
});

test('asset package audit rejects scripts, unlisted files and custom model shaders', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pixelclone-assets-'));
  const hash = value => createHash('sha256').update(value).digest('hex');
  try {
    const image = PNG.sync.write(new PNG({ width: 1, height: 1 }));
    const model = Buffer.from(JSON.stringify({ asset: { version: '2.0' }, extensionsUsed: ['KHR_materials_unlit'] }));
    writeFileSync(join(dir, 'image.png'), image);
    writeFileSync(join(dir, 'model.gltf'), model);
    const files = [{ path: 'image.png', sha256: hash(image) }, { path: 'model.gltf', sha256: hash(model) }];
    assert.deepEqual(auditInputAssets(dir, { files }), []);

    writeFileSync(join(dir, 'app.js'), 'console.log(1)');
    writeFileSync(join(dir, 'source.map'), '{}');
    const unsafe = Buffer.from(JSON.stringify({
      asset: { version: '2.0' }, extensionsUsed: ['KHR_techniques_webgl'],
      extensions: { KHR_techniques_webgl: { shaders: [{ uri: 'https://example.com/shader.glsl' }] } }
    }));
    writeFileSync(join(dir, 'model.gltf'), unsafe);
    const failures = auditInputAssets(dir, { files: [files[0], { path: 'model.gltf', sha256: hash(unsafe) }, { path: 'app.js', sha256: hash('console.log(1)') }] });
    assert.ok(failures.some(item => item.includes('prohibited file type')));
    assert.ok(failures.some(item => item.includes('unlisted asset')));
    assert.ok(failures.some(item => item.includes('unapproved model extension')));
    assert.ok(failures.some(item => item.includes('shader field')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
