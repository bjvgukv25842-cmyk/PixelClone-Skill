import { constants, copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { readJson, sha256, configPath, lockPath, buildRuns, readiness, assertFormalManifest, assertManifestConfiguration, assertBatchTwoLock, root } from './experiment.mjs';
import { loadRecords, recordEvent, summarize } from './records.mjs';
import { publicFeedback } from './review-public.mjs';
import { resolve } from 'node:path';

const [command, ...args] = process.argv.slice(2);
const config = readJson(configPath);
const lock = readJson(lockPath);
const manifestPath = resolve(root, 'benchmarks/experiment.manifest.json');
const secondLockPath = resolve(root, 'benchmarks/holdout.batch2.lock.json');
const secondManifestPath = resolve(root, 'benchmarks/experiment.batch2.manifest.json');

function loadManifest() {
  if (!existsSync(manifestPath)) throw new Error('Run bench:prepare first');
  return readJson(manifestPath);
}

function draftManifest(caseLock = lock, maxBatch = 1) {
  const state = readiness(caseLock, config, root, maxBatch);
  return {
    schemaVersion: 1,
    status: state.ready ? 'ready-to-freeze' : 'draft',
    createdAt: new Date().toISOString(),
    blockers: state.reasons,
    groups: config.groups,
    cases: caseLock.cases,
    runs: buildRuns(caseLock, config),
    environment: config.environment,
    acceptance: config.acceptance,
    inputRules: config.inputRules,
    candidate: config.candidate,
    baselineCommit: config.baselineCommit
  };
}

function loadSecondManifest() {
  if (!existsSync(secondManifestPath) || !existsSync(secondLockPath)) throw new Error('Batch-two inputs have not been frozen');
  const secondLock = readJson(secondLockPath);
  assertBatchTwoLock(lock, secondLock);
  const second = readJson(secondManifestPath);
  assertFormalManifest(second, secondLock, config, root, 'benchmarks/holdout.batch2.lock.json');
  if (!second.firstBatchArchive?.path || sha256(resolve(root, second.firstBatchArchive.path)) !== second.firstBatchArchive.sha256) {
    throw new Error('First-batch review archive is missing or changed');
  }
  return second;
}

if (command === 'prepare' || command === 'refresh') {
  if (command === 'prepare' && existsSync(manifestPath)) throw new Error('Manifest already exists; use refresh before formal freeze');
  if (command === 'refresh') {
    const current = loadManifest();
    if (!['draft', 'ready-to-freeze'].includes(current.status)) throw new Error('Frozen manifest cannot be refreshed');
    if (Object.keys(loadRecords().runs).length) throw new Error('Run records already exist');
    copyFileSync(manifestPath, `${manifestPath}.pre-refresh-${Date.now()}`, constants.COPYFILE_EXCL);
  }
  const manifest = draftManifest();
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`${manifest.runs.length} planned runs; status: ${manifest.status}${command === 'refresh' ? '; old draft backed up' : ''}`);
} else if (command === 'record') {
  const [runId, type, jsonPath] = args;
  if (!runId || !type || !jsonPath) throw new Error('Usage: node benchmarks/cli.mjs record RUN_ID TYPE EVENT_JSON');
  const manifest = loadManifest();
  assertFormalManifest(manifest, lock, config);
  const run = manifest.runs.find(item => item.id === runId);
  if (!run) throw new Error(`Unknown run ID: ${runId}`);
  const activeManifest = run.batch === 2 ? loadSecondManifest() : manifest;
  const data = readJson(resolve(jsonPath));
  if (!data || typeof data !== 'object' || Array.isArray(data) || 'runId' in data || 'type' in data) {
    throw new Error('Event JSON must not override the run ID or event type');
  }
  console.log(JSON.stringify(recordEvent(activeManifest, { ...data, runId, type }), null, 2));
} else if (command === 'freeze') {
  const manifest = loadManifest();
  if (!['draft', 'ready-to-freeze'].includes(manifest.status)) throw new Error('Only a draft manifest can be frozen');
  if (Object.keys(loadRecords().runs).length) throw new Error('Run records already exist');
  const state = readiness(lock, config);
  if (!state.ready) throw new Error(`Cannot freeze: ${state.reasons.join('; ')}`);
  if (JSON.stringify(manifest.runs) !== JSON.stringify(buildRuns(lock, config)) ||
      JSON.stringify(manifest.cases) !== JSON.stringify(lock.cases)) throw new Error('Draft manifest is stale; regenerate it before freezing');
  assertManifestConfiguration(manifest, config);
  const frozen = { ...manifest, status: 'frozen', frozenBatches: [1], frozenAt: new Date().toISOString(), blockers: [],
    lockHashes: { config: sha256(configPath), cases: sha256(lockPath) } };
  assertFormalManifest(frozen, lock, config);
  writeFileSync(manifestPath, `${JSON.stringify(frozen, null, 2)}\n`);
  console.log('Experiment inputs frozen; check the separate execution gate before formal runs');
} else if (command === 'freeze-batch2') {
  const first = loadManifest();
  assertFormalManifest(first, lock, config);
  if (existsSync(secondManifestPath)) throw new Error('Batch-two manifest is already frozen');
  if (!existsSync(secondLockPath)) throw new Error('Prepare benchmarks/holdout.batch2.lock.json first');
  const secondLock = readJson(secondLockPath);
  assertBatchTwoLock(lock, secondLock);
  const records = loadRecords();
  if (!first.runs.filter(run => run.batch === 1).every(run =>
    records.runs[run.id]?.submissions?.length && records.runs[run.id]?.review?.accept != null)) {
    throw new Error('Complete and review all 16 first-batch runs before freezing batch two');
  }
  const state = readiness(secondLock, config, root, 2);
  if (!state.ready) throw new Error(`Cannot freeze batch two: ${state.reasons.join('; ')}`);
  const archivePath = 'benchmarks/reports/batch-one-review.json';
  const absoluteArchive = resolve(root, archivePath);
  mkdirSync(resolve(root, 'benchmarks/reports'), { recursive: true });
  writeFileSync(absoluteArchive, `${JSON.stringify({ feedback: publicFeedback(first, records), report: summarize(first, records) }, null, 2)}\n`, { flag: 'wx' });
  const second = { ...draftManifest(secondLock, 2), status: 'frozen', frozenBatches: [1, 2],
    frozenAt: new Date().toISOString(), blockers: [], firstBatchArchive: { path: archivePath, sha256: sha256(absoluteArchive) },
    lockHashes: { config: sha256(configPath), cases: sha256(secondLockPath) } };
  assertFormalManifest(second, secondLock, config, root, 'benchmarks/holdout.batch2.lock.json');
  writeFileSync(secondManifestPath, `${JSON.stringify(second, null, 2)}\n`, { flag: 'wx' });
  console.log('Batch-two inputs frozen; 24 additional run records are now enabled');
} else if (command === 'summary') {
  const current = existsSync(secondManifestPath) ? loadSecondManifest() : loadManifest();
  console.log(JSON.stringify(summarize(current, loadRecords()), null, 2));
} else {
  throw new Error('Usage: node benchmarks/cli.mjs prepare | refresh | freeze | freeze-batch2 | record RUN_ID TYPE EVENT_JSON | summary');
}
