import { chromium } from 'playwright';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, copyFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { redIntroFraction, pixelSplashFraction } from './qualification-image.mjs';
import { captureFailure } from './qualification-record.mjs';
import { captureBrowserInput, writeReferenceEvidence } from './reference-evidence.mjs';
import { createOriginalAssetCollector } from './reference-assets.mjs';
import { root } from './experiment.mjs';

const cases = {
  neutomni: { url: 'https://neutomni.com/', kind: 'autoplay' },
  pixel: { url: 'https://pixel.melbourne/', kind: 'menu' }
};
const viewports = {
  desktop: { width: 1440, height: 900, isMobile: false, hasTouch: false },
  touch: { width: 390, height: 844, isMobile: true, hasTouch: true }
};
const selected = process.argv[2] ?? 'all';
const repeats = Number(process.argv[3] ?? 3);
const session = new Date().toISOString().replace(/[:.]/g, '-');
const hostMap = process.env.PIXELCLONE_REFERENCE_HOST_MAP ?? '';
const gestureMode = process.env.PIXELCLONE_NEUTOMNI_GESTURE === '1';
const cutDirection = process.env.PIXELCLONE_NEUTOMNI_CUT_DIRECTION ?? 'right-to-left';
if (selected !== 'all' && !cases[selected]) throw new Error('Usage: node benchmarks/qualify-reference.mjs [all|neutomni|pixel] [repeats]');
if (!Number.isInteger(repeats) || repeats < 1 || repeats > 3) throw new Error('Repeats must be 1-3');
if (!['left-to-right', 'right-to-left'].includes(cutDirection)) throw new Error('Invalid cut direction');
const hostRules = hostMap ? hostMap.split(',').map(rule => {
  const [host, address, extra] = rule.split('=');
  if (extra || !['cdn.jsdelivr.net', 'd3e54v103j8qbb.cloudfront.net'].includes(host) ||
      !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(address ?? '') ||
      address.split('.').some(octet => Number(octet) > 255)) {
    throw new Error('PIXELCLONE_REFERENCE_HOST_MAP needs allowed host=IPv4 entries');
  }
  return `MAP ${host} ${address}`;
}) : [];
if (new Set(hostRules.map(rule => rule.split(' ')[1])).size !== hostRules.length) {
  throw new Error('PIXELCLONE_REFERENCE_HOST_MAP contains a duplicate host');
}

const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');

async function cutAlongLine(page, context, deviceName, dir, start, events) {
  const viewport = viewports[deviceName];
  const left = Math.round(viewport.width * 0.08);
  const right = Math.round(viewport.width * 0.94);
  const from = { x: cutDirection === 'left-to-right' ? left : right, y: Math.round(viewport.height * 0.6) };
  const to = { x: cutDirection === 'left-to-right' ? right : left, y: from.y };
  const steps = 20;
  const cdp = deviceName === 'touch' ? await context.newCDPSession(page) : null;
  try {
    if (cdp) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...from, id: 0 }] });
    } else {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
    }
    for (let step = 1; step <= steps; step++) {
      const point = { x: Math.round(from.x + (to.x - from.x) * step / steps), y: from.y };
      if (cdp) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...point, id: 0 }] });
      } else {
        await page.mouse.move(point.x, point.y);
      }
      if (step % 5 === 0) await snapshot(page, dir, `cut-${step * 5}-percent`, start, events);
      await page.waitForTimeout(30);
    }
    if (cdp) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else {
      await page.mouse.up();
    }
  } finally {
    await cdp?.detach();
  }
}

