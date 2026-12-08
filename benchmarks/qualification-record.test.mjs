import test from 'node:test';
import assert from 'node:assert/strict';
import { captureFailure } from './qualification-record.mjs';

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
