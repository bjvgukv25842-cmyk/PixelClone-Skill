import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyDynamicFreeze } from './dynamic-freeze.mjs';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const configPath = resolve(root, 'benchmarks/experiment.config.json');
export const lockPath = resolve(root, 'benchmarks/holdout.lock.json');

export function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

export function imageSize(path) {
  const header = readFileSync(path).subarray(0, 24);
  if (header.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || header.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error(`Not a PNG: ${path}`);
  }
  return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) };
}

export function verifyReferences(lock, base = root) {
  const failures = [];
  const results = [];
  for (const item of lock.cases) {
    if (!item.localReference) continue;
    const path = resolve(base, item.localReference);
    if (!existsSync(path)) {
      failures.push(`${item.id}: missing ${item.localReference}`);
      continue;
    }
    const actual = sha256(path);
    if (actual !== item.sha256) failures.push(`${item.id}: SHA-256 mismatch`);
    try {
      results.push({ id: item.id, sha256: actual, ...imageSize(path) });
    } catch (error) {
      failures.push(`${item.id}: ${error.message}`);
    }
  }
  return { results, failures };
}

export function verifySpecs(lock, base = root, maxBatch = 1) {
  const failures = [];
  for (const item of lock.cases.filter(candidate => candidate.batch <= maxBatch && candidate.inputTrack === 'screenshot-only')) {
    if (!item.specPath || !item.specSha256) {
      failures.push(`${item.id}: missing static specification`);
      continue;
    }
    const path = resolve(base, item.specPath);
    if (!existsSync(path) || sha256(path) !== item.specSha256) {
      failures.push(`${item.id}: static specification hash mismatch`);
      continue;
    }
    const spec = readJson(path);
    const { width, height } = imageSize(resolve(base, item.localReference));
    const validPoint = point => typeof point?.name === 'string' && point.name.trim() &&
      Number.isInteger(point.x) && Number.isInteger(point.y) &&
      point.x >= 0 && point.y >= 0 && point.x < width && point.y < height;
    const validRegion = region => validPoint(region) &&
      Number.isInteger(region.width) && Number.isInteger(region.height) &&
      region.width > 0 && region.height > 0 &&
      region.x + region.width <= width && region.y + region.height <= height;
    const uniqueNames = items => new Set(items.map(item => item.name)).size === items.length;
    const requirements = spec.requirements;
    if (spec.caseId !== item.id || spec.referenceSha256 !== item.sha256 ||
        spec.viewport?.width !== width || spec.viewport?.height !== height ||
        spec.viewport?.deviceScaleFactor !== 1 ||
        !Array.isArray(requirements) || !requirements.length ||
        requirements.some(requirement => typeof requirement.id !== 'string' || !requirement.id.trim() ||
          typeof requirement.description !== 'string' || !requirement.description.trim()) ||
        new Set(requirements.map(requirement => requirement.id)).size !== requirements.length ||
        !Array.isArray(spec.regions) || !spec.regions.length || !spec.regions.every(validRegion) || !uniqueNames(spec.regions) ||
        !Array.isArray(spec.anchors) || !spec.anchors.length || !spec.anchors.every(validPoint) || !uniqueNames(spec.anchors) ||
        !Array.isArray(spec.keyLineBreaks) || !spec.keyLineBreaks.length ||
        spec.keyLineBreaks.some(line => typeof line !== 'string' || !line.trim()) ||
        new Set(spec.keyLineBreaks).size !== spec.keyLineBreaks.length) {
      failures.push(`${item.id}: invalid static specification`);
    }
  }
  return failures;
}

export function buildRuns(lock, config) {
  const first = new Set(config.batchOneCaseIds);
  if (first.size !== 4 || ![...first].every(id => lock.cases.some(c => c.id === id))) {
    throw new Error('Batch one must name four distinct locked cases');
  }
  const runs = [];
  for (const item of lock.cases) {
    const batch = first.has(item.id) ? 1 : 2;
    if (item.batch !== batch) throw new Error(`${item.id}: batch differs from lock`);
    for (const group of config.groups) {
      const repeats = batch === 1 && group.id === 'C' ? 2 : 1;
      for (let repeat = 1; repeat <= repeats; repeat++) {
        runs.push({
          id: `${String(lock.cases.indexOf(item) + 1).padStart(2, '0')}-${group.id}-${repeat}`,
          caseId: item.id,
          batch,
          groupId: group.id,
          repeat,
          inputTrack: item.inputTrack,
          budgetMinutes: item.inputTrack === 'screenshot-only' ? config.budgets.staticMinutes : config.budgets.dynamicMinutes,
          maxCorrections: config.budgets.maxCorrections,
          maxInfrastructureRetries: config.budgets.maxInfrastructureRetries
        });
      }
    }
  }
  if (runs.length !== 40 || runs.filter(r => r.batch === 1).length !== 16 || new Set(runs.map(r => r.id)).size !== 40) {
    throw new Error('Expected 40 unique runs, with 16 in batch one');
  }
  return runs;
}

