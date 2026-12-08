import { createServer } from 'node:http';
import { readFileSync, existsSync, createReadStream } from 'node:fs';
import { resolve, extname } from 'node:path';
import { readJson, root } from './experiment.mjs';
import { loadRecords, recordEvent, summarize } from './records.mjs';
import { publicId, internalRun, publicFeedback } from './review-public.mjs';

const port = Number(process.env.PIXELCLONE_REVIEW_PORT || 8765);
const recordsFile = process.env.PIXELCLONE_REVIEW_RECORDS_PATH || undefined;
const reviewRecords = () => loadRecords(recordsFile);
const manifestPath = resolve(root, 'benchmarks/experiment.manifest.json');
const secondManifestPath = resolve(root, 'benchmarks/experiment.batch2.manifest.json');
const pagePath = resolve(root, 'benchmarks/review/index.html');
const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4', '.webm': 'video/webm' };

function send(response, status, value, type = 'application/json; charset=utf-8') {
  response.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  response.end(typeof value === 'string' ? value : JSON.stringify(value));
}

function manifest() {
  if (!existsSync(manifestPath)) throw new Error('Prepare the experiment manifest first');
  return readJson(existsSync(secondManifestPath) ? secondManifestPath : manifestPath);
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://127.0.0.1:${port}`);
    if (request.method === 'GET' && url.pathname === '/') {
      return send(response, 200, readFileSync(pagePath, 'utf8'), 'text/html; charset=utf-8');
    }
    if (request.method === 'GET' && url.pathname === '/api/data') {
      const current = manifest();
      const records = reviewRecords();
      const report = summarize(current, records);
      const groups = Object.fromEntries(current.groups.map(group => [group.id, group.reviewLabel]));
      const runs = report.details.map(run => ({
        id: publicId(current, run), caseId: run.caseId, batch: run.batch, label: groups[run.groupId], repeat: run.repeat,
        status: run.status, success: run.success, completion: run.completion,
        corrections: run.corrections, infrastructureRetries: run.infrastructureRetries,
        review: records.runs[run.id]?.review ?? null,
        reference: current.cases.find(item => item.id === run.caseId)?.localReference ? `/api/file?run=${publicId(current, run)}&kind=reference` : null,
        artifact: records.runs[run.id]?.submissions?.at(-1)?.artifactPath ? `/api/file?run=${publicId(current, run)}&kind=artifact` : null,
        artifactType: extname(records.runs[run.id]?.submissions?.at(-1)?.artifactPath ?? '').toLowerCase()
      }));
      return send(response, 200, { title: current.status, runs, batchOne: runs.filter(run => run.batch === 1).length, summaryAvailable: report.finalSuccessRateAvailable });
    }
    if (request.method === 'GET' && url.pathname === '/api/export') {
      response.setHeader('content-disposition', 'attachment; filename="pixelclone-review-backup.json"');
      return send(response, 200, publicFeedback(manifest(), reviewRecords()));
    }
    if (request.method === 'GET' && url.pathname === '/api/reveal') {
      const current = manifest();
      const records = reviewRecords();
      const first = current.runs.filter(run => run.batch === 1);
      if (!first.every(run => records.runs[run.id]?.review?.accept != null)) return send(response, 409, { error: 'Complete feedback for all first-batch runs before revealing groups' });
      return send(response, 200, current.groups.map(group => ({ label: group.reviewLabel, group: group.id, skill: group.skill })));
    }
    if (request.method === 'GET' && url.pathname === '/api/file') {
      const current = manifest();
      const run = internalRun(current, url.searchParams.get('run'));
      if (!run) return send(response, 404, { error: 'Media not found' });
      const kind = url.searchParams.get('kind');
      const requested = kind === 'reference' ? current.cases.find(item => item.id === run.caseId)?.localReference :
        kind === 'artifact' ? reviewRecords().runs[run.id]?.submissions?.at(-1)?.artifactPath : null;
      if (!requested) return send(response, 404, { error: 'Media not found' });
      const file = resolve(root, requested);
      const allowed = file.startsWith(resolve(root, 'benchmarks/references') + '/') || file.startsWith(resolve(root, 'benchmarks/runs') + '/');
      if (!allowed || !mime[extname(file).toLowerCase()] || !existsSync(file)) return send(response, 404, { error: 'Media not found' });
      response.writeHead(200, { 'content-type': mime[extname(file).toLowerCase()], 'cache-control': 'no-store' });
      createReadStream(file).pipe(response);
      return;
    }
    if (request.method === 'POST' && url.pathname === '/api/review') {
      const origin = request.headers.origin;
      if (origin && new URL(origin).host !== request.headers.host) return send(response, 403, { error: 'Cross-origin request rejected' });
      const chunks = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > 100_000) return send(response, 413, { error: 'Feedback too large' });
        chunks.push(chunk);
      }
      const { runId: publicRunId, ...data } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const current = manifest();
      const run = internalRun(current, publicRunId);
      if (!run) return send(response, 404, { error: 'Run not found' });
      const result = recordEvent(current, { runId: run.id, type: 'review', data }, recordsFile);
      return send(response, 200, { saved: true, review: result.review });
    }
    return send(response, 404, { error: 'Not found' });
  } catch (error) {
    return send(response, 400, { error: error.message });
  }
});

server.listen(port, '127.0.0.1', () => console.log(`Review page: http://127.0.0.1:${port}/`));
