import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { captureBrowserInput, writeReferenceEvidence } from './reference-evidence.mjs';

test('reference evidence records trusted browser input and writes separate linked files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pixelclone-reference-'));
  const browser = await chromium.launch({ headless: true });
  try {
    for (const [device, viewport] of Object.entries({
      desktop: { width: 1440, height: 900 }, touch: { width: 390, height: 844 }
    })) {
      const context = await browser.newContext({ viewport, hasTouch: device === 'touch', isMobile: device === 'touch' });
      try {
        const page = await context.newPage();
        const input = await captureBrowserInput(page, Date.now());
        await page.goto('data:text/html,<button>Open</button>');
        if (device === 'touch') await page.getByRole('button').tap();
        else await page.getByRole('button').click();
        await input.flush();
        const dir = join(root, device);
        mkdirSync(dir);
        writeFileSync(join(dir, 'end.png'), 'frame');
        writeFileSync(join(dir, 'recording.webm'), 'video');
        const evidence = writeReferenceEvidence({
          root, dir, device, viewport, inputEvents: input.events,
          snapshots: [{ type: 'snapshot', label: 'end', elapsedMs: 100, file: 'end.png', observed: {
            viewport: { ...viewport, dpr: 1 }, url: page.url(), title: '',
            fontFaces: [{ family: 'Reference', status: 'loaded' }, { family: 'Unused', status: 'unloaded' }],
            items: [{ tag: 'BUTTON', text: 'Open', box: { x: 8, y: 8, width: 50, height: 20 },
              fontFamily: 'sans-serif', fontSize: '13px', fontWeight: '400', lineHeight: 'normal',
              color: 'rgb(0, 0, 0)', backgroundColor: 'rgb(255, 255, 255)', opacity: '1' }]
          } }]
        });
        const trace = JSON.parse(readFileSync(join(dir, 'trace.json')));
        const observation = JSON.parse(readFileSync(join(dir, 'observation.json')));
        assert.ok(trace.events.some(event => event.type === 'down'));
        assert.ok(trace.events.some(event => event.type === 'up'));
        assert.ok(trace.events.some(event => event.type === 'capture' && event.label === 'end'));
        assert.equal(trace.pointerType, device === 'touch' ? 'touch' : 'mouse');
        assert.equal(observation.layout['visible-0'].text, 'Open');
        assert.equal(observation.computedStyles['visible-0'].fontFamily, 'sans-serif');
        assert.deepEqual(observation.fonts.map(font => font.family), ['Reference']);
        assert.equal(observation.fontFaces.length, 2);
        assert.equal(evidence.trace.path, `${device}/trace.json`);
        assert.match(evidence.trace.sha256, /^[a-f0-9]{64}$/);
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('reference input records a trusted cancelled touch as a release', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    try {
      const page = await context.newPage();
      const input = await captureBrowserInput(page, Date.now());
      await page.goto('data:text/html,<main>Touch target</main>');
      const cdp = await context.newCDPSession(page);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 100, y: 100, id: 0 }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
      await input.flush();
      assert.deepEqual(input.events.filter(event => ['down', 'up'].includes(event.type))
        .map(event => ({ type: event.type, cancelled: event.cancelled })), [
          { type: 'down', cancelled: false }, { type: 'up', cancelled: true }
        ]);
    } finally {
      await context.close();
    }
  } finally {
    await browser.close();
  }
});
