import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { compareQualificationRepeats } from './qualification-compare.mjs';

test('reference variation is reported without treating an unstable frame as a strict target', () => {
  const directory = mkdtempSync(join(tmpdir(), 'pixelclone-qualification-'));
  try {
    for (let repeat = 1; repeat <= 3; repeat++) {
      const parent = join(directory, `repeat-${repeat}`);
      mkdirSync(parent);
      const image = new PNG({ width: 10, height: 10 });
      image.data.fill(255);
      if (repeat === 3) image.data.set([0, 0, 0, 255], 0);
      writeFileSync(join(parent, 'frame.png'), PNG.sync.write(image));
      writeFileSync(join(parent, 'qualification.json'), JSON.stringify({
        status: 'captured-unreviewed', failure: null,
        events: [{ type: 'snapshot', label: 'frame', file: 'frame.png', atMs: repeat * 100,
          observation: { scroll: { y: repeat * 10 } } }]
      }));
    }
    const result = compareQualificationRepeats(directory);
    assert.equal(result.frames[0].maximumPairwiseDifferenceFraction, 0.01);
    assert.equal(result.frames[0].stableForStrictVisualComparison, true);
    assert.equal(result.frames[0].captureTimeSpreadMs, 200);
    assert.deepEqual(result.frames[0].scrollY, [10, 20, 30]);
    const parent = join(directory, 'repeat-3');
    const image = new PNG({ width: 10, height: 10 });
    image.data.fill(0);
    writeFileSync(join(parent, 'frame.png'), PNG.sync.write(image));
    assert.equal(compareQualificationRepeats(directory).frames[0].stableForStrictVisualComparison, false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('failed primary captures can be compared for diagnosis without becoming qualified', () => {
  const directory = mkdtempSync(join(tmpdir(), 'pixelclone-qualification-diagnostic-'));
  try {
    for (let repeat = 1; repeat <= 3; repeat++) {
      const parent = join(directory, `repeat-${repeat}`);
      mkdirSync(parent);
      const image = new PNG({ width: 10, height: 10 });
      image.data.fill(255);
      writeFileSync(join(parent, 'frame.png'), PNG.sync.write(image));
      writeFileSync(join(parent, 'qualification.json'), JSON.stringify({
        status: repeat === 2 ? 'qualification-failed' : 'captured-unreviewed',
        failure: repeat === 2 ? 'resource failure' : null,
        events: [{ type: 'snapshot', label: 'frame', file: 'frame.png', elapsedMs: repeat * 100,
          observed: { scroll: { y: repeat * 10 } } }]
      }));
    }
    assert.throws(() => compareQualificationRepeats(directory), /Repeat 2 did not complete/);
    const result = compareQualificationRepeats(directory, { diagnostic: true });
    assert.equal(result.eligibleForQualification, false);
    assert.deepEqual(result.failures, [{ repeat: 2, reason: 'resource failure' }]);
    assert.equal(result.frames[0].imageRepeatable, true);
    assert.equal(result.frames[0].stableForStrictVisualComparison, false);
    assert.deepEqual(result.frames[0].captureTimeMs, [100, 200, 300]);
    assert.equal(result.frames[0].captureTimeSpreadMs, 200);
    assert.deepEqual(result.frames[0].scrollY, [10, 20, 30]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('capture events cannot conceal an HTTP resource failure behind a successful status', () => {
  const directory = mkdtempSync(join(tmpdir(), 'pixelclone-qualification-http-'));
  try {
    for (let repeat = 1; repeat <= 3; repeat++) {
      const parent = join(directory, `repeat-${repeat}`);
      mkdirSync(parent);
      const image = new PNG({ width: 10, height: 10 });
      image.data.fill(255);
      writeFileSync(join(parent, 'frame.png'), PNG.sync.write(image));
      writeFileSync(join(parent, 'qualification.json'), JSON.stringify({
        status: 'captured-unreviewed', failure: null,
        events: [{ type: 'snapshot', label: 'frame', file: 'frame.png', atMs: 0 },
          ...(repeat === 2 ? [{ type: 'resource-http-error', status: 404 }] : [])]
      }));
    }
    assert.throws(() => compareQualificationRepeats(directory), /resource-http-error/);
    const result = compareQualificationRepeats(directory, { diagnostic: true });
    assert.equal(result.eligibleForQualification, false);
    assert.equal(result.frames[0].stableForStrictVisualComparison, false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
