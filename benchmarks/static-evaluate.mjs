import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { chromium } from 'playwright';
import { compareImages } from '../toolkit/compare.mjs';
import { readJson, sha256, root, configPath, lockPath } from './experiment.mjs';
import { assertLocalCandidateUrl, isCandidateRequestAllowed } from './candidate-origin.mjs';

export { isCandidateRequestAllowed } from './candidate-origin.mjs';

function normalizeLine(value) {
  return value.replace(/\s+/g, ' ').trim();
}

function assertMapping(spec, mapping) {
  for (const [key, names] of [
    ['anchors', spec.anchors.map(item => item.name)],
    ['lines', spec.keyLineBreaks]
  ]) {
    const entries = mapping?.[key];
    if (!entries || typeof entries !== 'object' || Array.isArray(entries) ||
        Object.keys(entries).length !== names.length ||
        names.some(name => typeof entries[name] !== 'string' || !entries[name].trim())) {
      throw new Error(`Mapping must name every frozen ${key} exactly once`);
    }
  }
}

export async function observeStaticPage(page, spec, mapping) {
  assertMapping(spec, mapping);
  return page.evaluate(({ mapping }) => {
    const locate = selector => {
      const matches = document.querySelectorAll(selector);
      return matches.length === 1 ? matches[0] : null;
    };
    const linesOf = element => {
      const rows = [];
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode())) {
        for (let index = 0; index < node.length; index++) {
          const character = node.textContent[index];
          const range = document.createRange();
          range.setStart(node, index);
          range.setEnd(node, index + 1);
          const rect = range.getBoundingClientRect();
          if (!rect.width && !rect.height) continue;
          let row = rows.find(item => Math.abs(item.y - rect.y) <= 2);
          if (!row) {
            row = { y: rect.y, text: '' };
            rows.push(row);
          }
          row.text += character;
        }
      }
      return rows.sort((a, b) => a.y - b.y).map(item => item.text.replace(/\s+/g, ' ').trim());
    };
    const anchors = Object.fromEntries(Object.entries(mapping.anchors).map(([name, selector]) => {
      const element = locate(selector);
      const rect = element?.getBoundingClientRect();
      return [name, rect ? { x: rect.x + scrollX, y: rect.y + scrollY, selector } : { selector, error: 'selector did not match exactly one element' }];
    }));
    const lines = Object.fromEntries(Object.entries(mapping.lines).map(([expected, selector]) => {
      const element = locate(selector);
      return [expected, element ? { actual: linesOf(element), selector } : { selector, error: 'selector did not match exactly one element' }];
    }));
    return {
      viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
      document: { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight },
      fontsStatus: document.fonts.status,
      failedImages: [...document.images].filter(image => !image.complete || image.naturalWidth === 0).map(image => image.currentSrc || image.src),
      anchors, lines
    };
  }, { mapping });
}

export function assessStaticCase(spec, referencePng, actualPng, observation, acceptance) {
  const expected = { width: spec.viewport.width, height: spec.viewport.height };
  if (referencePng.width !== expected.width || referencePng.height !== expected.height) throw new Error('Reference dimensions differ from the frozen specification');
  const errors = [];
  if (actualPng.width !== expected.width || actualPng.height !== expected.height) errors.push('candidate screenshot dimensions differ from the frozen specification');
  if (observation?.viewport?.width !== expected.width || observation?.viewport?.height !== expected.height ||
      observation?.viewport?.dpr !== spec.viewport.deviceScaleFactor) errors.push('candidate viewport or DPR differs from the frozen specification');
  if (observation?.document?.width > expected.width || observation?.document?.height > expected.height) errors.push('candidate document overflows the frozen screenshot');
  if (observation?.fontsStatus !== 'loaded') errors.push('candidate fonts are not loaded');
  if (!Array.isArray(observation?.failedImages) || observation.failedImages.length) errors.push('candidate images are missing or failed');
  const anchors = spec.anchors.map(reference => {
    const actual = observation?.anchors?.[reference.name];
    const errorX = actual && Number.isFinite(actual.x) ? Math.abs(reference.x - actual.x) : null;
    const errorY = actual && Number.isFinite(actual.y) ? Math.abs(reference.y - actual.y) : null;
    return { name: reference.name, reference: { x: reference.x, y: reference.y }, actual: actual ?? null,
      errorX, errorY, pass: errorX !== null && errorY !== null &&
        errorX <= acceptance.maximumAnchorErrorCssPx && errorY <= acceptance.maximumAnchorErrorCssPx };
  });
  const lines = spec.keyLineBreaks.map(expectedLine => {
    const actual = observation?.lines?.[expectedLine];
    const rendered = Array.isArray(actual?.actual) ? actual.actual.map(normalizeLine) : null;
    return { expected: expectedLine, actual: rendered, selector: actual?.selector ?? null,
      pass: rendered?.includes(normalizeLine(expectedLine)) === true };
  });
  let image = null;
  if (actualPng.width === expected.width && actualPng.height === expected.height) {
    image = compareImages(referencePng, actualPng, {
      threshold: acceptance.pixelmatchThreshold,
      maxDiffRatio: acceptance.maximumDifferenceFraction,
      regions: spec.regions
    });
  }
  const { diff, overlay, ...imageReport } = image ?? {};
  const pass = errors.length === 0 && image?.withinTolerance === true && anchors.every(item => item.pass) && lines.every(item => item.pass);
  return { schemaVersion: 1, caseId: spec.caseId, pass, exactRgba: image?.exact === true,
    errors, image: image ? imageReport : null, anchors, lines,
    thresholds: { pixelmatchThreshold: acceptance.pixelmatchThreshold,
      maximumDifferenceFraction: acceptance.maximumDifferenceFraction,
      maximumAnchorErrorCssPx: acceptance.maximumAnchorErrorCssPx },
    diff, overlay };
}

