import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import { compareImages } from '../toolkit/compare.mjs';

const threshold = 0.1;
const maximumDifferenceFraction = 0.01;

export function compareQualificationRepeats(directory, { diagnostic = false } = {}) {
  const repeats = [1, 2, 3].map(number => {
    const path = resolve(directory, `repeat-${number}`, 'qualification.json');
    const record = JSON.parse(readFileSync(path, 'utf8'));
    const eventFailure = record.events?.find(event => ['page-error', 'resource-failure', 'resource-http-error'].includes(event.type));
    const failure = record.failure ?? (eventFailure ? `${eventFailure.type} in capture events` : null);
    if (!diagnostic && (failure || record.status !== 'captured-unreviewed')) {
      throw new Error(`Repeat ${number} did not complete: ${failure ?? record.status}`);
    }
    return { number, record, failure, directory: resolve(directory, `repeat-${number}`) };
  });
  const snapshots = repeats.map(({ record }) => record.events.filter(event => event.type === 'snapshot'));
  const labels = snapshots[0].map(event => event.label);
  if (repeats.some((_, index) => index > 0 && labels.join('\0') !== snapshots[index].map(event => event.label).join('\0'))) {
    throw new Error('Repeat snapshot labels differ');
  }
  const failures = repeats.filter(({ record, failure }) => failure || record.status !== 'captured-unreviewed')
    .map(({ number, record, failure }) => ({ repeat: number, reason: failure ?? record.status }));
  return {
    schemaVersion: 1,
    directory,
    settings: { threshold, maximumDifferenceFraction, includeAA: false, diagnostic },
    eligibleForQualification: failures.length === 0,
    failures,
    frames: labels.map((label, index) => {
      const images = repeats.map(({ directory: repeatDirectory }, repeatIndex) =>
        PNG.sync.read(readFileSync(resolve(repeatDirectory, snapshots[repeatIndex][index].file))));
      const pairwiseDifferenceFractions = [[0, 1], [0, 2], [1, 2]].map(([a, b]) =>
        compareImages(images[a], images[b], { threshold }).page.ratio);
      const events = snapshots.map(items => items[index]);
      const times = events.map(event => event.atMs ?? event.elapsedMs ?? null);
      const scrollY = events.map(event => event.observation?.scroll?.y ?? event.observed?.scroll?.y ?? null);
      const maximumPairwiseDifferenceFraction = Math.max(...pairwiseDifferenceFractions);
      const imageRepeatable = maximumPairwiseDifferenceFraction <= maximumDifferenceFraction;
      return {
        label,
        pairwiseDifferenceFractions,
        maximumPairwiseDifferenceFraction,
        imageRepeatable,
        stableForStrictVisualComparison: failures.length === 0 && imageRepeatable,
        captureTimeMs: times,
        captureTimeSpreadMs: times.every(Number.isFinite) ? Math.max(...times) - Math.min(...times) : null,
        scrollY
      };
    })
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [directory, option] = process.argv.slice(2);
  if (!directory || (option && option !== '--diagnostic')) {
    throw new Error('Usage: node benchmarks/qualification-compare.mjs REPEAT_PARENT_DIRECTORY [--diagnostic]');
  }
  console.log(JSON.stringify(compareQualificationRepeats(resolve(directory), { diagnostic: option === '--diagnostic' }), null, 2));
}
