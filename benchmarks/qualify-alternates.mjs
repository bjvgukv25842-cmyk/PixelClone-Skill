import { chromium } from 'playwright';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { observeFrame } from './replay.mjs';
import { captureFailure } from './qualification-record.mjs';
import { root } from './experiment.mjs';

const sites = {
  palmo: 'https://palmo.co.in/',
  kavieng: 'https://kaviengcreative.com/'
};
const viewports = {
  desktop: { width: 1440, height: 900, isMobile: false, hasTouch: false },
  touch: { width: 390, height: 844, isMobile: true, hasTouch: true }
};
const selected = process.argv[2] ?? 'all';
const repeats = Number(process.argv[3] ?? 3);
const selectedDevice = process.argv[4] ?? 'all';
const settleMs = Number(process.env.PIXELCLONE_ALTERNATE_SETTLE_MS ?? 650);
if (selected !== 'all' && !sites[selected]) throw new Error('Usage: node benchmarks/qualify-alternates.mjs [all|palmo|kavieng] [1-3]');
if (!Number.isInteger(repeats) || repeats < 1 || repeats > 3) throw new Error('Repeats must be 1-3');
if (selectedDevice !== 'all' && !viewports[selectedDevice]) throw new Error('Device must be all, desktop, or touch');
if (!Number.isInteger(settleMs) || settleMs < 0 || settleMs > 10000) throw new Error('Settle time must be 0-10000 ms');

const session = new Date().toISOString().replace(/[:.]/g, '-');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const sha256 = path => createHash('sha256').update(readFileSync(path)).digest('hex');

