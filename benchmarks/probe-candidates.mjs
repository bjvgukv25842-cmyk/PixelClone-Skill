import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { root } from './experiment.mjs';

const sites = {
  wispr: 'https://wisprflow.ai/',
  ciao: 'https://ciaoenergy.com/',
  squarespace: 'https://brand.squarespace.com/',
  oxigen: 'https://oxigen.sa/',
  dialkit: 'https://dialkit.dev/'
};
const devices = {
  desktop: { width: 1440, height: 900, isMobile: false, hasTouch: false },
  touch: { width: 390, height: 844, isMobile: true, hasTouch: true }
};
const requested = process.argv.slice(2);
const selected = requested.length ? requested : Object.keys(sites);
if (selected.some(name => !sites[name])) throw new Error(`Choose from: ${Object.keys(sites).join(', ')}`);
const mappedCloudFront = process.env.PIXELCLONE_REFERENCE_CLOUDFRONT_IP;
if (mappedCloudFront && (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(mappedCloudFront) ||
    mappedCloudFront.split('.').some(octet => Number(octet) > 255))) {
  throw new Error('PIXELCLONE_REFERENCE_CLOUDFRONT_IP must be an IPv4 address');
}

const batch = new Date().toISOString().replace(/[:.]/g, '-');
const browser = await chromium.launch({ headless: true, args: mappedCloudFront ?
  [`--host-resolver-rules=MAP d3e54v103j8qbb.cloudfront.net ${mappedCloudFront}`] : [] });
try {
  for (const name of selected) {
    for (const [device, viewport] of Object.entries(devices)) {
      const directory = resolve(root, 'benchmarks/captures/exploration/candidate-probes', batch, name, device);
      mkdirSync(directory, { recursive: true });
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        deviceScaleFactor: 1, isMobile: viewport.isMobile, hasTouch: viewport.hasTouch,
        reducedMotion: 'no-preference'
      });
      const page = await context.newPage();
      const start = performance.now();
      const diagnostics = [];
      const snapshots = [];
      page.on('pageerror', error => diagnostics.push({ type: 'page-error', atMs: Math.round(performance.now() - start), message: error.message }));
      page.on('requestfailed', request => diagnostics.push({
        type: 'resource-failure', atMs: Math.round(performance.now() - start),
        host: new URL(request.url()).hostname, resourceType: request.resourceType(),
        reason: request.failure()?.errorText
      }));
      let failure = null;
      try {
        await page.goto(sites[name], { waitUntil: 'commit', timeout: 30000 });
        for (const [label, delay] of [['early', 1500], ['settled', 4500], ['late', 9000], ['terminal', 15000]]) {
          await page.waitForTimeout(Math.max(0, delay - (performance.now() - start)));
          await page.screenshot({ path: resolve(directory, `${label}.png`), animations: 'allow', timeout: 15000 });
          const observation = await page.evaluate(() => ({
            url: location.href, title: document.title, scrollY,
            fontsReady: document.fonts.status,
            bodyText: document.body.innerText.slice(0, 1000),
            controls: [...document.querySelectorAll('button,a,[role="button"],[role="tab"]')]
              .filter(element => {
                const box = element.getBoundingClientRect();
                return box.width && box.height && box.top < innerHeight && box.bottom > 0;
              }).slice(0, 25).map(element => ({
                role: element.getAttribute('role') ?? element.tagName.toLowerCase(),
                text: (element.innerText || element.getAttribute('aria-label') || '').trim().slice(0, 80)
              }))
          }));
          snapshots.push({ label, atMs: Math.round(performance.now() - start), observation });
        }
      } catch (error) {
        failure = error.message;
      } finally {
        writeFileSync(resolve(directory, 'probe.json'), `${JSON.stringify({
          name, device, url: sites[name], browserVersion: browser.version(), mappedCloudFront,
          viewport, failure, diagnostics, snapshots
        }, null, 2)}\n`);
        console.log(JSON.stringify({ name, device, failure, diagnostics: diagnostics.length,
          finalUrl: snapshots.at(-1)?.observation.url, frames: snapshots.length, directory }));
        await context.close();
      }
    }
  }
} finally {
  await browser.close();
}
