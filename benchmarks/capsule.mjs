import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { root, sha256 } from './experiment.mjs';
import { verifyDynamicFreeze } from './dynamic-freeze.mjs';

const capsulesRoot = resolve(root, 'benchmarks/runs/capsules');
const sourceSkill = 'skills/pixel-perfect-reference-ui';

function copyPlainFile(source, target) {
  if (!lstatSync(source).isFile()) throw new Error(`Non-regular input: ${source}`);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(source, target);
}

function copyCommittedTree(commit, source, destination, base, requiredFile = null) {
  const files = execFileSync('git', ['ls-tree', '-r', '--name-only', commit, source], {
    cwd: base, encoding: 'utf8'
  }).trim().split('\n').filter(Boolean);
  if (requiredFile && !files.includes(`${source}/${requiredFile}`)) {
    throw new Error(`${requiredFile} is absent from locked commit`);
  }
  for (const path of files) {
    const mode = execFileSync('git', ['ls-tree', commit, path], { cwd: base, encoding: 'utf8' }).split(' ')[0];
    if (mode !== '100644' && mode !== '100755') throw new Error(`Non-regular committed skill file: ${path}`);
    const content = execFileSync('git', ['show', `${commit}:${path}`], { cwd: base, maxBuffer: 20 * 1024 * 1024 });
    const target = join(destination, path.slice(source.length + 1));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}

function taskText(item, spec) {
  if (typeof spec.task !== 'string' || !spec.task.trim()) throw new Error(`${item.id}: task text is missing`);
  const viewport = spec.viewport ? `\nViewport: ${spec.viewport.width} x ${spec.viewport.height} CSS pixels, DPR ${spec.viewport.deviceScaleFactor ?? 1}.` : '';
  return `${spec.task.trim()}${viewport}\n\nImplement functional text and controls as page elements. Use only files in this capsule as reference evidence. Do not retrieve the reference site's source code or other runs.\n`;
}

function copyDynamicInput(item, base, input, browserVersion) {
  const failures = verifyDynamicFreeze(item, base, browserVersion);
  if (failures.length) throw new Error(failures.join('; '));
  const freeze = JSON.parse(readFileSync(resolve(base, item.freezePath), 'utf8'));
  const spec = JSON.parse(readFileSync(resolve(base, freeze.spec.path), 'utf8'));
  copyPlainFile(resolve(base, freeze.spec.path), join(input, 'spec.json'));
  const assets = JSON.parse(readFileSync(resolve(base, freeze.inputPackage.assetManifest.path), 'utf8'));
  const assetRoot = resolve(base, freeze.inputPackage.assetDirectory);
  for (const asset of assets.files) {
    const source = resolve(assetRoot, asset.path);
    if (sha256(source) !== asset.sha256) throw new Error(`${item.id}: asset changed: ${asset.path}`);
    copyPlainFile(source, join(input, 'assets', asset.path));
  }
  for (const entry of freeze.inputPackage.evidence) {
    const source = resolve(base, entry.path);
    if (sha256(source) !== entry.sha256) throw new Error(`${item.id}: evidence changed: ${entry.path}`);
    const name = `${entry.device}-${entry.repeat}-${entry.role}${extname(entry.path)}`;
    copyPlainFile(source, join(input, 'evidence', name));
  }
  return spec;
}

export function prepareCapsule(manifest, runId, options = {}) {
  if (manifest.status !== 'frozen') throw new Error('Formal manifest must be frozen before preparing a run');
  const base = options.base ?? root;
  const destinationRoot = options.destinationRoot ?? capsulesRoot;
  const run = manifest.runs.find(candidate => candidate.id === runId);
  if (!run || !manifest.frozenBatches?.includes(run.batch)) throw new Error('Run is absent or its batch is not frozen');
  const item = manifest.cases.find(candidate => candidate.id === run.caseId);
  if (!item) throw new Error('Run case is absent from manifest');
  const destination = join(destinationRoot, runId);
  if (existsSync(destination)) throw new Error(`Run capsule already exists: ${destination}`);
  mkdirSync(destinationRoot, { recursive: true });
  mkdirSync(destination);
  for (const name of ['input', 'work', 'home', 'browser', 'tmp', 'logs']) mkdirSync(join(destination, name));
  const input = join(destination, 'input');
  let spec;
  if (item.inputTrack === 'screenshot-only') {
    spec = JSON.parse(readFileSync(resolve(base, item.specPath), 'utf8'));
    const reference = resolve(base, item.localReference);
    if (sha256(reference) !== item.sha256 || sha256(resolve(base, item.specPath)) !== item.specSha256) {
      throw new Error(`${item.id}: static input changed`);
    }
    copyPlainFile(reference, join(input, 'reference.png'));
  } else {
    spec = copyDynamicInput(item, base, input, manifest.environment?.browserVersion);
  }
  writeFileSync(join(input, 'task.txt'), taskText(item, spec));
  const group = manifest.groups.find(candidate => candidate.id === run.groupId);
  if (!group) throw new Error('Run group is absent from manifest');
  if (group.skill === 'baseline') {
    copyCommittedTree(manifest.baselineCommit, sourceSkill, join(destination, 'skill'), base, 'SKILL.md');
  } else if (group.skill === 'candidate') {
    const source = dirname(manifest.candidate.skillPath);
    copyCommittedTree(manifest.candidate.commit, source, join(destination, 'skill'), base, 'SKILL.md');
    if (sha256(join(destination, 'skill/SKILL.md')) !== manifest.candidate.skillSha256) {
      throw new Error('Frozen candidate skill changed');
    }
    copyCommittedTree(manifest.candidate.commit, manifest.candidate.toolkitPath,
      join(destination, 'skill/scripts/toolkit'), base, 'pixelclone.mjs');
    for (const name of ['prepare_reference_asset.py', 'extract_layout_blueprint.py']) {
      copyPlainFile(join(destination, 'skill/scripts/toolkit/python', name),
        join(destination, 'skill/scripts', name));
    }
  } else if (group.skill !== 'none') {
    throw new Error(`Unknown skill group: ${group.skill}`);
  }
  const files = [];
  function index(dir, prefix = '') {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const relative = join(prefix, entry.name);
      if (entry.isDirectory()) index(join(dir, entry.name), relative);
      else files.push({ path: relative, sha256: sha256(join(dir, entry.name)) });
    }
  }
  index(input);
  if (existsSync(join(destination, 'skill'))) index(join(destination, 'skill'), 'skill');
  const seal = { schemaVersion: 1, runId, caseId: item.id, groupId: group.id, files,
    preparedAt: new Date().toISOString(), inputSha256: createHash('sha256').update(JSON.stringify(files)).digest('hex') };
  writeFileSync(join(destination, 'seal.json'), `${JSON.stringify(seal, null, 2)}\n`);
  return { destination, seal };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const runId = process.argv[2];
  if (!runId) throw new Error('Usage: node benchmarks/capsule.mjs RUN_ID');
  const { readJson, configPath, lockPath, assertFormalManifest } = await import('./experiment.mjs');
  const config = readJson(configPath);
  const lock = readJson(lockPath);
  const manifest = readJson(resolve(root, 'benchmarks/experiment.manifest.json'));
  assertFormalManifest(manifest, lock, config);
  const result = prepareCapsule(manifest, runId);
  console.log(JSON.stringify(result, null, 2));
}
