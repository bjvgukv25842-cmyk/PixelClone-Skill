import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { validateTrace } from './replay.mjs';

const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');

export async function captureBrowserInput(page, startWallMs) {
  const events = [];
  await page.exposeBinding('__pixelcloneReferenceInput', (_, event) => {
    events.push({ ...event, atMs: Math.max(0, Math.round(event.wallMs - startWallMs)) });
  });
  await page.addInitScript(() => {
    const pending = [];
    window.__pixelcloneReferenceInputPending = pending;
    const send = event => {
      const type = { pointermove: 'move', pointerdown: 'down', pointerup: 'up', pointercancel: 'up' }[event.type];
      if (!type || !event.isTrusted || !['mouse', 'touch'].includes(event.pointerType)) return;
      pending.push(window.__pixelcloneReferenceInput({
        type, x: event.clientX, y: event.clientY, pointerType: event.pointerType,
        cancelled: event.type === 'pointercancel', wallMs: Date.now()
      }));
    };
    for (const type of ['pointermove', 'pointerdown', 'pointerup', 'pointercancel']) {
      document.addEventListener(type, send, { capture: true, passive: true });
    }
    document.addEventListener('wheel', event => {
      if (!event.isTrusted) return;
      pending.push(window.__pixelcloneReferenceInput({
        type: 'scroll', deltaX: event.deltaX, deltaY: event.deltaY, pointerType: 'mouse', wallMs: Date.now()
      }));
    }, { capture: true, passive: true });
  });
  return {
    events,
    async flush() {
      await page.evaluate(() => Promise.all(window.__pixelcloneReferenceInputPending ?? []));
    }
  };
}

export function writeReferenceEvidence({ root, dir, device, viewport, snapshots, inputEvents }) {
  const pointerType = device === 'desktop' ? 'mouse' : 'touch';
  const traceEvents = inputEvents.filter(event => event.pointerType === pointerType).map(event => {
    const { pointerType: ignored, wallMs: ignoredWall, ...result } = event;
    return result;
  });
  for (const event of snapshots.filter(item => item.type === 'snapshot')) {
    traceEvents.push({ type: 'capture', label: event.label, atMs: event.elapsedMs });
  }
  traceEvents.sort((a, b) => a.atMs - b.atMs);
  const trace = validateTrace({
    pointerType, viewport: { width: viewport.width, height: viewport.height, deviceScaleFactor: 1 },
    events: traceEvents
  });
  const frames = snapshots.filter(item => item.type === 'snapshot');
  if (!frames.length) throw new Error('Reference capture has no screenshot observation');
  const last = frames.at(-1).observed;
  const layout = {};
  const computedStyles = {};
  for (const [index, item] of last.items.entries()) {
    const key = `visible-${index}`;
    layout[key] = { tag: item.tag, text: item.text, box: item.box };
    computedStyles[key] = {
      fontFamily: item.fontFamily, fontSize: item.fontSize, fontWeight: item.fontWeight,
      lineHeight: item.lineHeight, color: item.color, backgroundColor: item.backgroundColor,
      opacity: item.opacity
    };
  }
  if (!Object.keys(layout).length) throw new Error('Reference observation has no visible layout elements');
  const observation = {
    viewport: last.viewport, url: last.url, title: last.title,
    layout, computedStyles,
    fonts: last.fontFaces.filter(font => font.status === 'loaded'),
    fontFaces: last.fontFaces,
    frames: frames.map(({ label, elapsedMs, observed }) => ({ label, elapsedMs, observed }))
  };
  if (!observation.fonts?.length) throw new Error('Reference observation has no font information');
  writeFileSync(resolve(dir, 'trace.json'), `${JSON.stringify(trace, null, 2)}\n`);
  writeFileSync(resolve(dir, 'observation.json'), `${JSON.stringify(observation, null, 2)}\n`);
  const file = name => {
    const absolute = resolve(dir, name);
    return { path: relative(root, absolute).split(sep).join('/'), sha256: hash(absolute) };
  };
  return {
    screenshot: file(frames.at(-1).file), recording: file('recording.webm'),
    trace: file('trace.json'), observation: file('observation.json')
  };
}
