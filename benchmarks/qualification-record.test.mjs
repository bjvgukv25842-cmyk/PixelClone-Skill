import test from 'node:test';
import assert from 'node:assert/strict';
import { captureFailure, classifyReferenceRequestFailure } from './qualification-record.mjs';

test('only cancelled requests to the verified local original media are diagnostic', () => {
  const url = 'https://example.test/video.mp4';
  assert.equal(classifyReferenceRequestFailure({
    url, resourceType: 'media', range: 'bytes=0-1023', error: 'net::ERR_ABORTED'
  }, url), 'local-original-media-range-cancelled');
  assert.equal(classifyReferenceRequestFailure({
    url, resourceType: 'media', error: 'net::ERR_ABORTED'
  }, url), 'resource-failure');
  assert.equal(classifyReferenceRequestFailure({
    url: 'https://other.test/video.mp4', resourceType: 'media', error: 'net::ERR_ABORTED'
  }, url), 'resource-failure');
  assert.equal(classifyReferenceRequestFailure({
    url, resourceType: 'media', error: 'net::ERR_CONNECTION_RESET'
  }, url), 'resource-failure');
  assert.equal(classifyReferenceRequestFailure({
    url, resourceType: 'script', error: 'net::ERR_ABORTED'
  }, url), 'resource-failure');
  assert.equal(classifyReferenceRequestFailure({
    url, resourceType: 'media', error: 'net::ERR_ABORTED'
  }, null), 'resource-failure');
});

test('cancelled ranges for every verified local original media asset are diagnostic', () => {
  const urls = ['https://example.test/first.mp4', 'https://example.test/second.mp4'];
  for (const url of urls) {
    assert.equal(classifyReferenceRequestFailure({
      url, resourceType: 'media', range: 'bytes=0-', error: 'net::ERR_ABORTED'
    }, urls), 'local-original-media-range-cancelled');
  }
});

test('a failed required cut gesture disqualifies the reference capture', () => {
  const failure = captureFailure(null, [
    { type: 'action', name: 'cut-along-line', result: 'failed', error: 'drag timed out' }
  ]);
  assert.match(failure, /cut-along-line/);
});

test('late page and resource errors disqualify a completed reference capture', () => {
  assert.equal(captureFailure(null, [{ type: 'snapshot' }]), null);
  assert.equal(captureFailure(null, [{ type: 'snapshot' }, { type: 'resource-failure' }]),
    '1 page or resource failures during capture');
  assert.equal(captureFailure(null, [], [{ type: 'resource-http-error', status: 404 }]),
    '1 page or resource failures during capture');
  assert.equal(captureFailure('Missing interaction', [{ type: 'page-error' }]), 'Missing interaction');
});

test('incomplete or rejected assets disqualify otherwise successful reference captures', () => {
  const complete = { completed: true, excluded: [], auditFailures: [] };
  assert.equal(captureFailure(null, [], [], complete), null);
  for (const result of [
    { ...complete, completed: false },
    { ...complete, excluded: [{ reason: 'partial response' }] },
    { ...complete, auditFailures: ['shader field'] }
  ]) {
    assert.equal(captureFailure(null, [], [], result),
      'Reference asset collection incomplete or failed input audit');
  }
});
