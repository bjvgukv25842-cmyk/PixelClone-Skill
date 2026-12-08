import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { PNG } from 'pngjs';
import { compareImages } from '../toolkit/compare.mjs';
import { auditInputAssets } from './input-audit.mjs';
import { validateTrace } from './replay.mjs';

const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const shaPattern = /^[a-f0-9]{64}$/;
const roles = {
  screenshot: new Set(['.png']),
  recording: new Set(['.webm', '.mp4']),
  trace: new Set(['.json']),
  observation: new Set(['.json'])
};

function contained(base, path) {
  if (typeof path !== 'string' || !path || isAbsolute(path) || path.includes('\\') ||
      path.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('invalid relative path');
  const absolute = resolve(base, path);
  const rel = relative(base, absolute);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || resolve(base, rel) !== absolute) throw new Error('path escapes or names the repository root');
  let current = resolve(base);
  for (const part of rel.split(sep)) {
    current = join(current, part);
    if (existsSync(current) && lstatSync(current).isSymbolicLink()) throw new Error(`symlink in path: ${path}`);
  }
  if (existsSync(absolute)) {
    const realBase = realpathSync(base);
    const realRelative = relative(realBase, realpathSync(absolute));
    if (!realRelative || realRelative === '..' || realRelative.startsWith(`..${sep}`)) throw new Error(`path escapes repository: ${path}`);
  }
  return absolute;
}

function sealedFile(base, entry) {
  if (!entry || !shaPattern.test(entry.sha256 ?? '')) throw new Error('missing SHA-256');
  const path = contained(base, entry.path);
  if (!existsSync(path) || !lstatSync(path).isFile() || hash(path) !== entry.sha256) throw new Error(`missing or changed file: ${entry.path}`);
  return path;
}

function sealedDirectory(base, path) {
  const absolute = contained(base, path);
  if (!existsSync(absolute) || !lstatSync(absolute).isDirectory()) throw new Error(`missing asset directory: ${path}`);
  return absolute;
}

function nonempty(value) { return Array.isArray(value) && value.length > 0; }

