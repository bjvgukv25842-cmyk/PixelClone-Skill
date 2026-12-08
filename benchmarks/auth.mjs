import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertFormalManifest, configPath, lockPath, readJson, root } from './experiment.mjs';
import { codexBinary, runIsolated } from './launch.mjs';

export function provisionRunAuth(capsule, credential, kind = 'api-key') {
  if (!['api-key', 'access-token'].includes(kind)) throw new Error('Unsupported credential kind');
  if (typeof credential !== 'string' || !credential.trim() || /[\r\n]/.test(credential)) {
    throw new Error('A single-line credential is required');
  }
  if (existsSync(resolve(capsule, 'home/.codex/auth.json'))) {
    throw new Error('Run already has credentials; do not replace its independent login');
  }
  const option = kind === 'api-key' ? '--with-api-key' : '--with-access-token';
  const login = runIsolated(capsule, codexBinary, ['login', option], {
    stdin: `${credential}\n`, redactOutput: true, networkPolicy: 'unrestricted'
  });
  if (login.status !== 0) throw new Error(`Run login failed (exit ${login.status ?? 'unknown'})`);
  const status = runIsolated(capsule, codexBinary, ['login', 'status'], {
    redactOutput: true, networkPolicy: 'unrestricted'
  });
  if (status.status !== 0) throw new Error(`Run login status failed (exit ${status.status ?? 'unknown'})`);
  return { runId: status.runId, credentialConfigured: true, logPath: status.logPath };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const runId = process.argv[2];
  if (!runId || process.argv.length !== 3) throw new Error('Usage: node benchmarks/auth.mjs RUN_ID');
  const config = readJson(configPath);
  const lock = readJson(lockPath);
  const manifest = readJson(resolve(root, 'benchmarks/experiment.manifest.json'));
  assertFormalManifest(manifest, lock, config);
  if (!manifest.runs.some(run => run.id === runId && manifest.frozenBatches.includes(run.batch))) {
    throw new Error('Run is not in a frozen batch');
  }
  const accessToken = process.env.CODEX_ACCESS_TOKEN;
  const apiKey = process.env.OPENAI_API_KEY;
  if (!accessToken && !apiKey) throw new Error('Set CODEX_ACCESS_TOKEN or OPENAI_API_KEY for this command');
  const capsule = resolve(root, 'benchmarks/runs/capsules', runId);
  const result = provisionRunAuth(capsule, accessToken || apiKey, accessToken ? 'access-token' : 'api-key');
  console.log(JSON.stringify(result));
}
