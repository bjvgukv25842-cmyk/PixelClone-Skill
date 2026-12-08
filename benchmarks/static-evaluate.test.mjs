import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PNG } from 'pngjs';
import { chromium } from 'playwright';
import { assessStaticCase, isCandidateRequestAllowed, observeStaticPage } from './static-evaluate.mjs';
import { verifyStaticReport } from './records.mjs';

const spec = {
  caseId: 'fixture', viewport: { width: 10, height: 10, deviceScaleFactor: 1 },
  regions: [{ name: 'critical', x: 0, y: 0, width: 2, height: 2 }],
  anchors: [{ name: 'heading', x: 1, y: 1 }], keyLineBreaks: ['Hello world']
};
const acceptance = { pixelmatchThreshold: 0.1, maximumDifferenceFraction: 0.01, maximumAnchorErrorCssPx: 2 };
const observation = {
  viewport: { width: 10, height: 10, dpr: 1 }, document: { width: 10, height: 10 },
  fontsStatus: 'loaded', failedImages: [], anchors: { heading: { x: 1, y: 1 } },
  lines: { 'Hello world': { actual: ['Hello world'], selector: '#heading' } }
};
function image() {
  const png = new PNG({ width: 10, height: 10 });
  png.data.fill(255);
  return png;
}

test('static evaluator accepts only candidate-origin requests', () => {
  const candidate = 'http://127.0.0.1:3000/';
  assert.equal(isCandidateRequestAllowed(candidate, 'http://127.0.0.1:3000/assets/font.woff2'), true);
  assert.equal(isCandidateRequestAllowed(candidate, 'http://127.0.0.1:3001/assets/font.woff2'), false);
  assert.equal(isCandidateRequestAllowed(candidate, 'http://localhost:3000/assets/font.woff2'), false);
  assert.equal(isCandidateRequestAllowed(candidate, 'https://example.com/reference.js'), false);
  assert.equal(isCandidateRequestAllowed(candidate, 'file:///tmp/reference.png'), false);
});

test('static visual report requires page and every critical region to pass', () => {
  const reference = image();
  const actual = image();
  const same = assessStaticCase(spec, reference, actual, observation, acceptance);
  assert.equal(same.pass, true);
  assert.equal(same.exactRgba, true);
  assert.equal(same.image.regions[0].pass, true);
  actual.data.set([0, 0, 0, 255], 0);
  const changed = assessStaticCase(spec, reference, actual, observation, acceptance);
  assert.equal(changed.pass, false);
  assert.equal(changed.exactRgba, false);
  assert.equal(changed.image.page.pass, true);
  assert.equal(changed.image.regions[0].pass, false);
});

test('static report rejects geometry, line, loading and viewport failures', () => {
  const reference = image();
  const actual = image();
  const check = changed => assessStaticCase(spec, reference, actual, changed, acceptance);
  assert.equal(check({ ...observation, anchors: { heading: { x: 3.01, y: 1 } } }).pass, false);
  assert.equal(check({ ...observation, lines: { 'Hello world': { actual: ['Hello', 'world'] } } }).pass, false);
  assert.equal(check({ ...observation, fontsStatus: 'loading' }).pass, false);
  assert.equal(check({ ...observation, failedImages: ['missing.png'] }).pass, false);
  assert.equal(check({ ...observation, document: { width: 11, height: 10 } }).pass, false);
  assert.equal(check({ ...observation, viewport: { width: 10, height: 10, dpr: 2 } }).pass, false);
  const wrongSize = new PNG({ width: 10, height: 11 });
  assert.match(check(observation).caseId, /fixture/);
  assert.equal(assessStaticCase(spec, reference, wrongSize, observation, acceptance).pass, false);
});

test('browser observation measures actual text lines and named DOM anchors', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 100, height: 100 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    await page.setContent('<style>body{margin:0}#heading{position:absolute;left:1px;top:1px;width:40px}</style><div id="heading">Hello world</div>');
    const local = { ...spec, keyLineBreaks: ['Hello world'] };
    const mapping = { anchors: { heading: '#heading' }, lines: { 'Hello world': '#heading' } };
    const observed = await observeStaticPage(page, local, mapping);
    assert.deepEqual(observed.anchors.heading.x, 1);
    assert.deepEqual(observed.anchors.heading.y, 1);
    assert.deepEqual(observed.lines['Hello world'].actual, ['Hello', 'world']);
    await page.locator('#heading').evaluate(element => { element.style.width = '100px'; });
    const widened = await observeStaticPage(page, local, mapping);
    assert.deepEqual(widened.lines['Hello world'].actual, ['Hello world']);
    await assert.rejects(() => observeStaticPage(page, local, { anchors: {}, lines: mapping.lines }), /every frozen anchors/);
    await context.close();
  } finally {
    await browser.close();
  }
});

test('formal static report is bound to case, run, submission, screenshot and visual verdict', () => {
  const base = mkdtempSync(join(tmpdir(), 'pixelclone-static-report-'));
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  const put = (path, bytes) => {
    const absolute = join(base, path);
    mkdirSync(dirname(absolute), { recursive: true });
    writeFileSync(absolute, bytes);
    return hash(bytes);
  };
  try {
    const referencePath = 'benchmarks/references/fixture.png';
    const specPath = 'benchmarks/specs/fixture.json';
    const reportPath = 'benchmarks/runs/evaluations/run-1/submission-0/static-report.json';
    const screenshotPath = 'benchmarks/runs/evaluations/run-1/submission-0/candidate.png';
    const png = PNG.sync.write(image());
    const referenceSha256 = put(referencePath, png);
    const frozenSpec = { ...spec, referenceSha256 };
    const specSha256 = put(specPath, JSON.stringify(frozenSpec));
    const screenshotSha256 = put(screenshotPath, png);
    const { diff, overlay, ...result } = assessStaticCase(frozenSpec, PNG.sync.read(png), PNG.sync.read(png), observation, acceptance);
    const report = { ...result, observation, evidence: { referencePath, referenceSha256, specPath, specSha256,
      candidateScreenshotSha256: screenshotSha256, browserErrors: [] } };
    const reportSha256 = put(reportPath, JSON.stringify(report));
    const run = { id: 'run-1', caseId: 'fixture' };
    const manifest = { cases: [{ id: 'fixture', referenceSha256, sha256: referenceSha256,
      localReference: referencePath, specPath, specSha256 }], acceptance };
    const data = { visual: true, staticReportPath: reportPath, staticReportSha256: reportSha256 };
    assert.equal(verifyStaticReport(manifest, run, data, 0, base), true);
    assert.throws(() => verifyStaticReport(manifest, run, { ...data, visual: false }, 0, base), /visual result differs/);
    assert.throws(() => verifyStaticReport(manifest, run, data, 1, base), /hashed report/);
    put(screenshotPath, PNG.sync.write(new PNG({ width: 10, height: 10 })));
    assert.throws(() => verifyStaticReport(manifest, run, data, 0, base), /does not match/);
    assert.notEqual(hash(readFileSync(join(base, screenshotPath))), screenshotSha256);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
