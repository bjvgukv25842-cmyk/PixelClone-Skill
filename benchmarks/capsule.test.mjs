import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareCapsule } from './capsule.mjs';
import { buildRuns, configPath, lockPath, readJson, root, sha256 } from './experiment.mjs';

const config = readJson(configPath);
const lock = readJson(lockPath);
const manifest = { status: 'frozen', frozenBatches: [1], groups: config.groups,
  cases: lock.cases, runs: buildRuns(lock, config), baselineCommit: config.baselineCommit, candidate: config.candidate };

test('static run capsules contain only their own reference and task, with separate private state', () => {
  const temp = mkdtempSync(join(tmpdir(), 'pixelclone-capsules-'));
  try {
    const runs = manifest.runs.filter(run => run.batch === 1 && run.inputTrack === 'screenshot-only' && run.groupId === 'A');
    const first = prepareCapsule(manifest, runs[0].id, { destinationRoot: temp });
    const second = prepareCapsule(manifest, runs[1].id, { destinationRoot: temp });
    assert.notEqual(first.destination, second.destination);
    assert.deepEqual(readdirSync(join(first.destination, 'input')).sort(), ['reference.png', 'task.txt']);
    assert.equal(sha256(join(first.destination, 'input/reference.png')),
      lock.cases.find(item => item.id === runs[0].caseId).sha256);
    assert.notEqual(sha256(join(first.destination, 'input/reference.png')),
      sha256(join(second.destination, 'input/reference.png')));
    assert.equal(existsSync(join(first.destination, 'skill')), false);
    for (const name of ['work', 'home', 'browser', 'tmp', 'logs']) {
      assert.deepEqual(readdirSync(join(first.destination, name)), []);
    }
    assert.throws(() => prepareCapsule(manifest, runs[0].id, { destinationRoot: temp }), /already exists/);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test('baseline and candidate skills come from their locked versions', () => {
  const temp = mkdtempSync(join(tmpdir(), 'pixelclone-skills-'));
  try {
    const runs = manifest.runs.filter(run => run.caseId === 'Design2Code-HARD:g0.png');
    const baseline = prepareCapsule(manifest, runs.find(run => run.groupId === 'B').id, { destinationRoot: temp });
    const candidate = prepareCapsule(manifest, runs.find(run => run.groupId === 'C').id, { destinationRoot: temp });
    const oldSkill = execFileSync('git', ['show', `${config.baselineCommit}:skills/pixel-perfect-reference-ui/SKILL.md`], { cwd: root });
    assert.deepEqual(readFileSync(join(baseline.destination, 'skill/SKILL.md')), oldSkill);
    assert.equal(sha256(join(candidate.destination, 'skill/SKILL.md')), config.candidate.skillSha256);
    const committedReference = execFileSync('git', ['show', `${config.candidate.commit}:skills/pixel-perfect-reference-ui-zh/references/commands.md`], { cwd: root });
    assert.deepEqual(readFileSync(join(candidate.destination, 'skill/references/commands.md')), committedReference);
    const committedToolkit = execFileSync('git', ['show', `${config.candidate.commit}:toolkit/pixelclone.mjs`], { cwd: root });
    assert.deepEqual(readFileSync(join(candidate.destination, 'skill/scripts/toolkit/pixelclone.mjs')), committedToolkit);
    assert.equal(existsSync(join(baseline.destination, 'skill/scripts/toolkit/pixelclone.mjs')), false);
    assert.notEqual(sha256(join(baseline.destination, 'skill/SKILL.md')),
      sha256(join(candidate.destination, 'skill/SKILL.md')));
    assert.equal(existsSync(join(candidate.destination, 'input/SKILL.md')), false);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test('unqualified dynamic inputs cannot enter a capsule', () => {
  const temp = mkdtempSync(join(tmpdir(), 'pixelclone-dynamic-'));
  try {
    const run = manifest.runs.find(candidate => candidate.caseId === 'neutomni-preloader');
    assert.throws(() => prepareCapsule(manifest, run.id, { destinationRoot: temp }), /dynamic reference is not frozen/);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test('draft manifest and unfrozen batch cannot create formal capsules', () => {
  const temp = mkdtempSync(join(tmpdir(), 'pixelclone-unfrozen-'));
  try {
    const first = manifest.runs.find(run => run.batch === 1);
    const later = manifest.runs.find(run => run.batch === 2);
    assert.throws(() => prepareCapsule({ ...manifest, status: 'draft' }, first.id, { destinationRoot: temp }), /must be frozen/);
    assert.throws(() => prepareCapsule(manifest, later.id, { destinationRoot: temp }), /batch is not frozen/);
    assert.deepEqual(readdirSync(temp), []);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});
