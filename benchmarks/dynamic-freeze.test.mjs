import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PNG } from 'pngjs';
import { verifyDynamicFreeze } from './dynamic-freeze.mjs';
import { assertManifestConfiguration } from './experiment.mjs';

const sha = data => createHash('sha256').update(data).digest('hex');
const recordings = new Map();

function recording(width, height) {
  const key = `${width}x${height}`;
  if (!recordings.has(key)) {
    const dir = mkdtempSync(join(tmpdir(), 'pixelclone-video-'));
    const path = join(dir, 'recording.webm');
    try {
      const result = spawnSync('ffmpeg', [
        '-v', 'error', '-f', 'lavfi', '-i', `color=black:size=${key}:rate=2:duration=2`,
        '-c:v', 'libvpx', '-deadline', 'realtime', '-cpu-used', '8', '-y', path
      ], { timeout: 30000 });
      assert.equal(result.status, 0, `ffmpeg fixture failed: ${result.stderr?.toString()}`);
      recordings.set(key, readFileSync(path));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  return recordings.get(key);
}

function fixture() {
  const base = mkdtempSync(join(tmpdir(), 'pixelclone-freeze-'));
  const put = (path, data) => {
    const absolute = join(base, path);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, data);
    return { path, sha256: sha(readFileSync(absolute)) };
  };
  const json = (path, value) => put(path, `${JSON.stringify(value)}\n`);
  const png = (width, height) => PNG.sync.write(new PNG({ width, height }));
  const asset = put('assets/logo.png', png(1, 1));
  const assetManifest = json('assets.json', { files: [{ path: 'logo.png', sha256: asset.sha256 }] });
  const spec = json('spec.json', {
    caseId: 'dynamic-test', requirements: [{ id: 'entry' }], keyStates: ['end'],
    regions: { desktop: [{}], touch: [{}] }, anchors: { desktop: [{}], touch: [{}] }
  });
  const evidence = [];
  const repeats = { desktop: [], touch: [] };
  const records = { desktop: [], touch: [] };
  for (const [device, viewport] of Object.entries({ desktop: { width: 1440, height: 900 }, touch: { width: 390, height: 844 } })) {
    for (let repeat = 1; repeat <= 3; repeat++) {
      const dir = `captures/${device}/${repeat}`;
      const items = {
        screenshot: put(`${dir}/end.png`, png(viewport.width, viewport.height)),
        recording: put(`${dir}/recording.webm`, recording(viewport.width, viewport.height)),
        trace: json(`${dir}/trace.json`, {
          pointerType: device === 'desktop' ? 'mouse' : 'touch',
          viewport: { ...viewport, deviceScaleFactor: 1 },
          events: [{ atMs: 0, type: 'capture', label: 'end' }]
        }),
        observation: json(`${dir}/observation.json`, {
          viewport: { ...viewport, dpr: 1 }, layout: { heading: {} },
          fonts: [{ family: 'Test', status: 'loaded' }], computedStyles: { heading: {} }
        })
      };
      for (const [role, entry] of Object.entries(items)) evidence.push({ role, device, repeat, ...entry });
      const record = {
        device, repeat, viewport: { ...viewport, deviceScaleFactor: 1 }, browserVersion: '123.0',
        status: 'qualified', failure: null,
        events: [
          { type: 'snapshot', label: 'end', file: 'end.png', sha256: items.screenshot.sha256 },
          ...[['start', 100, 0], ['end', 1100, 1000]].map(([name, elapsedMs, videoTimeMs]) => ({
            type: 'observed-transition', name, source: 'video-frame-review', elapsedMs, videoTimeMs,
            uncertaintyMs: 33, recordingSha256: items.recording.sha256
          }))
        ], evidence: items
      };
      records[device].push(record);
      repeats[device].push(json(`${dir}/qualification.json`, record));
    }
  }
  const stabilityReport = json('stability.json', {
    caseId: 'dynamic-test', devices: {
      desktop: { eventSequenceStable: true, timingMeasurable: true, strictVisualStates: ['end'], strictTimedEvents: ['start', 'end'] },
      touch: { eventSequenceStable: true, timingMeasurable: true, strictVisualStates: ['end'], strictTimedEvents: ['start', 'end'] }
    }
  });
  const freeze = {
    schemaVersion: 1, caseId: 'dynamic-test', spec,
    inputPackage: { assetDirectory: 'assets', assetManifest, evidence },
    qualification: { decision: 'pass', reviewedAt: '2026-11-15T00:00:00Z', reason: 'stable', stabilityReport, repeats }
  };
  const item = { id: 'dynamic-test', snapshotStatus: 'frozen', freezePath: 'freeze.json' };
  const commit = () => { item.freezeSha256 = json(item.freezePath, freeze).sha256; };
  commit();
  return { base, put, json, freeze, item, records, commit };
}

function withFixture(check) {
  const state = fixture();
  try { check(state); }
  finally { rmSync(state.base, { recursive: true, force: true }); }
}

test('complete six-capture dynamic package passes the freeze gate', () => withFixture(({ item, base }) => {
  assert.deepEqual(verifyDynamicFreeze(item, base, '123.0'), []);
}));

test('each capture needs its own four linked evidence files', () => withFixture(state => {
  state.freeze.inputPackage.evidence.pop();
  state.commit();
  assert.match(verifyDynamicFreeze(state.item, state.base, '123.0')[0], /evidence is missing/);
}));

test('a WebM signature without decodable video cannot freeze', () => withFixture(state => {
  const entry = state.freeze.inputPackage.evidence.find(file =>
    file.device === 'desktop' && file.repeat === 1 && file.role === 'recording');
  const changed = state.put(entry.path, Buffer.from('1a45dfa300000000', 'hex'));
  entry.sha256 = changed.sha256;
  state.records.desktop[0].evidence.recording.sha256 = changed.sha256;
  for (const event of state.records.desktop[0].events.filter(event => event.type === 'observed-transition')) {
    event.recordingSha256 = changed.sha256;
  }
  state.freeze.qualification.repeats.desktop[0] = state.json('captures/desktop/1/qualification.json', state.records.desktop[0]);
  state.commit();
  assert.match(verifyDynamicFreeze(state.item, state.base, '123.0')[0], /recording cannot be decoded/);
}));

test('recording video dimensions must match the captured viewport', () => withFixture(state => {
  const entry = state.freeze.inputPackage.evidence.find(file =>
    file.device === 'desktop' && file.repeat === 1 && file.role === 'recording');
  const changed = state.put(entry.path, recording(390, 844));
  entry.sha256 = changed.sha256;
  state.records.desktop[0].evidence.recording.sha256 = changed.sha256;
  state.freeze.qualification.repeats.desktop[0] = state.json('captures/desktop/1/qualification.json', state.records.desktop[0]);
  state.commit();
  assert.match(verifyDynamicFreeze(state.item, state.base, '123.0')[0], /invalid video dimensions/);
}));

test('video must cover the annotated transition times', () => withFixture(state => {
  state.records.touch[0].events[2].elapsedMs = 2400;
  state.records.touch[0].events[2].videoTimeMs = 2300;
  state.freeze.qualification.repeats.touch[0] = state.json('captures/touch/1/qualification.json', state.records.touch[0]);
  state.commit();
  assert.match(verifyDynamicFreeze(state.item, state.base, '123.0')[0], /timed events need/);
}));

test('capture DPR and locked browser version are checked', () => withFixture(state => {
  assert.match(verifyDynamicFreeze(state.item, state.base, '124.0')[0], /invalid reference capture/);
  state.records.touch[2].viewport.deviceScaleFactor = 2;
  state.freeze.qualification.repeats.touch[2] = state.json('captures/touch/3/qualification.json', state.records.touch[2]);
  state.commit();
  assert.match(verifyDynamicFreeze(state.item, state.base, '123.0')[0], /invalid reference capture/);
}));

test('every snapshot hash is verified against its captured frame', () => withFixture(state => {
  state.records.desktop[0].events[0].sha256 = sha('wrong');
  state.freeze.qualification.repeats.desktop[0] = state.json('captures/desktop/1/qualification.json', state.records.desktop[0]);
  state.commit();
  assert.match(verifyDynamicFreeze(state.item, state.base, '123.0')[0], /missing or changed file/);
}));

test('resource failures in an otherwise complete capture prevent freezing', () => withFixture(state => {
  state.records.desktop[0].events.push({ type: 'resource-failure', resourceType: 'font' });
  state.freeze.qualification.repeats.desktop[0] = state.json('captures/desktop/1/qualification.json', state.records.desktop[0]);
  state.commit();
  assert.match(verifyDynamicFreeze(state.item, state.base, '123.0')[0], /resource failure/);
}));

test('HTTP resource errors in an otherwise complete capture prevent freezing', () => withFixture(state => {
  state.records.desktop[0].events.push({ type: 'resource-http-error', resourceType: 'font', status: 404 });
  state.freeze.qualification.repeats.desktop[0] = state.json('captures/desktop/1/qualification.json', state.records.desktop[0]);
  state.commit();
  assert.match(verifyDynamicFreeze(state.item, state.base, '123.0')[0], /resource failure/);
}));

test('strict visual states must exist in every corresponding capture', () => withFixture(state => {
  state.records.touch[1].events[0].label = 'different';
  state.freeze.qualification.repeats.touch[1] = state.json('captures/touch/2/qualification.json', state.records.touch[1]);
  state.commit();
  assert.match(verifyDynamicFreeze(state.item, state.base, '123.0')[0], /strict visual state is missing/);
}));

test('strict visual states must meet the frozen repeat-difference threshold', () => withFixture(state => {
  const frame = new PNG({ width: 390, height: 844 });
  frame.data.fill(255);
  const changed = state.put('captures/touch/2/end.png', PNG.sync.write(frame));
  const evidence = state.freeze.inputPackage.evidence.find(file =>
    file.device === 'touch' && file.repeat === 2 && file.role === 'screenshot');
  evidence.sha256 = changed.sha256;
  state.records.touch[1].evidence.screenshot.sha256 = changed.sha256;
  state.records.touch[1].events[0].sha256 = changed.sha256;
  state.freeze.qualification.repeats.touch[1] = state.json('captures/touch/2/qualification.json', state.records.touch[1]);
  state.commit();
  assert.match(verifyDynamicFreeze(state.item, state.base, '123.0')[0], /reference repeats 1 and 2 differ/);
}));

test('a timing claim without recording-linked event observations cannot freeze', () => withFixture(state => {
  state.records.desktop[0].events = state.records.desktop[0].events.filter(event => event.type !== 'observed-transition');
  state.freeze.qualification.repeats.desktop[0] = state.json('captures/desktop/1/qualification.json', state.records.desktop[0]);
  state.commit();
  assert.match(verifyDynamicFreeze(state.item, state.base, '123.0')[0], /timed events need/);
}));

test('timed event order and recording identity are checked', () => withFixture(state => {
  const marker = state.records.desktop[0].events[1];
  marker.recordingSha256 = sha('different recording');
  state.freeze.qualification.repeats.desktop[0] = state.json('captures/desktop/1/qualification.json', state.records.desktop[0]);
  state.commit();
  assert.match(verifyDynamicFreeze(state.item, state.base, '123.0')[0], /timed events need/);
  marker.recordingSha256 = state.records.desktop[0].evidence.recording.sha256;
  state.records.desktop[0].events[2].elapsedMs = 90;
  state.freeze.qualification.repeats.desktop[0] = state.json('captures/desktop/1/qualification.json', state.records.desktop[0]);
  state.commit();
  assert.match(verifyDynamicFreeze(state.item, state.base, '123.0')[0], /inconsistent clocks or event order/);
}));

test('reference phase timing must repeat within the locked tolerance', () => withFixture(state => {
  state.records.touch[1].events[2].elapsedMs = 1250;
  state.records.touch[1].events[2].videoTimeMs = 1150;
  state.freeze.qualification.repeats.touch[1] = state.json('captures/touch/2/qualification.json', state.records.touch[1]);
  state.commit();
  assert.match(verifyDynamicFreeze(state.item, state.base, '123.0')[0], /timed phase 1.*reference repeats 1 and 2/);
}));

test('timing checks all repeat pairs, not only each against the first', () => withFixture(state => {
  for (const [repeat, duration] of [[1, 910], [2, 1090]]) {
    state.records.touch[repeat].events[2].elapsedMs = duration + 100;
    state.records.touch[repeat].events[2].videoTimeMs = duration;
    state.freeze.qualification.repeats.touch[repeat] = state.json(`captures/touch/${repeat + 1}/qualification.json`, state.records.touch[repeat]);
  }
  state.commit();
  assert.match(verifyDynamicFreeze(state.item, state.base, '123.0')[0], /timed phase 1.*reference repeats 2 and 3/);
}));

test('failed fonts in browser observations prevent freezing', () => withFixture(state => {
  const entry = state.freeze.inputPackage.evidence.find(file => file.device === 'desktop' && file.repeat === 1 && file.role === 'observation');
  const changed = state.json(entry.path, {
    viewport: { width: 1440, height: 900, dpr: 1 }, layout: { heading: {} },
    fonts: [{ family: 'Test', status: 'error' }], computedStyles: { heading: {} }
  });
  entry.sha256 = changed.sha256;
  state.records.desktop[0].evidence.observation.sha256 = changed.sha256;
  state.freeze.qualification.repeats.desktop[0] = state.json('captures/desktop/1/qualification.json', state.records.desktop[0]);
  state.commit();
  assert.match(verifyDynamicFreeze(state.item, state.base, '123.0')[0], /fonts/);
}));

test('symlinked evidence is rejected even when its hash matches', () => withFixture(state => {
  const file = join(state.base, 'captures/desktop/1/end.png');
  const external = join(state.base, 'external.png');
  writeFileSync(external, readFileSync(file));
  rmSync(file);
  symlinkSync(external, file);
  assert.match(verifyDynamicFreeze(state.item, state.base, '123.0')[0], /symlink/);
}));

test('freeze record cannot point outside the repository', () => withFixture(state => {
  state.item.freezePath = '../freeze.json';
  assert.match(verifyDynamicFreeze(state.item, state.base)[0], /invalid relative path/);
}));

test('frozen manifest fields must match the locked configuration', () => {
  const config = { groups: [{ id: 'A' }], environment: { browserVersion: '123' }, acceptance: {},
    inputRules: {}, candidate: {}, baselineCommit: 'original' };
  assert.doesNotThrow(() => assertManifestConfiguration(structuredClone(config), config));
  for (const key of Object.keys(config)) {
    const manifest = structuredClone(config);
    manifest[key] = null;
    assert.throws(() => assertManifestConfiguration(manifest, config), new RegExp(key));
  }
});
