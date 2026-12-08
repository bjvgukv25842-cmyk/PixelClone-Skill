import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareCapsule } from './capsule.mjs';
import { formalExecutionReadiness, runIsolated } from './launch.mjs';
import { provisionRunAuth } from './auth.mjs';
import { buildRuns, configPath, lockPath, readJson, root } from './experiment.mjs';

const config = readJson(configPath);
const lock = readJson(lockPath);
const manifest = { status: 'frozen', frozenBatches: [1], groups: config.groups,
  cases: lock.cases, runs: buildRuns(lock, config), baselineCommit: config.baselineCommit,
  candidate: config.candidate, environment: config.environment };

test('formal execution remains blocked independently of input readiness', () => {
  const gate = formalExecutionReadiness();
  assert.equal(gate.ready, false);
  assert.ok(gate.reasons.some(reason => reason.includes('network allowlist')));
  assert.ok(gate.reasons.some(reason => reason.includes('/proc')));
});

test('run launcher seals inputs and isolates home, browser state and sibling cases', () => {
  const temp = mkdtempSync(join(tmpdir(), 'pixelclone-launch-'));
  try {
    const runs = manifest.runs.filter(run => run.batch === 1 && run.inputTrack === 'screenshot-only' && run.groupId === 'A');
    const first = prepareCapsule(manifest, runs[0].id, { destinationRoot: temp }).destination;
    const second = prepareCapsule(manifest, runs[1].id, { destinationRoot: temp }).destination;
    const script = `const fs = require('node:fs');
      const [own, sibling, repository] = process.argv.slice(1);
      if (!fs.readFileSync(own).length) process.exit(3);
      for (const path of [sibling, repository]) {
        try { fs.readFileSync(path); process.exit(4); }
        catch (error) { if (error.code !== 'EACCES') process.exit(5); }
      }
      if (!process.env.CODEX_HOME.startsWith(process.env.HOME) ||
          !process.env.XDG_CACHE_HOME.startsWith(process.env.HOME.replace('/home', '/browser'))) process.exit(6);
      fs.writeFileSync(process.env.HOME + '/private.txt', 'private');
      fs.writeFileSync(process.env.XDG_CACHE_HOME + '/profile.txt', 'profile');
      process.stdout.write('isolated');`;
    const result = runIsolated(first, process.execPath, ['-e', script,
      join(first, 'input/reference.png'), join(second, 'input/reference.png'), join(root, 'README.md')]);
    assert.equal(result.status, 0, result.stderr || result.error);
    assert.equal(result.stdout, 'isolated');
    assert.equal(readFileSync(join(first, 'home/private.txt'), 'utf8'), 'private');
    assert.equal(existsSync(join(second, 'home/private.txt')), false);
    assert.equal(readFileSync(`${result.logPath}.stdout`, 'utf8'), 'isolated');
    writeFileSync(join(first, 'input/extra.js'), 'unaudited');
    assert.throws(() => runIsolated(first, process.execPath, ['-e', '']), /Unlisted capsule input/);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test('Playwright uses a private browser profile inside each run capsule', () => {
  const temp = mkdtempSync(join(tmpdir(), 'pixelclone-browser-'));
  try {
    const runs = manifest.runs.filter(run => run.batch === 1 && run.inputTrack === 'screenshot-only' && run.groupId === 'A');
    const first = prepareCapsule(manifest, runs[0].id, { destinationRoot: temp }).destination;
    const second = prepareCapsule(manifest, runs[1].id, { destinationRoot: temp }).destination;
    const script = `const { chromium } = require('playwright');
      const fs = require('node:fs');
      (async () => {
        const profile = process.env.XDG_CACHE_HOME + '/profile';
        const browser = await chromium.launchPersistentContext(profile, { headless: true });
        const page = await browser.newPage();
        await page.goto('data:text/html,<title>isolated browser</title>');
        if (await page.title() !== 'isolated browser') process.exitCode = 3;
        await browser.close();
        for (const path of process.argv.slice(1)) {
          try { fs.readFileSync(path); process.exitCode = 4; }
          catch (error) { if (error.code !== 'EACCES') process.exitCode = 5; }
        }
      })().catch(error => { console.error(error); process.exitCode = 6; });`;
    const firstResult = runIsolated(first, process.execPath, ['-e', script,
      join(second, 'input/reference.png'), join(root, 'README.md')], { timeoutMs: 20000 });
    assert.equal(firstResult.status, 0, firstResult.stderr || firstResult.error);
    const firstProfile = join(first, 'browser/cache/profile');
    const secondProfile = join(second, 'browser/cache/profile');
    assert.equal(existsSync(firstProfile), true);
    assert.ok(readdirSync(firstProfile).length > 0);
    assert.equal(existsSync(secondProfile), false);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test('run launcher denies direct TCP and UDP sockets by default', () => {
  const temp = mkdtempSync(join(tmpdir(), 'pixelclone-network-'));
  try {
    const run = manifest.runs.find(entry => entry.batch === 1 && entry.inputTrack === 'screenshot-only' && entry.groupId === 'A');
    const capsule = prepareCapsule(manifest, run.id, { destinationRoot: temp }).destination;
    const script = `const net = require('node:net');
      const dgram = require('node:dgram');
      (async () => {
        await new Promise((resolve, reject) => {
          const socket = net.connect({ host: '127.0.0.1', port: 9 });
          socket.once('error', error => error.code === 'EPERM' ? resolve() : reject(error));
          socket.once('connect', () => reject(new Error('TCP connection unexpectedly succeeded')));
        });
        await new Promise((resolve, reject) => {
          const socket = dgram.createSocket('udp4');
          let done = false;
          const finish = error => {
            if (done) return;
            done = true;
            socket.close();
            error?.code === 'EPERM' ? resolve() : reject(error || new Error('UDP send unexpectedly succeeded'));
          };
          socket.once('error', finish);
          socket.send(Buffer.from('test'), 9, '127.0.0.1', finish);
        });
        const unix = net.createServer();
        unix.close();
        process.stdout.write('offline');
      })().catch(error => { console.error(error); process.exitCode = 3; });`;
    const result = runIsolated(capsule, process.execPath, ['-e', script]);
    assert.equal(result.status, 0, result.stderr || result.error);
    assert.equal(result.stdout, 'offline');
    assert.equal(JSON.parse(readFileSync(`${result.logPath}.json`, 'utf8')).networkPolicy, 'offline');
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test('unrestricted network cannot be selected for a reconstruction command', () => {
  const temp = mkdtempSync(join(tmpdir(), 'pixelclone-network-policy-'));
  try {
    const run = manifest.runs.find(entry => entry.batch === 1 && entry.inputTrack === 'screenshot-only' && entry.groupId === 'A');
    const capsule = prepareCapsule(manifest, run.id, { destinationRoot: temp }).destination;
    assert.throws(() => runIsolated(capsule, process.execPath, ['-e', ''], {
      networkPolicy: 'unrestricted', redactOutput: true
    }), /reserved for redacted Codex authentication/);
    assert.throws(() => runIsolated(capsule, '/root/.local/bin/codex', ['login', 'status'], {
      networkPolicy: 'unrestricted'
    }), /reserved for redacted Codex authentication/);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test('candidate toolkit runs inside its sealed capsule', () => {
  const temp = mkdtempSync(join(tmpdir(), 'pixelclone-toolkit-'));
  try {
    const run = manifest.runs.find(entry => entry.batch === 1 && entry.inputTrack === 'screenshot-only' && entry.groupId === 'C');
    const capsule = prepareCapsule(manifest, run.id, { destinationRoot: temp }).destination;
    const tool = join(capsule, 'skill/scripts/toolkit/pixelclone.mjs');
    const result = runIsolated(capsule, process.execPath, [tool, '--help']);
    assert.equal(result.status, 0, result.stderr || result.error);
    assert.match(result.stdout, /collect\|capture\|fonts\|compare\|report/);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});

test('run authentication keeps the credential out of logs and refuses replacement', () => {
  const temp = mkdtempSync(join(tmpdir(), 'pixelclone-auth-'));
  try {
    const run = manifest.runs.find(entry => entry.batch === 1 && entry.inputTrack === 'screenshot-only' && entry.groupId === 'A');
    const capsule = prepareCapsule(manifest, run.id, { destinationRoot: temp }).destination;
    const credential = 'sk-test-pixelclone-isolated-login';
    const result = provisionRunAuth(capsule, credential);
    assert.equal(result.credentialConfigured, true);
    assert.equal(existsSync(join(capsule, 'home/.codex/auth.json')), true);
    for (const filename of readdirSync(join(capsule, 'logs'))) {
      const log = readFileSync(join(capsule, 'logs', filename), 'utf8');
      assert.equal(log.includes(credential), false);
      assert.equal(log.includes('sk-test'), false);
    }
    assert.throws(() => provisionRunAuth(capsule, credential), /already has credentials/);
  } finally { rmSync(temp, { recursive: true, force: true }); }
});
