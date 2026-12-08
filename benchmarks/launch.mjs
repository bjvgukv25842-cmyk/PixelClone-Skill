import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertFormalManifest, configPath, lockPath, readJson, root, sha256 } from './experiment.mjs';

const browserPath = '/root/.cache/ms-playwright';
const dependencies = resolve(root, 'node_modules');
const helperSource = resolve(root, 'benchmarks/landlock-run.c');
const codexShim = '/root/.local/bin/codex';
const codexShimSource = readFileSync(codexShim, 'utf8');
const codexExecMatch = codexShimSource.match(/^exec '([^'\n]+)' "\$@"$/m);
export const codexBinary = realpathSync(codexExecMatch?.[1] ?? codexShim);

export function formalExecutionReadiness() {
  return {
    ready: false,
    reasons: [
      'formal model traffic has no verified network allowlist',
      'independent model credentials and a real request have not been verified',
      'the current host does not isolate the process view exposed through /proc'
    ]
  };
}

function filesUnder(base, prefix = '') {
  const files = [];
  for (const entry of readdirSync(join(base, prefix), { withFileTypes: true })) {
    const path = join(prefix, entry.name);
    if (entry.isDirectory()) files.push(...filesUnder(base, path));
    else files.push(path);
  }
  return files;
}

function verifySeal(capsule) {
  const seal = readJson(join(capsule, 'seal.json'));
  if (!Array.isArray(seal.files) || !seal.files.length) throw new Error('Capsule has no sealed input');
  const listed = new Set();
  for (const file of seal.files) {
    if (typeof file.path !== 'string' || !file.path || isAbsolute(file.path) || file.path.includes('\\') ||
        file.path.split('/').some(part => !part || part === '.' || part === '..') || listed.has(file.path)) {
      throw new Error('Invalid capsule seal path');
    }
    listed.add(file.path);
    const base = file.path.startsWith('skill/') ? capsule : join(capsule, 'input');
    const path = join(base, file.path);
    if (!lstatSync(path).isFile() || sha256(path) !== file.sha256) throw new Error(`Capsule input changed: ${file.path}`);
  }
  const digest = createHash('sha256').update(JSON.stringify(seal.files)).digest('hex');
  if (digest !== seal.inputSha256) throw new Error('Capsule seal digest changed');
  for (const path of filesUnder(join(capsule, 'input'))) {
    if (!listed.has(path)) throw new Error(`Unlisted capsule input: ${path}`);
  }
  if (existsSync(join(capsule, 'skill'))) {
    for (const path of filesUnder(join(capsule, 'skill'))) {
      if (path === 'node_modules' && lstatSync(join(capsule, 'skill', path)).isSymbolicLink() &&
          resolve(join(capsule, 'skill'), readlinkSync(join(capsule, 'skill', path))) === dependencies) continue;
      if (!listed.has(join('skill', path))) throw new Error(`Unlisted capsule skill file: ${path}`);
    }
  }
  return seal;
}

function linkDependencies(path) {
  if (!existsSync(path)) symlinkSync(dependencies, path, 'dir');
  if (!lstatSync(path).isSymbolicLink() || resolve(join(path, '..'), readlinkSync(path)) !== dependencies) {
    throw new Error(`Unexpected dependency link: ${path}`);
  }
}

