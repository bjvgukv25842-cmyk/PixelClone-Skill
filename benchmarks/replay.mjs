import { readFileSync, mkdirSync, writeFileSync, copyFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { assertLocalCandidateUrl, isCandidateRequestAllowed } from './candidate-origin.mjs';

const allowedTypes = new Set(['move', 'down', 'up', 'scroll', 'pause', 'capture']);
const buttons = new Set(['left', 'middle', 'right']);
const sleep = ms => new Promise(done => setTimeout(done, ms));
const fileHash = path => createHash('sha256').update(readFileSync(path)).digest('hex');

export function validateTrace(trace) {
  if (!trace || !['mouse', 'touch'].includes(trace.pointerType) || !Array.isArray(trace.events) || !trace.events.length) {
    throw new Error('Trace needs pointerType (mouse or touch) and nonempty events');
  }
  if (!trace.viewport || !Number.isInteger(trace.viewport.width) || !Number.isInteger(trace.viewport.height) ||
      trace.viewport.width <= 0 || trace.viewport.height <= 0 || trace.viewport.deviceScaleFactor !== 1) {
    throw new Error('Trace needs a positive viewport with DPR 1');
  }
  let previous = -1;
  let pressed = false;
  const labels = new Set();
  for (const event of trace.events) {
    if (!allowedTypes.has(event.type) || !Number.isInteger(event.atMs) || event.atMs < previous || event.atMs < 0) {
      throw new Error('Trace events need known types and nondecreasing integer atMs');
    }
    previous = event.atMs + (event.type === 'move' ? event.durationMs ?? 0 : 0);
    if (['move', 'down', 'up'].includes(event.type) &&
        (!Number.isFinite(event.x) || !Number.isFinite(event.y) || event.x < 0 || event.y < 0 ||
         event.x >= trace.viewport.width || event.y >= trace.viewport.height)) {
      throw new Error(`Invalid pointer coordinates at ${event.atMs}ms`);
    }
    if (event.type === 'move' && event.durationMs !== undefined &&
        (!Number.isInteger(event.durationMs) || event.durationMs < 0 || event.durationMs > 30000)) {
      throw new Error('Invalid move duration');
    }
    if (event.type === 'scroll' && (!Number.isFinite(event.deltaX) || !Number.isFinite(event.deltaY))) {
      throw new Error('Scroll requires numeric deltaX and deltaY');
    }
    if (event.button !== undefined && !buttons.has(event.button)) throw new Error('Invalid mouse button');
    if (event.type === 'down') {
      if (pressed) throw new Error('Pointer already pressed');
      pressed = true;
    }
    if (event.type === 'up') {
      if (!pressed) throw new Error('Pointer is not pressed');
      pressed = false;
    }
    if (event.type === 'capture') {
      if (!/^[a-z0-9][a-z0-9_-]*$/i.test(event.label ?? '') || labels.has(event.label)) throw new Error('Capture labels must be unique and filename-safe');
      labels.add(event.label);
    }
  }
  if (pressed) throw new Error('Trace ends with a pressed pointer');
  return trace;
}

export async function observeFrame(page) {
  return page.evaluate(() => ({
    viewport: { width: document.documentElement.clientWidth, height: innerHeight, dpr: devicePixelRatio, layoutWidth: innerWidth, scale: visualViewport?.scale ?? 1 },
    scroll: { x: scrollX, y: scrollY },
    horizontalOverflowCssPx: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
    fontsStatus: document.fonts.status,
    fonts: [...document.fonts].map(font => ({
      family: font.family, weight: font.weight, style: font.style, status: font.status
    })),
    failedImages: [...document.images].filter(image => image.complete && image.naturalWidth === 0)
      .map(image => image.currentSrc || image.src),
    pendingImages: [...document.images].filter(image => !image.complete)
      .map(image => image.currentSrc || image.src)
  }));
}

export async function replayActions(page, trace, capture = async () => {}) {
  validateTrace(trace);
  const start = performance.now();
  const actual = [];
  let pointer = null;
  let pressed = false;
  const cdp = trace.pointerType === 'touch' ? await page.context().newCDPSession(page) : null;
  const waitUntil = async targetMs => sleep(Math.max(0, targetMs - (performance.now() - start)));
  const touchScroll = async (deltaX, deltaY) => {
    const maxX = trace.viewport.width * 0.6;
    const maxY = trace.viewport.height * 0.6;
    const segments = Math.max(1, Math.ceil(Math.abs(deltaX) / maxX), Math.ceil(Math.abs(deltaY) / maxY));
    for (let segment = 0; segment < segments; segment++) {
      const xDistance = deltaX / segments;
      const yDistance = deltaY / segments;
      const centerX = trace.viewport.width / 2;
      const centerY = trace.viewport.height / 2;
      const fromX = centerX + xDistance / 2;
      const fromY = centerY + yDistance / 2;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: fromX, y: fromY, id: 0 }] });
      for (let step = 1; step <= 16; step++) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{
          x: fromX - xDistance * step / 16, y: fromY - yDistance * step / 16, id: 0
        }] });
        await sleep(16);
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
  };
  const move = async (x, y) => {
    if (cdp) {
      if (pressed) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y, id: 0 }] });
    } else {
      await page.mouse.move(x, y);
    }
    pointer = { x, y };
  };
  try {
    for (const event of trace.events) {
      await waitUntil(event.atMs);
      const startedMs = Math.round(performance.now() - start);
      if (event.type === 'move') {
        const from = pointer ?? { x: event.x, y: event.y };
        const frames = event.durationMs ? Math.max(1, Math.ceil(event.durationMs / 16)) : 1;
        for (let step = 1; step <= frames; step++) {
          if (event.durationMs) await waitUntil(event.atMs + event.durationMs * step / frames);
          await move(from.x + (event.x - from.x) * step / frames, from.y + (event.y - from.y) * step / frames);
        }
      } else if (event.type === 'down') {
        await move(event.x, event.y);
        if (cdp) await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: event.x, y: event.y, id: 0 }] });
        else await page.mouse.down({ button: event.button ?? 'left' });
        pressed = true;
      } else if (event.type === 'up') {
        await move(event.x, event.y);
        if (cdp) await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        else await page.mouse.up({ button: event.button ?? 'left' });
        pressed = false;
      } else if (event.type === 'scroll') {
        if (cdp) await touchScroll(event.deltaX, event.deltaY);
        else await page.mouse.wheel(event.deltaX, event.deltaY);
      } else if (event.type === 'capture') {
        await capture(event.label, page);
      }
      actual.push({ ...event, startedMs, completedMs: Math.round(performance.now() - start) });
    }
  } catch (error) {
    error.replayEvents = actual;
    error.replayElapsedMs = Math.round(performance.now() - start);
    throw error;
  } finally {
    await cdp?.detach();
  }
  return { elapsedMs: Math.round(performance.now() - start), events: actual };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [url, tracePath, outputDir] = process.argv.slice(2);
  if (!url || !tracePath || !outputDir) throw new Error('Usage: node benchmarks/replay.mjs LOCAL_URL TRACE_JSON OUTPUT_DIR');
  assertLocalCandidateUrl(url);
  const trace = validateTrace(JSON.parse(readFileSync(resolve(tracePath), 'utf8')));
  const output = resolve(outputDir);
  mkdirSync(output, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const browserVersion = browser.version();
  const context = await browser.newContext({
    viewport: { width: trace.viewport.width, height: trace.viewport.height },
    deviceScaleFactor: 1,
    isMobile: trace.pointerType === 'touch', hasTouch: trace.pointerType === 'touch',
    serviceWorkers: 'block',
    recordVideo: { dir: output, size: { width: trace.viewport.width, height: trace.viewport.height } }
  });
  const diagnostics = [];
  const started = performance.now();
  const elapsedMs = () => Math.round(performance.now() - started);
  await context.route('**/*', route => {
    if (isCandidateRequestAllowed(url, route.request().url())) return route.continue();
    diagnostics.push({ type: 'external-request-blocked', atMs: elapsedMs(), url: route.request().url() });
    return route.abort();
  });
  const page = await context.newPage();
  page.on('pageerror', error => diagnostics.push({ type: 'page-error', atMs: elapsedMs(), message: error.message }));
  page.on('requestfailed', request => diagnostics.push({ type: 'resource-failure', atMs: elapsedMs(), url: request.url(), resourceType: request.resourceType(), reason: request.failure()?.errorText }));
  page.on('response', response => {
    if (response.status() >= 400 && ['image', 'font', 'media', 'stylesheet'].includes(response.request().resourceType())) {
      diagnostics.push({ type: 'resource-http-error', atMs: elapsedMs(), url: response.url(), resourceType: response.request().resourceType(), status: response.status() });
    }
  });
  page.on('console', message => {
    if (message.type() === 'error') diagnostics.push({ type: 'console-error', atMs: elapsedMs(), message: message.text().slice(0, 4000) });
  });
  let result;
  try {
    await page.goto(url, { waitUntil: 'commit', timeout: 45000 });
    result = await replayActions(page, trace, async label => {
      await page.screenshot({ path: resolve(output, `${label}.png`), animations: 'allow' });
      writeFileSync(resolve(output, `${label}.json`), `${JSON.stringify({ atMs: elapsedMs(), observation: await observeFrame(page) }, null, 2)}\n`);
    });
  } catch (error) {
    let failureFrame = null;
    try {
      failureFrame = 'failure.png';
      await page.screenshot({ path: resolve(output, failureFrame), animations: 'allow', timeout: 5000 });
    } catch (captureError) {
      diagnostics.push({ type: 'failure-frame-error', atMs: elapsedMs(), message: captureError.message });
      failureFrame = null;
    }
    result = { error: error.message, failedAtMs: elapsedMs(), events: error.replayEvents ?? [], failureFrame };
    process.exitCode = 1;
  } finally {
    const video = page.video();
    let finalObservation = null;
    try {
      finalObservation = await observeFrame(page);
    } catch (error) {
      diagnostics.push({ type: 'observation-error', atMs: elapsedMs(), message: error.message });
    }
    await context.close();
    if (video) copyFileSync(await video.path(), resolve(output, 'recording.webm'));
    await browser.close();
    const evidence = {
      recordingSha256: video ? fileHash(resolve(output, 'recording.webm')) : null,
      captures: Object.fromEntries((result.events ?? []).filter(event => event.type === 'capture').map(event => [event.label, {
        imageSha256: fileHash(resolve(output, `${event.label}.png`)),
        observationSha256: fileHash(resolve(output, `${event.label}.json`))
      }]))
    };
    writeFileSync(resolve(output, 'replay.json'), `${JSON.stringify({ url, trace, browserVersion, result, finalObservation, diagnostics, evidence }, null, 2)}\n`);
    if (diagnostics.some(item => ['external-request-blocked', 'page-error', 'resource-failure', 'resource-http-error'].includes(item.type))) {
      process.exitCode ||= 2;
    }
    console.log(JSON.stringify({ output, result, diagnostics: diagnostics.length }));
  }
}