function recordingDuration(path, viewport) {
  const result = spawnSync('ffprobe', [
    '-v', 'error', '-count_frames', '-select_streams', 'v:0',
    '-show_entries', 'stream=codec_type,width,height,nb_read_frames:format=duration',
    '-of', 'json', path
  ], { encoding: 'utf8', timeout: 30000, maxBuffer: 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error(`recording cannot be decoded: ${path}`);
  let probe;
  try { probe = JSON.parse(result.stdout); }
  catch { throw new Error(`recording has invalid probe data: ${path}`); }
  const stream = probe.streams?.[0];
  const durationMs = Number(probe.format?.duration) * 1000;
  if (stream?.codec_type !== 'video' || stream.width !== viewport.width || stream.height !== viewport.height ||
      !Number.isInteger(Number(stream.nb_read_frames)) || Number(stream.nb_read_frames) < 2 ||
      !Number.isFinite(durationMs) || durationMs <= 0) {
    throw new Error(`recording has invalid video dimensions, frames or duration: ${path}`);
  }
  return durationMs;
}

function timedPhases(record, names, recordingSha256, durationMs) {
  const markers = record.events.filter(event => event.type === 'observed-transition');
  if (markers.length !== names.length || markers.some((event, index) =>
    event.name !== names[index] || event.source !== 'video-frame-review' ||
    event.recordingSha256 !== recordingSha256 ||
    !Number.isInteger(event.elapsedMs) || event.elapsedMs < 0 ||
    !Number.isInteger(event.videoTimeMs) || event.videoTimeMs < 0 || event.videoTimeMs + event.uncertaintyMs > durationMs ||
    !Number.isInteger(event.uncertaintyMs) || event.uncertaintyMs < 0 || event.uncertaintyMs > 50)) {
    throw new Error('timed events need ordered, recording-linked video observations with <=50 ms uncertainty');
  }
  const offset = markers[0].elapsedMs - markers[0].videoTimeMs;
  if (markers.some((event, index) =>
    Math.abs(event.elapsedMs - event.videoTimeMs - offset) > 50 ||
    (index > 0 && (event.elapsedMs <= markers[index - 1].elapsedMs ||
      event.videoTimeMs <= markers[index - 1].videoTimeMs)))) {
    throw new Error('timed events have inconsistent clocks or event order');
  }
  return markers.slice(1).map((event, index) => event.videoTimeMs - markers[index].videoTimeMs);
}

export function verifyDynamicFreeze(item, base, browserVersion = null) {
  const failures = [];
  if (item.snapshotStatus !== 'frozen') {
    return [`${item.id}: dynamic reference is not frozen`];
  }
  try {
    const freeze = JSON.parse(readFileSync(sealedFile(base, { path: item.freezePath, sha256: item.freezeSha256 }), 'utf8'));
    if (freeze.schemaVersion !== 1 || freeze.caseId !== item.id) throw new Error('freeze record has wrong case or schema');
    const spec = JSON.parse(readFileSync(sealedFile(base, freeze.spec), 'utf8'));
    if (spec.caseId !== item.id || !nonempty(spec.requirements) || !nonempty(spec.keyStates) ||
        !['desktop', 'touch'].every(device => nonempty(spec.regions?.[device]) && nonempty(spec.anchors?.[device]))) {
      throw new Error('dynamic requirements, key states, regions or anchors are missing');
    }
    const packageData = freeze.inputPackage;
    const assets = JSON.parse(readFileSync(sealedFile(base, packageData?.assetManifest), 'utf8'));
    const assetDir = sealedDirectory(base, packageData?.assetDirectory);
    if (!nonempty(assets.files)) {
      throw new Error('original asset package is missing');
    }
    failures.push(...auditInputAssets(assetDir, assets).map(reason => `${item.id}: ${reason}`));
    const evidence = packageData?.evidence;
    if (!nonempty(evidence)) throw new Error('screenshots, recordings, traces and browser observations are required');
    const evidenceByKey = new Map();
    const evidencePaths = new Set();
    const recordingDurations = new Map();
    for (const entry of evidence) {
      if (!['desktop', 'touch'].includes(entry.device) || ![1, 2, 3].includes(entry.repeat) || !roles[entry.role]) {
        throw new Error('evidence needs a valid device, repeat and role');
      }
      const key = `${entry.device}:${entry.repeat}:${entry.role}`;
      if (evidenceByKey.has(key)) throw new Error(`duplicate evidence: ${key}`);
      if (evidencePaths.has(entry.path)) throw new Error(`evidence reused across captures: ${entry.path}`);
      evidenceByKey.set(key, entry);
      evidencePaths.add(entry.path);
      const path = sealedFile(base, entry);
      if (!roles[entry.role].has(extname(path).toLowerCase())) throw new Error(`prohibited evidence role or type: ${entry.path}`);
      if (entry.role === 'screenshot') {
        const header = readFileSync(path).subarray(0, 24);
        const viewport = entry.device === 'desktop' ? { width: 1440, height: 900 } : { width: 390, height: 844 };
        if (header.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' ||
            header.toString('ascii', 12, 16) !== 'IHDR' ||
            header.readUInt32BE(16) !== viewport.width || header.readUInt32BE(20) !== viewport.height) {
          throw new Error(`screenshot dimensions or signature mismatch: ${entry.path}`);
        }
      }
      if (entry.role === 'recording') {
        const header = readFileSync(path).subarray(0, 12);
        if (extname(path).toLowerCase() === '.webm' ? header.subarray(0, 4).toString('hex') !== '1a45dfa3' :
          header.toString('ascii', 4, 8) !== 'ftyp') throw new Error(`recording signature mismatch: ${entry.path}`);
        const viewport = entry.device === 'desktop' ? { width: 1440, height: 900 } : { width: 390, height: 844 };
        recordingDurations.set(key, recordingDuration(path, viewport));
      }
      if (entry.role === 'trace') {
        const trace = validateTrace(JSON.parse(readFileSync(path, 'utf8')));
        const expected = entry.device === 'desktop' ? { width: 1440, height: 900, pointerType: 'mouse' } : { width: 390, height: 844, pointerType: 'touch' };
        if (trace.pointerType !== expected.pointerType || trace.viewport.width !== expected.width || trace.viewport.height !== expected.height) {
          throw new Error(`trace device or viewport mismatch: ${entry.path}`);
        }
      }
      if (entry.role === 'observation') {
        const observation = JSON.parse(readFileSync(path, 'utf8'));
        if (!observation.layout || !Object.keys(observation.layout).length ||
            !nonempty(observation.fonts) || !observation.fonts.every(font => typeof font.family === 'string' && font.family && font.status === 'loaded') ||
            !observation.computedStyles || !Object.keys(observation.computedStyles).length ||
            observation.viewport?.dpr !== 1) throw new Error('observable layout, fonts, computed styles and DPR 1 are required');
      }
    }
    const qualification = freeze.qualification;
    if (qualification?.decision !== 'pass' || !qualification.reviewedAt || !qualification.reason) throw new Error('qualification has no reviewed pass decision and reason');
    const stability = JSON.parse(readFileSync(sealedFile(base, qualification.stabilityReport), 'utf8'));
    if (stability.caseId !== item.id || !['desktop', 'touch'].every(device =>
      stability.devices?.[device]?.eventSequenceStable === true &&
      stability.devices?.[device]?.timingMeasurable === true &&
      Array.isArray(stability.devices?.[device]?.strictTimedEvents) &&
      stability.devices[device].strictTimedEvents.length >= 2 &&
      stability.devices[device].strictTimedEvents.every(name => typeof name === 'string' && /^[a-z0-9][a-z0-9_-]*$/i.test(name)) &&
      new Set(stability.devices[device].strictTimedEvents).size === stability.devices[device].strictTimedEvents.length &&
      nonempty(stability.devices?.[device]?.strictVisualStates) &&
      stability.devices[device].strictVisualStates.every(label => typeof label === 'string' && label))) {
      throw new Error('reference stability and timing are not established on both devices');
    }
    const strictFrames = { desktop: new Map(), touch: new Map() };
    const phaseDurations = { desktop: [], touch: [] };
    for (const [device, viewport] of Object.entries({ desktop: { width: 1440, height: 900 }, touch: { width: 390, height: 844 } })) {
      const repeats = qualification.repeats?.[device];
      if (!Array.isArray(repeats) || repeats.length !== 3) throw new Error(`${device}: three reference repeats are required`);
      for (const [index, entry] of repeats.entries()) {
        const record = JSON.parse(readFileSync(sealedFile(base, entry), 'utf8'));
        if (record.failure || !['captured-unreviewed', 'qualified'].includes(record.status) ||
            record.device !== device || record.repeat !== index + 1 ||
            record.viewport?.width !== viewport.width || record.viewport?.height !== viewport.height ||
            record.viewport?.deviceScaleFactor !== 1 || !record.browserVersion ||
            (browserVersion && record.browserVersion !== browserVersion) || !nonempty(record.events) ||
            !record.events.some(event => event.type === 'snapshot')) {
          throw new Error(`${device} repeat ${index + 1}: invalid reference capture`);
        }
        if (record.events.some(event => ['page-error', 'resource-failure', 'resource-http-error'].includes(event.type))) {
          throw new Error(`${device} repeat ${index + 1}: page or resource failure in reference capture`);
        }
        const snapshotLabels = new Set(record.events.filter(event => event.type === 'snapshot').map(event => event.label));
        if (stability.devices[device].strictVisualStates.some(label => !snapshotLabels.has(label))) {
          throw new Error(`${device} repeat ${index + 1}: strict visual state is missing from reference capture`);
        }
        for (const event of record.events.filter(event => event.type === 'snapshot')) {
          if (typeof event.file !== 'string' || basename(event.file) !== event.file ||
              !roles.screenshot.has(extname(event.file).toLowerCase())) throw new Error('invalid snapshot filename');
          const framePath = sealedFile(base, { path: join(dirname(entry.path), event.file), sha256: event.sha256 });
          if (stability.devices[device].strictVisualStates.includes(event.label)) {
            const frames = strictFrames[device].get(event.label) ?? [];
            const frame = PNG.sync.read(readFileSync(framePath));
            if (frame.width !== viewport.width || frame.height !== viewport.height) {
              throw new Error(`${device} ${event.label}: strict frame has wrong dimensions`);
            }
            frames.push(frame);
            strictFrames[device].set(event.label, frames);
          }
        }
        for (const role of Object.keys(roles)) {
          const declared = evidenceByKey.get(`${device}:${index + 1}:${role}`);
          const recorded = record.evidence?.[role];
          if (!declared || !recorded || declared.path !== recorded.path || declared.sha256 !== recorded.sha256) {
            throw new Error(`${device} repeat ${index + 1}: ${role} evidence is missing or differs from capture`);
          }
          if (role === 'screenshot' && !record.events.some(event =>
            join(dirname(entry.path), event.file) === declared.path && event.sha256 === declared.sha256)) {
            throw new Error(`${device} repeat ${index + 1}: screenshot is not a recorded frame`);
          }
        }
        phaseDurations[device].push(timedPhases(record, stability.devices[device].strictTimedEvents,
          evidenceByKey.get(`${device}:${index + 1}:recording`).sha256,
          recordingDurations.get(`${device}:${index + 1}:recording`)));
      }
    }
    if (evidenceByKey.size !== 24) throw new Error('unexpected evidence outside the six reference captures');
    for (const device of ['desktop', 'touch']) {
      for (const [index, referenceMs] of phaseDurations[device][0].entries()) {
        const toleranceMs = Math.max(100, referenceMs * 0.05);
        for (const [a, b] of [[0, 1], [0, 2], [1, 2]]) {
          if (Math.abs(phaseDurations[device][b][index] - phaseDurations[device][a][index]) > toleranceMs) {
            throw new Error(`${device} timed phase ${index + 1}: reference repeats ${a + 1} and ${b + 1} differ by more than ${toleranceMs} ms`);
          }
        }
      }
      for (const label of stability.devices[device].strictVisualStates) {
        const frames = strictFrames[device].get(label) ?? [];
        if (frames.length !== 3) throw new Error(`${device} ${label}: expected one strict frame per repeat`);
        for (const [a, b] of [[0, 1], [0, 2], [1, 2]]) {
          const difference = compareImages(frames[a], frames[b], { threshold: 0.1, maxDiffRatio: 0.01 }).page.ratio;
          if (difference > 0.01) {
            throw new Error(`${device} ${label}: reference repeats ${a + 1} and ${b + 1} differ by ${(difference * 100).toFixed(2)}%`);
          }
        }
      }
    }
  } catch (error) {
    failures.push(`${item.id}: ${error.message}`);
  }
  return failures;
}
