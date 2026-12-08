import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { readJson, root } from './experiment.mjs';

async function freePort() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

test('review page saves anonymous feedback and exports a backup', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pixelclone-review-'));
  const recordsPath = join(dir, 'records.json');
  const manifest = readJson(join(root, 'benchmarks/experiment.manifest.json'));
  const first = manifest.runs.find(run => run.batch === 1);
  writeFileSync(recordsPath, JSON.stringify({ schemaVersion: 1, runs: {
    [first.id]: {
      submissions: [{ status: 'complete', artifactPath: 'benchmarks/runs/example.png', elapsedSeconds: 1 }],
      infrastructureRetries: [], evaluations: [], review: null
    }
  } }));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, [join(root, 'benchmarks/review-server.mjs')], {
    env: { ...process.env, PIXELCLONE_REVIEW_PORT: String(port), PIXELCLONE_REVIEW_RECORDS_PATH: recordsPath },
    stdio: 'ignore'
  });
  let browser;
  try {
    for (let attempt = 0; attempt < 50; attempt++) {
      if (server.exitCode !== null) throw new Error(`Review server exited: ${server.exitCode}`);
      try { if ((await fetch(`${base}/api/data`)).ok) break; } catch {}
      if (attempt === 49) throw new Error('Review server did not start');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
    await page.goto(base);
    assert.equal(await page.locator('tbody tr').count(), 16);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const publicData = await (await page.request.get(`${base}/api/data`)).json();
    assert.doesNotMatch(JSON.stringify(publicData), /"groupId"|"01-A-1"/);
    await page.locator('tbody tr').first().getByRole('button', { name: '评分' }).click();
    await page.locator('input[name="visualScore"]').fill('92');
    await page.locator('textarea[name="comment"]').fill('Review integration check');
    await page.getByRole('button', { name: '保存反馈' }).click();
    await page.reload();
    assert.match(await page.locator('tbody tr').first().innerText(), /已保存，未决定/);
    const backup = await (await page.request.get(`${base}/api/export`)).json();
    assert.equal(backup.feedback.length, 1);
    assert.equal(backup.feedback[0].id, publicData.runs[0].id);
    assert.equal(backup.feedback[0].review.visualScore, 92);
    assert.equal(backup.feedback[0].review.accept, null);
    assert.doesNotMatch(JSON.stringify(backup), /"groupId"|"01-A-1"/);
    assert.equal((await page.request.get(`${base}/api/reveal`)).status(), 409);
    assert.equal(readJson(recordsPath).runs[first.id].review.comment, 'Review integration check');
  } finally {
    await browser?.close();
    server.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