export async function evaluateStaticUrl(caseId, url, mappingPath, outputDirectory) {
  const lock = readJson(lockPath);
  const config = readJson(configPath);
  const item = lock.cases.find(candidate => candidate.id === caseId);
  if (!item || item.inputTrack !== 'screenshot-only' || !item.specPath) throw new Error('Unknown or unfrozen static case');
  const specPath = resolve(root, item.specPath);
  if (sha256(specPath) !== item.specSha256) throw new Error('Static specification hash mismatch');
  const spec = readJson(specPath);
  const mapping = readJson(resolve(mappingPath));
  assertMapping(spec, mapping);
  const referencePath = resolve(root, item.localReference);
  if (sha256(referencePath) !== item.sha256) throw new Error('Reference hash mismatch');
  assertLocalCandidateUrl(url);
  const browser = await chromium.launch({ headless: true });
  let actualBuffer;
  let observation;
  const browserErrors = [];
  try {
    const context = await browser.newContext({ viewport: { width: spec.viewport.width, height: spec.viewport.height },
      deviceScaleFactor: spec.viewport.deviceScaleFactor, serviceWorkers: 'block' });
    await context.route('**/*', route => {
      if (isCandidateRequestAllowed(url, route.request().url())) return route.continue();
      browserErrors.push(`external request blocked: ${route.request().url()}`);
      return route.abort();
    });
    const page = await context.newPage();
    page.on('pageerror', error => browserErrors.push(`page error: ${error.message}`));
    page.on('requestfailed', request => browserErrors.push(`request failed: ${request.url()}`));
    page.on('response', response => { if (response.status() >= 400) browserErrors.push(`HTTP ${response.status()}: ${response.url()}`); });
    await page.goto(url, { waitUntil: 'networkidle' });
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all([...document.images].map(image => image.decode().catch(() => {})));
    });
    observation = await observeStaticPage(page, spec, mapping);
    actualBuffer = await page.screenshot({ fullPage: true, animations: 'disabled' });
    await context.close();
  } finally {
    await browser.close();
  }
  const reference = PNG.sync.read(readFileSync(referencePath));
  const actual = PNG.sync.read(actualBuffer);
  const result = assessStaticCase(spec, reference, actual, observation, config.acceptance);
  result.errors.push(...browserErrors);
  if (browserErrors.length) result.pass = false;
  result.observation = observation;
  result.evidence = { referencePath: item.localReference, referenceSha256: item.sha256,
    specPath: item.specPath, specSha256: item.specSha256, candidateUrl: url,
    mapping, browserErrors, candidateScreenshotSha256: createHash('sha256').update(actualBuffer).digest('hex') };
  const out = resolve(outputDirectory);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'candidate.png'), actualBuffer, { flag: 'wx' });
  if (result.diff) writeFileSync(join(out, 'diff.png'), PNG.sync.write(result.diff), { flag: 'wx' });
  if (result.overlay) writeFileSync(join(out, 'overlay.png'), PNG.sync.write(result.overlay), { flag: 'wx' });
  const { diff, overlay, ...report } = result;
  writeFileSync(join(out, 'static-report.json'), `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [caseId, url, mappingPath, outputDirectory] = process.argv.slice(2);
  if (!caseId || !url || !mappingPath || !outputDirectory) {
    throw new Error('Usage: node benchmarks/static-evaluate.mjs CASE_ID LOCAL_URL MAPPING_JSON OUTPUT_DIRECTORY');
  }
  const report = await evaluateStaticUrl(caseId, url, mappingPath, outputDirectory);
  console.log(JSON.stringify(report, null, 2));
  if (!report.pass) process.exitCode = 2;
}
