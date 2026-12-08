import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { resolve } from 'node:path';
import { root } from './experiment.mjs';

const viewports = {
  desktop: { width: 1440, height: 900, isMobile: false, hasTouch: false },
  touch: { width: 390, height: 844, isMobile: true, hasTouch: true }
};
const cloudFrontIp = process.env.PIXELCLONE_REFERENCE_CLOUDFRONT_IP;
const repeats = Number(process.argv[2] ?? 1);
if (!Number.isInteger(repeats) || repeats < 1 || repeats > 3) throw new Error('Repeats must be 1-3');
const selectedDevice = process.argv[3] ?? 'all';
if (selectedDevice !== 'all' && !viewports[selectedDevice]) throw new Error('Device must be all, desktop, or touch');
const settleMs = Number(process.env.PIXELCLONE_CIAO_SETTLE_MS ?? 1000);
if (!Number.isInteger(settleMs) || settleMs < 0 || settleMs > 10000) throw new Error('Settle time must be 0-10000 ms');
if (cloudFrontIp && (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(cloudFrontIp) ||
  cloudFrontIp.split('.').some(part => Number(part) > 255))) {
  throw new Error('PIXELCLONE_REFERENCE_CLOUDFRONT_IP must be an IPv4 address');
}

const session = new Date().toISOString().replace(/[:.]/g, '-');
const browser = await chromium.launch({ headless: true, args: cloudFrontIp ?
  [`--host-resolver-rules=MAP d3e54v103j8qbb.cloudfront.net ${cloudFrontIp}`] : [] });

try {
  const runs = Object.entries(viewports).filter(([device]) => selectedDevice === 'all' || device === selectedDevice)
    .flatMap(([device, viewport]) =>
    Array.from({ length: repeats }, (_, index) => ({ device, viewport, repeat: index + 1 })));
  for (const { device, viewport, repeat } of runs) {
    const directory = resolve(root, 'benchmarks/captures/exploration/ciao-scroll', session, device, `repeat-${repeat}`);
    mkdirSync(directory, { recursive: true });
    const context = await browser.newContext({
      viewport: { width: viewport.width, height: viewport.height },
      deviceScaleFactor: 1, isMobile: viewport.isMobile, hasTouch: viewport.hasTouch,
      reducedMotion: 'no-preference',
      recordVideo: { dir: directory, size: { width: viewport.width, height: viewport.height } }
    });
    const page = await context.newPage();
    const start = performance.now();
    const elapsed = () => Math.round(performance.now() - start);
    const diagnostics = [];
    const events = [];
    let failure = null;
    page.on('pageerror', error => diagnostics.push({ type: 'page-error', atMs: elapsed(), message: error.message }));
    page.on('requestfailed', request => diagnostics.push({ type: 'resource-failure', atMs: elapsed(),
      host: new URL(request.url()).hostname, resourceType: request.resourceType(), reason: request.failure()?.errorText }));
    page.on('response', response => {
      if (response.status() >= 400 && ['image', 'font', 'media', 'stylesheet'].includes(response.request().resourceType())) {
        diagnostics.push({ type: 'resource-http-error', atMs: elapsed(),
          host: new URL(response.url()).hostname, resourceType: response.request().resourceType(), status: response.status() });
      }
    });
    const snapshot = async label => {
      await page.screenshot({ path: resolve(directory, `${label}.png`), animations: 'allow', timeout: 15000 });
      events.push({ type: 'snapshot', label, atMs: elapsed(), observation: await page.evaluate(() => ({
        url: location.href, title: document.title, scrollY,
        documentHeight: document.documentElement.scrollHeight,
        fontsReady: document.fonts.status,
        visibleText: document.body.innerText.slice(0, 180),
        viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio }
      })) });
    };
    const scroll = async (name, delta) => {
      const startedMs = elapsed();
      if (device === 'touch') {
        const cdp = await context.newCDPSession(page);
        const fromY = delta > 0 ? 650 : 220;
        const toY = delta > 0 ? 220 : 650;
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 195, y: fromY, id: 0 }] });
        for (let step = 1; step <= 20; step++) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{
            x: 195, y: fromY + (toY - fromY) * step / 20, id: 0
          }] });
          await page.waitForTimeout(20);
        }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await cdp.detach();
      } else {
        await page.mouse.wheel(0, delta);
      }
      events.push({ type: 'action', name, delta, startedMs, completedMs: elapsed() });
      await page.waitForTimeout(settleMs);
      await snapshot(name);
    };
    try {
      await page.goto('https://ciaoenergy.com/', { waitUntil: 'commit', timeout: 45000 });
      for (const seconds of [5, 15, 25, 40]) {
        await page.waitForTimeout(Math.max(0, seconds * 1000 - elapsed()));
        await snapshot(`wait-${seconds}s`);
      }
      for (let step = 1; step <= 4; step++) await scroll(`forward-${step}`, 650);
      for (let step = 1; step <= 2; step++) await scroll(`reverse-${step}`, -650);
    } catch (error) {
      failure = error.message;
    } finally {
      const video = page.video();
      await context.close();
      writeFileSync(resolve(directory, 'probe.json'), `${JSON.stringify({
        device, repeat, viewport, browserVersion: browser.version(), cloudFrontIp, settleMs,
        status: failure ? 'probe-failed' : 'captured-unreviewed', failure, diagnostics, events,
        recording: video ? await video.path() : null
      }, null, 2)}\n`);
      console.log(JSON.stringify({ device, repeat, failure, diagnostics: diagnostics.length,
        snapshots: events.filter(event => event.type === 'snapshot').length, directory }));
    }
  }
} finally {
  await browser.close();
}