async function snapshot(page, dir, label, start, events) {
  const path = resolve(dir, `${label}.png`);
  await page.screenshot({ path, animations: 'allow' });
  const observed = await page.evaluate(() => {
    const rect = element => {
      const box = element.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height };
    };
    const visible = element => {
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < innerHeight &&
        box.right > 0 && box.left < innerWidth && style.visibility !== 'hidden' && style.display !== 'none';
    };
    const items = [...document.querySelectorAll('h1,h2,h3,button,a,[role="button"],img,video')]
      .filter(visible).slice(0, 100).map(element => {
        const style = getComputedStyle(element);
        return {
          tag: element.tagName,
          text: (element.innerText || element.getAttribute('aria-label') || '').trim().slice(0, 120),
          box: rect(element),
          fontFamily: style.fontFamily,
          fontSize: style.fontSize,
          fontWeight: style.fontWeight,
          lineHeight: style.lineHeight,
          color: style.color,
          backgroundColor: style.backgroundColor,
          opacity: style.opacity,
          source: element.tagName === 'IMG' ? element.currentSrc : null,
          imageLoaded: element.tagName === 'IMG' ? element.complete && element.naturalWidth > 0 : null
        };
      });
    const resources = performance.getEntriesByType('resource')
      .filter(item => /\.(?:png|jpe?g|webp|avif|gif|svg|woff2?|ttf|otf|mp4|webm)(?:[?#]|$)/i.test(item.name))
      .map(item => ({ url: item.name, durationMs: Math.round(item.duration), transferSize: item.transferSize }));
    return {
      url: location.href,
      title: document.title,
      viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
      scroll: { x: scrollX, y: scrollY },
      fontsReady: document.fonts.status,
      fontFaces: [...document.fonts].map(font => ({
        family: font.family, weight: font.weight, style: font.style, status: font.status
      })),
      videos: [...document.querySelectorAll('video')].map(video => ({
        readyState: video.readyState,
        networkState: video.networkState,
        errorCode: video.error?.code ?? null,
        paused: video.paused,
        ended: video.ended,
        currentTime: video.currentTime,
        duration: Number.isFinite(video.duration) ? video.duration : null,
        visible: visible(video)
      })),
      items,
      resources
    };
  });
  events.push({ type: 'snapshot', label, elapsedMs: Math.round(performance.now() - start), file: `${label}.png`, sha256: hash(path), observed });
  return path;
}

async function action(events, start, name, perform) {
  const begin = Math.round(performance.now() - start);
  try {
    await perform();
    events.push({ type: 'action', name, scheduledMs: begin, completedMs: Math.round(performance.now() - start), result: 'ok' });
    return true;
  } catch (error) {
    events.push({ type: 'action', name, scheduledMs: begin, completedMs: Math.round(performance.now() - start), result: 'failed', error: error.message });
    return false;
  }
}

async function capture(browser, caseName, deviceName, repeat) {
  const target = cases[caseName];
  const viewport = viewports[deviceName];
  const dir = resolve(root, 'benchmarks/captures/qualification', session, caseName, deviceName, `repeat-${repeat}`);
  mkdirSync(dir, { recursive: true });
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    isMobile: viewport.isMobile,
    hasTouch: viewport.hasTouch,
    deviceScaleFactor: 1,
    recordVideo: { dir, size: { width: viewport.width, height: viewport.height } },
    reducedMotion: 'no-preference'
  });
  const page = await context.newPage();
  const assetCollector = createOriginalAssetCollector(page, dir);
  const events = [];
  const start = performance.now();
  const input = await captureBrowserInput(page, Date.now());
  let failure = null;
  page.on('pageerror', error => events.push({ type: 'page-error', elapsedMs: Math.round(performance.now() - start), message: error.message }));
  page.on('requestfailed', request => events.push({
    type: 'resource-failure', elapsedMs: Math.round(performance.now() - start),
    host: new URL(request.url()).hostname, resourceType: request.resourceType(),
    error: request.failure()?.errorText
  }));
  page.on('response', response => {
    const resourceType = response.request().resourceType();
    if (response.status() >= 400 && ['image', 'font', 'media', 'stylesheet'].includes(resourceType)) {
      events.push({ type: 'resource-http-error', elapsedMs: Math.round(performance.now() - start),
        host: new URL(response.url()).hostname, resourceType, status: response.status() });
    }
  });
  try {
    if (!await action(events, start, 'navigate', () => page.goto(target.url, { waitUntil: 'commit', timeout: 45000 }))) {
      throw new Error('Navigation failed');
    }
    const pageStart = performance.now();
    let endPath;
    const times = target.kind === 'autoplay'
      ? gestureMode
        ? [['initial', 0], ['early', 500], ['middle', 1500], ['settled', 4500], ['pre-cut', 9000]]
        : [['initial', 0], ['early', 500], ['middle', 1500], ['settled', 4500], ['nine-seconds', 9000], ['fifteen-seconds', 15000], ['end', 25000]]
      : [['initial', 0], ['early', 500], ['middle', 1500], ['settled', 4500], ['end', 9000]];
    for (const [label, time] of times) {
      await page.waitForTimeout(Math.max(0, time - (performance.now() - pageStart)));
      endPath = await snapshot(page, dir, label, start, events);
    }
    if (target.kind === 'autoplay') {
      if (gestureMode) {
        await action(events, start, 'cut-along-line', () => cutAlongLine(page, context, deviceName, dir, start, events));
        await page.waitForTimeout(2500);
        endPath = await snapshot(page, dir, 'end', start, events);
      }
      const fraction = redIntroFraction(endPath);
      events.push({ type: 'visual-qualification', name: 'intro-ended', elapsedMs: Math.round(performance.now() - start), redIntroFraction: fraction });
      if (fraction > 0.5) throw new Error(`Intro still covers viewport at end (red fraction ${fraction.toFixed(3)})`);
    }
    if (target.kind === 'menu') {
      const ready = await action(events, start, 'wait-menu-ready', () => page.getByRole('button', { name: /menu/i }).first().waitFor({ state: 'visible', timeout: 15000 }));
      if (!ready) throw new Error('Menu did not become available');
      if (!await action(events, start, 'open-menu', () => page.getByRole('button', { name: /menu/i }).first().click({ timeout: 8000 }))) {
        throw new Error('Menu opening failed');
      }
      await snapshot(page, dir, 'menu-open', start, events);
      await page.waitForTimeout(700);
      const menuPath = await snapshot(page, dir, 'menu-settled', start, events);
      const splashFraction = pixelSplashFraction(menuPath);
      events.push({ type: 'visual-qualification', name: 'menu-opened', elapsedMs: Math.round(performance.now() - start), pixelSplashFraction: splashFraction });
      if (splashFraction > 0.5) throw new Error(`Intro still covers menu (splash fraction ${splashFraction.toFixed(3)})`);
      const directors = page.locator('.menu-link-heading').filter({ hasText: /^Directors$/i }).first();
      if (!await action(events, start, deviceName === 'touch' ? 'tap-directors' : 'hover-directors', () =>
        deviceName === 'touch' ? directors.tap({ timeout: 8000 }) : directors.hover({ timeout: 8000 }))) {
        throw new Error('Directors interaction failed');
      }
      await snapshot(page, dir, 'directors', start, events);
      await page.waitForTimeout(deviceName === 'touch' ? 2500 : 700);
      const directorsPath = await snapshot(page, dir, 'directors-settled', start, events);
      const directorsSplashFraction = pixelSplashFraction(directorsPath);
      events.push({ type: 'visual-qualification', name: 'directors-visible', elapsedMs: Math.round(performance.now() - start), pixelSplashFraction: directorsSplashFraction });
      if (directorsSplashFraction > 0.5) throw new Error(`Intro covers Directors state (splash fraction ${directorsSplashFraction.toFixed(3)})`);
      if (deviceName === 'touch' && !new URL(page.url()).hash.startsWith('#directors')) {
        throw new Error('Touch navigation did not reach Directors');
      }
      if (deviceName === 'desktop') {
        if (!await action(events, start, 'hover-home', () => page.locator('.menu-link-heading').filter({ hasText: /^HOME$/i }).first().hover({ timeout: 8000 }))) {
          throw new Error('Home return failed');
        }
        await snapshot(page, dir, 'home-return', start, events);
      } else if (!await action(events, start, 'open-menu-at-directors', () => page.getByRole('button', { name: /menu/i }).first().click({ timeout: 8000 }))) {
        throw new Error('Menu did not reopen at Directors');
      }
      if (!await action(events, start, 'close-menu', () => page.getByRole('button', { name: /close/i }).first().click({ timeout: 8000 }))) {
        throw new Error('Menu closing failed');
      }
      await page.waitForTimeout(700);
      await snapshot(page, dir, 'closed', start, events);
    }
  } catch (error) {
    failure = error.message;
  } finally {
    const video = page.video();
    let assetCollection = null;
    try { assetCollection = await assetCollector.finish(); }
    catch (error) {
      events.push({ type: 'asset-collection-error', message: error.message });
      failure ??= `Reference asset collection failed: ${error.message}`;
    }
    try { await input.flush(); }
    catch (error) {
      events.push({ type: 'input-trace-error', message: error.message });
      failure ??= `Reference input trace incomplete: ${error.message}`;
    }
    await context.close();
    if (video) {
      const videoPath = await video.path();
      copyFileSync(videoPath, resolve(dir, 'recording.webm'));
    }
    let evidence = null;
    try {
      evidence = writeReferenceEvidence({ root, dir, device: deviceName, viewport, snapshots: events, inputEvents: input.events });
    } catch (error) {
      failure ??= `Reference evidence incomplete: ${error.message}`;
    }
    failure = captureFailure(failure, events, [], assetCollection);
    writeFileSync(resolve(dir, 'qualification.json'), `${JSON.stringify({
      case: caseName, device: deviceName, repeat, url: target.url,
      captureMode: target.kind === 'menu' ? 'locked-menu' : gestureMode ? `exploratory-cut-gesture-${cutDirection}` : 'locked-autoplay',
      capturedAt: new Date().toISOString(), browserVersion: browser.version(),
      hostMap: hostMap || null,
      viewport: { ...viewport, deviceScaleFactor: 1 }, elapsedMs: Math.round(performance.now() - start),
      status: failure ? 'qualification-failed' : 'captured-unreviewed', failure, events, evidence, assetCollection
    }, null, 2)}\n`);
    console.log(JSON.stringify({ case: caseName, device: deviceName, repeat, failure, events: events.length, dir }));
  }
}

const browser = await chromium.launch({
  headless: true,
  args: hostRules.length ? [`--host-resolver-rules=${hostRules.join(', ')}`] : []
});
try {
  for (const name of selected === 'all' ? Object.keys(cases) : [selected]) {
    for (const device of Object.keys(viewports)) {
      for (let repeat = 1; repeat <= repeats; repeat++) await capture(browser, name, device, repeat);
    }
  }
} finally {
  await browser.close();
}