async function capture(browser, site, device, repeat) {
  const viewport = viewports[device];
  const dir = resolve(root, 'benchmarks/captures/qualification', session, site, device, `repeat-${repeat}`);
  mkdirSync(dir, { recursive: true });
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: 1,
    isMobile: viewport.isMobile,
    hasTouch: viewport.hasTouch,
    reducedMotion: 'no-preference',
    recordVideo: { dir, size: { width: viewport.width, height: viewport.height } }
  });
  const page = await context.newPage();
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  const events = [];
  const diagnostics = [];
  let failure = null;
  let cdp;
  page.on('pageerror', error => diagnostics.push({ type: 'page-error', atMs: elapsed(), message: error.message }));
  page.on('requestfailed', request => diagnostics.push({
    type: 'resource-failure', atMs: elapsed(), host: new URL(request.url()).hostname,
    resourceType: request.resourceType(), reason: request.failure()?.errorText
  }));
  page.on('response', response => {
    if (response.status() >= 400 && ['image', 'font', 'media', 'stylesheet'].includes(response.request().resourceType())) {
      diagnostics.push({ type: 'resource-http-error', atMs: elapsed(), host: new URL(response.url()).hostname,
        resourceType: response.request().resourceType(), status: response.status() });
    }
  });
  const snapshot = async label => {
    const path = resolve(dir, `${label}.png`);
    await page.screenshot({ path, animations: 'allow', timeout: 15000 });
    events.push({ type: 'snapshot', label, atMs: elapsed(), file: `${label}.png`, sha256: sha256(path),
      observation: await observeFrame(page) });
  };
  const perform = async (name, fn) => {
    const startedMs = elapsed();
    await fn();
    events.push({ type: 'action', name, startedMs, completedMs: elapsed() });
  };
  const scroll = async (delta, name) => perform(name, async () => {
    if (cdp) {
      const distance = Math.min(Math.abs(delta), viewport.height * 0.6);
      const direction = Math.sign(delta);
      const swipes = Math.ceil(Math.abs(delta) / distance);
      for (let swipe = 0; swipe < swipes; swipe++) {
        const startY = Math.round(viewport.height / 2 + direction * distance / 2);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: Math.round(viewport.width / 2), y: startY, id: 0 }] });
        for (let step = 1; step <= 16; step++) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{
            x: Math.round(viewport.width / 2), y: startY - direction * distance * step / 16, id: 0
          }] });
          await delay(16);
        }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await delay(100);
      }
    } else {
      await page.mouse.wheel(0, delta);
    }
    await delay(settleMs);
  });
  try {
    await perform('navigate', () => page.goto(sites[site], { waitUntil: 'commit', timeout: 45000 }));
    if (device === 'touch') cdp = await context.newCDPSession(page);
    await delay(3500);
    await snapshot('initial');
    if (site === 'palmo') {
      const approach = device === 'touch' ? [500, 500, 500, 500, 500, 500, 500] : [700, 1600, 2400];
      for (const [index, delta] of approach.entries()) {
        await scroll(delta, `approach-coconut-${index + 1}`);
        if (device === 'touch') await snapshot(`approach-${index + 1}`);
      }
      await snapshot('coconut-start');
      for (let index = 1; index <= 4; index++) {
        await scroll(device === 'touch' ? 250 : 500, `coconut-forward-${index}`);
        await snapshot(`forward-${index}`);
      }
      for (let index = 1; index <= 2; index++) {
        await scroll(device === 'touch' ? -250 : -500, `coconut-reverse-${index}`);
        await snapshot(`reverse-${index}`);
      }
    } else {
      await scroll(650, 'scroll-to-enter');
      await snapshot('entering');
      await delay(1300);
      await scroll(850, 'scroll-to-grid');
      await snapshot('grid');
      const y = Math.round(viewport.height * 0.5);
      const fromX = Math.round(viewport.width * 0.3);
      const toX = Math.round(viewport.width * 0.7);
      await perform('drag-grid', async () => {
        if (cdp) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: fromX, y, id: 0 }] });
          for (let step = 1; step <= 20; step++) {
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove',
              touchPoints: [{ x: fromX + (toX - fromX) * step / 20, y, id: 0 }] });
            await delay(20);
          }
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        } else {
          await page.mouse.move(fromX, y);
          await page.mouse.down();
          await page.mouse.move(toX, y, { steps: 20 });
          await page.mouse.up();
        }
      });
      await delay(900);
      await snapshot('dragged');
      await perform('reverse-drag', async () => {
        if (cdp) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: toX, y, id: 0 }] });
          for (let step = 1; step <= 20; step++) {
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove',
              touchPoints: [{ x: toX + (fromX - toX) * step / 20, y, id: 0 }] });
            await delay(20);
          }
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        } else {
          await page.mouse.move(toX, y);
          await page.mouse.down();
          await page.mouse.move(fromX, y, { steps: 20 });
          await page.mouse.up();
        }
      });
      await delay(900);
      await snapshot('reversed');
    }
  } catch (error) {
    failure = error.message;
    try { await snapshot('failure'); } catch { /* The page may already be closed. */ }
  } finally {
    await cdp?.detach().catch(() => {});
    const video = page.video();
    await context.close();
    if (video) copyFileSync(await video.path(), resolve(dir, 'recording.webm'));
    failure = captureFailure(failure, events, diagnostics);
    writeFileSync(resolve(dir, 'qualification.json'), `${JSON.stringify({
      site, device, repeat, capturedAt: new Date().toISOString(), url: sites[site],
      browserVersion: browser.version(), viewport, settleMs, elapsedMs: elapsed(),
      status: failure ? 'qualification-failed' : 'captured-unreviewed',
      failure, events, diagnostics
    }, null, 2)}\n`);
    console.log(JSON.stringify({ site, device, repeat, failure, frames: events.filter(e => e.type === 'snapshot').length, dir }));
  }
}

const browser = await chromium.launch({ headless: true });
try {
  for (const site of selected === 'all' ? Object.keys(sites) : [selected]) {
    for (const device of selectedDevice === 'all' ? Object.keys(viewports) : [selectedDevice]) {
      for (let repeat = 1; repeat <= repeats; repeat++) await capture(browser, site, device, repeat);
    }
  }
} finally {
  await browser.close();
}