export function readiness(lock, config, base = root, maxBatch = 1) {
  const reasons = [];
  const refs = verifyReferences(lock, base);
  reasons.push(...refs.failures);
  if (!refs.failures.length) reasons.push(...verifySpecs(lock, base, maxBatch));
  const candidate = config.candidate;
  if (candidate.status !== 'frozen' || !candidate.commit || !candidate.skillPath || !candidate.toolkitPath ||
      !candidate.skillSha256 || !candidate.packagePath || !candidate.packageSha256) {
    reasons.push('v0.3 candidate and toolkit have not been migrated and frozen');
  } else {
    for (const [path, expected] of [[candidate.skillPath, candidate.skillSha256], [candidate.packagePath, candidate.packageSha256]]) {
      const absolute = resolve(base, path);
      if (!existsSync(absolute) || sha256(absolute) !== expected) reasons.push(`v0.3 candidate hash mismatch: ${path}`);
    }
    if (!existsSync(resolve(base, candidate.toolkitPath))) reasons.push('v0.3 toolkit is missing');
  }
  for (const item of lock.cases.filter(c => c.batch <= maxBatch && c.inputTrack !== 'screenshot-only')) {
    reasons.push(...verifyDynamicFreeze(item, base, config.environment.browserVersion));
  }
  if (!config.environment.model || !config.environment.browserVersion) reasons.push('execution model or browser version is not locked');
  return { ready: reasons.length === 0, reasons, staticReferences: refs.results };
}

export function assertFormalManifest(manifest, lock, config, base = root, caseLockPath = 'benchmarks/holdout.lock.json') {
  if (manifest.status !== 'frozen') throw new Error('Experiment manifest is not frozen');
  const firstBatch = JSON.stringify(manifest.frozenBatches) === JSON.stringify([1]);
  const bothBatches = JSON.stringify(manifest.frozenBatches) === JSON.stringify([1, 2]);
  if (!firstBatch && !bothBatches) {
    throw new Error('Manifest must freeze batch one or both batches');
  }
  if (manifest.lockHashes?.config !== sha256(resolve(base, 'benchmarks/experiment.config.json')) ||
      manifest.lockHashes?.cases !== sha256(resolve(base, caseLockPath))) {
    throw new Error('Experiment configuration or case lock changed after freeze');
  }
  const state = readiness(lock, config, base, bothBatches ? 2 : 1);
  if (!state.ready) throw new Error(`Frozen inputs failed verification: ${state.reasons.join('; ')}`);
  if (JSON.stringify(manifest.runs) !== JSON.stringify(buildRuns(lock, config)) ||
      JSON.stringify(manifest.cases) !== JSON.stringify(lock.cases)) {
    throw new Error('Frozen manifest differs from the locked cases or runs');
  }
  assertManifestConfiguration(manifest, config);
}

export function assertBatchTwoLock(firstLock, secondLock) {
  if (secondLock.cases?.length !== firstLock.cases?.length) throw new Error('Batch-two lock must preserve all 12 cases');
  for (const [index, original] of firstLock.cases.entries()) {
    const next = secondLock.cases[index];
    if (next?.id !== original.id || (original.batch === 1 && JSON.stringify(next) !== JSON.stringify(original))) {
      throw new Error(`Batch-two lock changed a first-batch case or case order: ${original.id}`);
    }
    if (original.batch === 2) {
      const unchanged = ['id', 'dataset', 'revision', 'file', 'url', 'trigger', 'role', 'inputTrack', 'referenceCodeAllowed', 'sha256', 'localReference', 'source', 'batch'];
      if (unchanged.some(key => next[key] !== original[key])) {
        throw new Error(`Batch-two lock changed a case identity or reference: ${original.id}`);
      }
    }
  }
}

export function assertManifestConfiguration(manifest, config) {
  for (const key of ['groups', 'environment', 'acceptance', 'inputRules', 'candidate', 'baselineCommit']) {
    if (JSON.stringify(manifest[key]) !== JSON.stringify(config[key])) {
      throw new Error(`Frozen manifest ${key} differs from the locked configuration`);
    }
  }
}
