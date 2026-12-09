import { readJson, configPath, lockPath, buildRuns, readiness } from './experiment.mjs';
import { formalExecutionReadiness } from './execution-readiness.mjs';

const config = readJson(configPath);
const lock = readJson(lockPath);
const runs = buildRuns(lock, config);
const state = readiness(lock, config);
const execution = formalExecutionReadiness();
const manifest = readJson(new URL('./experiment.manifest.json', import.meta.url));
const manifestFrozen = manifest.status === 'frozen';
console.log(JSON.stringify({
  status: config.status,
  cases: lock.cases.length,
  staticReferences: state.staticReferences,
  plannedRuns: runs.length,
  batchOneRuns: runs.filter(run => run.batch === 1).length,
  readyToFreezeInputs: state.ready,
  readyForFormalRuns: state.ready && manifestFrozen && execution.ready,
  inputBlockers: state.reasons,
  executionBlockers: [...(manifestFrozen ? [] : ['experiment manifest is not frozen']), ...execution.reasons],
  blockers: [...state.reasons, ...(manifestFrozen ? [] : ['experiment manifest is not frozen']), ...execution.reasons]
}, null, 2));
if (state.staticReferences.length !== 8 || state.reasons.some(reason => reason.includes('SHA-256') || reason.includes('missing ') || reason.includes('Not a PNG'))) {
  process.exitCode = 1;
}
