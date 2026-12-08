import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync, realpathSync } from 'node:fs';
import { dirname, resolve, relative } from 'node:path';
import { PNG } from 'pngjs';
import { spawnSync } from 'node:child_process';
import { readJson, root, sha256 } from './experiment.mjs';
import { assessStaticCase } from './static-evaluate.mjs';
import { validateTrace } from './replay.mjs';

export const recordsPath = resolve(root, 'benchmarks/runs/records.json');

function save(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp-${process.pid}`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temporary, path);
}

export function loadRecords(path = recordsPath) {
  return existsSync(path) ? readJson(path) : { schemaVersion: 1, runs: {} };
}

function requireRun(manifest, id) {
  const run = manifest.runs.find(item => item.id === id);
  if (!run) throw new Error(`Unknown run ID: ${id}`);
  return run;
}

function assertSubmission(submission) {
  if (!submission || typeof submission !== 'object' || Array.isArray(submission)) throw new Error('Submission must be an object');
  if (!Number.isFinite(submission.elapsedSeconds) || submission.elapsedSeconds < 0) throw new Error('elapsedSeconds must be nonnegative');
  if (!['complete', 'incomplete', 'timeout', 'failed', 'infrastructure-error'].includes(submission.status)) throw new Error('Invalid submission status');
  if (submission.status === 'complete') {
    if (typeof submission.artifactPath !== 'string' || !submission.artifactPath) throw new Error('artifactPath is required');
  } else if (submission.artifactPath != null && (typeof submission.artifactPath !== 'string' || !submission.artifactPath)) {
    throw new Error('Invalid artifactPath');
  }
  if (submission.status !== 'complete' && (typeof submission.failureReason !== 'string' || !submission.failureReason.trim())) {
    throw new Error('Non-complete submissions require a failureReason');
  }
  if (submission.failureReason != null && typeof submission.failureReason !== 'string') throw new Error('Invalid failureReason');
  if (submission.evidencePath !== null && submission.evidencePath !== undefined && typeof submission.evidencePath !== 'string') throw new Error('Invalid evidencePath');
}

export function expectedRequirementIds(manifest, run) {
  const item = manifest.cases.find(candidate => candidate.id === run.caseId);
  if (!item) throw new Error(`Case is missing from manifest: ${run.caseId}`);
  let spec;
  if (item.inputTrack === 'screenshot-only') {
    if (!item.specPath) throw new Error(`Specification is missing for ${run.caseId}`);
    spec = readJson(resolve(root, item.specPath));
  } else {
    if (!item.freezePath) throw new Error(`Dynamic freeze is missing for ${run.caseId}`);
    const freeze = readJson(resolve(root, item.freezePath));
    spec = readJson(resolve(root, freeze.spec.path));
  }
  if (spec.caseId !== run.caseId || !Array.isArray(spec.requirements) || !spec.requirements.length) {
    throw new Error(`Invalid specification for ${run.caseId}`);
  }
  const ids = spec.requirements.map(requirement => requirement.id);
  if (ids.some(id => typeof id !== 'string' || !id) || new Set(ids).size !== ids.length) {
    throw new Error(`Invalid requirement IDs for ${run.caseId}`);
  }
  return ids;
}

export function assertEvaluationRequirements(manifest, event) {
  const run = requireRun(manifest, event.runId);
  const expected = expectedRequirementIds(manifest, run);
  const actual = event.data?.requirements?.map(requirement => requirement.id);
  if (!Array.isArray(actual) || actual.length !== expected.length ||
      new Set(actual).size !== actual.length || expected.some(id => !actual.includes(id))) {
    throw new Error(`Evaluation requirements must match the frozen specification for ${run.caseId}`);
  }
}

export function verifyStaticReport(manifest, run, data, submissionNumber, base = root) {
  const path = data?.staticReportPath;
  const expectedPrefix = `benchmarks/runs/evaluations/${run.id}/submission-${submissionNumber}/`;
  if (typeof path !== 'string' || path !== `${expectedPrefix}static-report.json` ||
      !/^[a-f0-9]{64}$/.test(data.staticReportSha256 ?? '')) {
    throw new Error('Static evaluation requires a hashed report under benchmarks/runs');
  }
  const absolute = realpathSync(resolve(base, path));
  const runsRoot = realpathSync(resolve(base, 'benchmarks/runs'));
  if (relative(runsRoot, absolute).startsWith('..') || relative(runsRoot, absolute) === '') {
    throw new Error('Static report escaped the run evidence directory');
  }
  if (sha256(absolute) !== data.staticReportSha256) throw new Error('Static report hash mismatch');
  const report = readJson(absolute);
  const item = manifest.cases.find(candidate => candidate.id === run.caseId);
  const spec = readJson(resolve(base, item.specPath));
  const screenshotPath = resolve(dirname(absolute), 'candidate.png');
  if (report.caseId !== run.caseId || report.evidence?.referenceSha256 !== item.sha256 ||
      report.evidence?.specSha256 !== item.specSha256 ||
      report.evidence?.referencePath !== item.localReference ||
      report.evidence?.specPath !== item.specPath ||
      sha256(resolve(base, item.specPath)) !== item.specSha256 ||
      sha256(resolve(base, item.localReference)) !== item.sha256 ||
      report.evidence?.candidateScreenshotSha256 !== sha256(screenshotPath)) {
    throw new Error('Static report does not match the frozen case and candidate screenshot');
  }
  const browserErrors = report.evidence.browserErrors;
  if (!Array.isArray(browserErrors) || browserErrors.some(error => typeof error !== 'string')) {
    throw new Error('Static report has invalid browser diagnostics');
  }
  const recomputed = assessStaticCase(spec,
    PNG.sync.read(readFileSync(resolve(base, item.localReference))),
    PNG.sync.read(readFileSync(screenshotPath)), report.observation, manifest.acceptance);
  const expected = { ...recomputed, errors: [...recomputed.errors, ...browserErrors],
    pass: recomputed.pass && browserErrors.length === 0 };
  delete expected.diff;
  delete expected.overlay;
  for (const key of ['schemaVersion', 'caseId', 'pass', 'exactRgba', 'errors', 'image', 'anchors', 'lines', 'thresholds']) {
    if (JSON.stringify(report[key]) !== JSON.stringify(expected[key])) {
      throw new Error(`Static report ${key} differs from recomputed evidence`);
    }
  }
  if (data.visual !== expected.pass) throw new Error('Static visual result differs from the measured report');
  return expected.pass;
}

export function verifyDynamicReplays(run, data, submissionNumber, base = root, expectedBrowserVersion = null) {
  const replays = data?.dynamicReplays;
  if (!replays || Object.keys(replays).sort().join(',') !== 'desktop,touch') {
    throw new Error('Dynamic pass requires desktop and touch replay evidence');
  }
  for (const [device, dimensions] of Object.entries({ desktop: [1440, 900], touch: [390, 844] })) {
    const entry = replays[device];
    const expectedPath = `benchmarks/runs/evaluations/${run.id}/submission-${submissionNumber}/${device}/replay.json`;
    if (entry?.path !== expectedPath || !/^[a-f0-9]{64}$/.test(entry.sha256 ?? '')) {
      throw new Error(`${device}: replay must have a hash in its run evidence directory`);
    }
    const path = realpathSync(resolve(base, entry.path));
    const runsRoot = realpathSync(resolve(base, 'benchmarks/runs'));
    if (path !== resolve(base, entry.path) || relative(runsRoot, path).startsWith('..')) {
      throw new Error('Dynamic replay escaped or linked outside the run evidence directory');
    }
    if (sha256(path) !== entry.sha256) throw new Error(`${device}: replay hash mismatch`);
    const replay = readJson(path);
    const trace = validateTrace(replay.trace);
    if (expectedBrowserVersion && replay.browserVersion !== expectedBrowserVersion) {
      throw new Error(`${device}: replay browser version differs from the locked version`);
    }
    if (trace.pointerType !== (device === 'desktop' ? 'mouse' : 'touch') ||
        trace.viewport.width !== dimensions[0] || trace.viewport.height !== dimensions[1] ||
        replay.finalObservation?.viewport?.dpr !== 1 ||
        replay.finalObservation?.viewport?.width !== dimensions[0] ||
        replay.finalObservation?.viewport?.height !== dimensions[1] ||
        replay.result?.error || !Array.isArray(replay.result?.events) ||
        replay.result.events.length !== trace.events.length ||
        !Array.isArray(replay.diagnostics) || replay.diagnostics.length) {
      throw new Error(`${device}: replay is incomplete, failed or has the wrong viewport`);
    }
    for (const [index, event] of trace.events.entries()) {
      const actual = replay.result.events[index];
      if (Object.entries(event).some(([key, value]) => actual[key] !== value) ||
          !Number.isFinite(actual.startedMs) || !Number.isFinite(actual.completedMs) ||
          actual.completedMs < actual.startedMs) {
        throw new Error(`${device}: replay event or actual timestamp is invalid`);
      }
    }
    const directory = dirname(path);
    const checkObservation = (observation, label) => {
      if (observation?.viewport?.width !== dimensions[0] ||
          observation.viewport.height !== dimensions[1] || observation.viewport.dpr !== 1 ||
          observation.fontsStatus !== 'loaded' ||
          !Array.isArray(observation.fonts) || observation.fonts.some(font => font.status === 'error') ||
          !Array.isArray(observation.failedImages) || observation.failedImages.length ||
          !Array.isArray(observation.pendingImages) || observation.pendingImages.length ||
          !Number.isFinite(observation.horizontalOverflowCssPx) ||
          (device === 'touch' && observation.horizontalOverflowCssPx > 0)) {
        throw new Error(`${device}: ${label} has failed assets, overflow or an invalid viewport`);
      }
    };
    checkObservation(replay.finalObservation, 'final observation');
    const evidenceFile = name => {
      const expected = resolve(directory, name);
      if (realpathSync(expected) !== expected) throw new Error(`${device}: linked evidence file: ${name}`);
      return expected;
    };
    const recording = evidenceFile('recording.webm');
    if (replay.evidence?.recordingSha256 !== sha256(recording)) throw new Error(`${device}: recording hash mismatch`);
    const probe = spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height,nb_read_frames:format=duration', '-of', 'json', recording],
    { encoding: 'utf8', timeout: 30000, maxBuffer: 1024 * 1024 });
    if (probe.error || probe.status !== 0) throw new Error(`${device}: recording cannot be decoded`);
    let video;
    try { video = JSON.parse(probe.stdout); }
    catch { throw new Error(`${device}: recording has invalid probe data`); }
    const stream = video.streams?.[0];
    const durationMs = Number(video.format?.duration) * 1000;
    const lastEventMs = replay.result.events.at(-1).completedMs;
    if (stream?.width !== dimensions[0] || stream.height !== dimensions[1] || Number(stream.nb_read_frames) < 2 ||
        !Number.isFinite(durationMs) || durationMs + 100 < lastEventMs) {
      throw new Error(`${device}: recording has invalid dimensions, frames or duration`);
    }
    const captures = trace.events.filter(event => event.type === 'capture');
    if (!captures.length || Object.keys(replay.evidence?.captures ?? {}).length !== captures.length) {
      throw new Error(`${device}: replay captures are missing`);
    }
    for (const event of captures) {
      const files = replay.evidence.captures[event.label];
      const imagePath = evidenceFile(`${event.label}.png`);
      const observationPath = evidenceFile(`${event.label}.json`);
      if (files?.imageSha256 !== sha256(imagePath) ||
          files?.observationSha256 !== sha256(observationPath)) {
        throw new Error(`${device}: capture hash mismatch for ${event.label}`);
      }
      checkObservation(readJson(observationPath).observation, `capture ${event.label}`);
      const image = PNG.sync.read(readFileSync(imagePath));
      if (image.width !== dimensions[0] || image.height !== dimensions[1]) {
        throw new Error(`${device}: capture has wrong dimensions`);
      }
    }
  }
}

export function applyEvent(records, manifest, event) {
  const run = requireRun(manifest, event.runId);
  const entry = records.runs[run.id] ?? { submissions: [], infrastructureRetries: [], review: null, evaluations: [] };
  const at = event.at ?? new Date().toISOString();
  if (event.type === 'submission') {
    assertSubmission(event.data);
    if (entry.submissions.length >= run.maxCorrections + 1) throw new Error('Correction limit reached');
    const totalSeconds = entry.submissions.reduce((sum, item) => sum + item.elapsedSeconds, 0) + event.data.elapsedSeconds;
    if (totalSeconds > run.budgetMinutes * 60 && event.data.status !== 'timeout') throw new Error('Budget exceeded; record a timeout');
    entry.submissions.push({ ...event.data, number: entry.submissions.length, at });
    entry.review = null;
  } else if (event.type === 'infrastructure-retry') {
    if (entry.infrastructureRetries.length >= run.maxInfrastructureRetries) throw new Error('Infrastructure retry limit reached');
    if (typeof event.reason !== 'string' || !event.reason) throw new Error('Retry reason is required');
    entry.infrastructureRetries.push({ at, reason: event.reason, logPath: event.logPath ?? null });
  } else if (event.type === 'evaluation') {
    if (!entry.submissions.length) throw new Error('A submission is required before evaluation');
    const data = event.data;
    if (!data || !Array.isArray(data.requirements) || !data.requirements.length) throw new Error('Nonempty requirements required');
    if (!data.requirements.every(item => typeof item.id === 'string' && [true, false, null].includes(item.pass))) throw new Error('Invalid requirements');
    for (const key of ['visual', 'functional', 'dynamic']) {
      if (![true, false, null].includes(data[key])) throw new Error(`Invalid ${key} result`);
    }
    const submissionNumber = event.submissionNumber ?? entry.submissions.length - 1;
    if (!Number.isInteger(submissionNumber) || submissionNumber < 0 || submissionNumber >= entry.submissions.length) throw new Error('Invalid submission number');
    entry.evaluations ??= [];
    if (entry.evaluations.some(item => item.submissionNumber === submissionNumber)) throw new Error('Evaluation already recorded for this submission');
    entry.evaluations.push({ ...data, submissionNumber, at });
  } else if (event.type === 'review') {
    if (!entry.submissions.length) throw new Error('A submission is required before review');
    const data = event.data;
    if (!data || ![true, false, null].includes(data.accept)) throw new Error('accept must be true, false, or null');
    for (const key of ['visualScore', 'completenessScore', 'motionScore']) {
      if (data[key] !== null && data[key] !== undefined && (!Number.isInteger(data[key]) || data[key] < 0 || data[key] > 100)) throw new Error(`${key} must be 0-100 or null`);
    }
    entry.review = { submissionNumber: entry.submissions.length - 1, at, accept: data.accept, visualScore: data.visualScore ?? null, completenessScore: data.completenessScore ?? null, motionScore: data.motionScore ?? null, comment: String(data.comment ?? '') };
  } else {
    throw new Error(`Unknown event type: ${event.type}`);
  }
  records.runs[run.id] = entry;
  return records;
}

export function recordEvent(manifest, event, path = recordsPath) {
  if (event.type !== 'review' && manifest.status !== 'frozen') throw new Error('Formal runs require a frozen manifest');
  const run = requireRun(manifest, event.runId);
  if (event.type !== 'review' && !manifest.frozenBatches?.includes(run.batch)) {
    throw new Error(`Batch ${run.batch} inputs have not been frozen`);
  }
  const records = loadRecords(path);
  if (event.type === 'evaluation') {
    assertEvaluationRequirements(manifest, event);
    if (run.inputTrack === 'screenshot-only') {
      const submissionNumber = event.submissionNumber ?? records.runs[run.id]?.submissions.length - 1;
      verifyStaticReport(manifest, run, event.data, submissionNumber);
    } else if (event.data?.dynamic === true) {
      const submissionNumber = event.submissionNumber ?? records.runs[run.id]?.submissions.length - 1;
      verifyDynamicReplays(run, event.data, submissionNumber, root, manifest.environment.browserVersion);
    }
  }
  applyEvent(records, manifest, event);
  save(path, records);
  return records.runs[event.runId];
}

export function outcome(run, entry) {
  if (!entry?.submissions?.length) return { status: 'not-started', success: null, completion: null, pendingReview: true, corrections: 0, infrastructureRetries: entry?.infrastructureRetries?.length ?? 0, elapsedSeconds: null, scores: null, failureReason: null, artifactPath: null, evidencePath: null };
  const latest = entry.submissions.at(-1);
  const evaluated = entry.evaluations?.find(item => item.submissionNumber === entry.submissions.length - 1) ?? null;
  const review = entry.review?.submissionNumber === entry.submissions.length - 1 ? entry.review : null;
  const completion = evaluated ? evaluated.requirements.filter(item => item.pass === true).length / evaluated.requirements.length : null;
  const strictPass = evaluated && evaluated.visual === true && evaluated.functional === true &&
    (run.inputTrack === 'screenshot-only' || evaluated.dynamic === true) && evaluated.requirements.every(item => item.pass === true);
  const success = strictPass && review?.accept === true && latest.status === 'complete' ? true :
    (latest.status !== 'complete' || evaluated?.visual === false || evaluated?.functional === false ||
      (run.inputTrack !== 'screenshot-only' && evaluated?.dynamic === false) ||
      evaluated?.requirements.some(item => item.pass === false) || review?.accept === false) ? false : null;
  return {
    status: latest.status, success, completion, corrections: entry.submissions.length - 1,
    infrastructureRetries: entry.infrastructureRetries.length, pendingReview: review?.accept == null,
    elapsedSeconds: entry.submissions.reduce((sum, item) => sum + item.elapsedSeconds, 0),
    scores: review ? { visual: review.visualScore, completeness: review.completenessScore, motion: review.motionScore } : null,
    failureReason: latest.failureReason ?? null, artifactPath: latest.artifactPath ?? null,
    evidencePath: latest.evidencePath ?? null
  };
}

function aggregate(details) {
  const assessed = details.filter(item => item.completion !== null);
  const started = details.filter(item => item.elapsedSeconds !== null);
  const average = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
  const scores = Object.fromEntries(['visual', 'completeness', 'motion'].map(key => {
    const values = details.map(item => item.scores?.[key]).filter(Number.isFinite);
    return [key, { average: average(values), rated: values.length }];
  }));
  const resolved = details.every(item => item.success !== null && !item.pendingReview);
  return {
    planned: details.length,
    success: details.filter(item => item.success === true).length,
    failed: details.filter(item => item.success === false).length,
    pending: details.filter(item => item.success === null).length,
    incomplete: details.filter(item => item.status === 'incomplete').length,
    timeout: details.filter(item => item.status === 'timeout').length,
    infrastructureErrors: details.filter(item => item.status === 'infrastructure-error').length,
    pendingReview: details.filter(item => item.pendingReview).length,
    completion: { average: average(assessed.map(item => item.completion)), assessed: assessed.length, pending: details.length - assessed.length },
    elapsedSeconds: { total: started.reduce((sum, item) => sum + item.elapsedSeconds, 0), average: average(started.map(item => item.elapsedSeconds)), started: started.length },
    scores,
    successRate: resolved && details.length ? details.filter(item => item.success === true).length / details.length : null
  };
}

export function summarize(manifest, records) {
  const details = manifest.runs.map(run => ({ ...run, ...outcome(run, records.runs[run.id]) }));
  const byGroup = Object.fromEntries(manifest.groups.map(group => {
    const primary = details.filter(item => item.groupId === group.id && item.repeat === 1);
    return [group.id, aggregate(primary)];
  }));
  const byBatch = Object.fromEntries([...new Set(details.map(item => item.batch))].map(batch => [batch,
    Object.fromEntries(manifest.groups.map(group => [group.id,
      aggregate(details.filter(item => item.batch === batch && item.groupId === group.id && item.repeat === 1))]))
  ]));
  const secondRuns = details.filter(item => item.groupId === 'C' && item.repeat === 2);
  const repeatStability = secondRuns.map(second => {
    const first = details.find(item => item.caseId === second.caseId && item.groupId === second.groupId && item.repeat === 1);
    return {
      caseId: second.caseId, firstRunId: first.id, secondRunId: second.id,
      firstSuccess: first.success, secondSuccess: second.success,
      bothSuccessful: first.success === true && second.success === true ? true :
        first.success === false || second.success === false ? false : null
    };
  });
  return {
    details, byGroup, byBatch, secondRuns: aggregate(secondRuns), repeatStability,
    batchOneSuccessRateAvailable: details.filter(item => item.batch === 1).every(item => item.success !== null && !item.pendingReview),
    finalSuccessRateAvailable: details.every(item => item.success !== null && !item.pendingReview)
  };
}