export function runIsolated(capsulePath, command, args = [], options = {}) {
  const capsule = resolve(capsulePath);
  const seal = verifySeal(capsule);
  if (!Array.isArray(args) || !command || typeof command !== 'string') throw new Error('A command is required');
  const networkPolicy = options.networkPolicy ?? 'offline';
  if (!['offline', 'unrestricted'].includes(networkPolicy)) throw new Error('Invalid network policy');
  if (networkPolicy === 'unrestricted') {
    const loginArgs = ['login --with-api-key', 'login --with-access-token', 'login status'];
    const isCodex = existsSync(command) && realpathSync(command) === codexBinary;
    if (!isCodex || !loginArgs.includes(args.join(' ')) || !options.redactOutput) {
      throw new Error('Unrestricted network is reserved for redacted Codex authentication');
    }
  }
  linkDependencies(join(capsule, 'work/node_modules'));
  if (existsSync(join(capsule, 'skill'))) linkDependencies(join(capsule, 'skill/node_modules'));
  const helper = join(capsule, 'tmp/landlock-run');
  const build = spawnSync('cc', ['-O2', '-Wall', '-Wextra', '-o', helper, helperSource], { encoding: 'utf8' });
  if (build.status !== 0) throw new Error(`Cannot build isolation helper: ${build.stderr || build.error?.message}`);
  mkdirSync(join(capsule, 'home/.codex'), { recursive: true });
  mkdirSync(join(capsule, 'browser/cache'), { recursive: true });
  mkdirSync(join(capsule, 'home/.config'), { recursive: true });
  const env = {
    PATH: '/usr/local/bin:/usr/bin:/bin',
    HOME: join(capsule, 'home'),
    CODEX_HOME: join(capsule, 'home/.codex'),
    XDG_CONFIG_HOME: join(capsule, 'home/.config'),
    XDG_CACHE_HOME: join(capsule, 'browser/cache'),
    TMPDIR: join(capsule, 'tmp'),
    PLAYWRIGHT_BROWSERS_PATH: browserPath,
    PYTHONNOUSERSITE: '1',
    LANG: 'C.UTF-8',
    NO_COLOR: '1'
  };
  const ro = ['/usr', '/bin', '/lib', '/lib64', '/etc', '/dev',
    '/proc', browserPath, dependencies, join(capsule, 'input')];
  ro.push(codexBinary);
  if (existsSync(join(capsule, 'skill'))) ro.push(join(capsule, 'skill'));
  const rw = ['work', 'home', 'browser', 'tmp', 'logs'].map(name => join(capsule, name));
  const rules = [...ro.filter(existsSync).flatMap(path => ['--ro', path]),
    ...rw.flatMap(path => ['--rw', path])];
  if (networkPolicy === 'offline') rules.push('--offline');
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const result = spawnSync(helper, [...rules, '--', command, ...args], {
    cwd: join(capsule, 'work'), env, encoding: 'utf8', input: options.stdin,
    timeout: options.timeoutMs ?? 30000,
    maxBuffer: options.maxBuffer ?? 10 * 1024 * 1024
  });
  const logId = randomUUID();
  const logPath = join(capsule, 'logs', logId);
  writeFileSync(`${logPath}.stdout`, options.redactOutput ? '[redacted]\n' : result.stdout ?? '', { flag: 'wx' });
  writeFileSync(`${logPath}.stderr`, options.redactOutput ? '[redacted]\n' : result.stderr ?? '', { flag: 'wx' });
  writeFileSync(`${logPath}.json`, `${JSON.stringify({ runId: seal.runId, startedAt,
    durationMs: Math.round(performance.now() - started), command, args, networkPolicy, status: result.status,
    signal: result.signal, error: result.error?.message ?? null }, null, 2)}\n`, { flag: 'wx' });
  return { runId: seal.runId, status: result.status, signal: result.signal, logPath,
    stdout: result.stdout, stderr: result.stderr, error: result.error?.message ?? null };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [runId, marker, ...command] = process.argv.slice(2);
  if (!runId || marker !== '--' || !command.length) {
    throw new Error('Usage: node benchmarks/launch.mjs RUN_ID -- COMMAND [ARG...]');
  }
  const config = readJson(configPath);
  const lock = readJson(lockPath);
  const manifest = readJson(resolve(root, 'benchmarks/experiment.manifest.json'));
  assertFormalManifest(manifest, lock, config);
  const run = manifest.runs.find(entry => entry.id === runId && manifest.frozenBatches.includes(entry.batch));
  if (!run) throw new Error('Run is not in a frozen batch');
  const execution = formalExecutionReadiness();
  if (!execution.ready) throw new Error(`Formal execution is unavailable: ${execution.reasons.join('; ')}`);
  const capsule = resolve(root, 'benchmarks/runs/capsules', runId);
  const result = runIsolated(capsule, command[0], command.slice(1), { timeoutMs: run.budgetMinutes * 60000 });
  process.stdout.write(result.stdout ?? '');
  process.stderr.write(result.stderr ?? '');
  if (result.error) process.stderr.write(`${result.error}\n`);
  process.exitCode = result.status ?? 1;
}
