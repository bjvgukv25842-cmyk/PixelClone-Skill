import test from 'node:test';
import assert from 'node:assert/strict';
import { cutLineCoordinates } from './qualification-geometry.mjs';

test('cut gesture follows the rendered scissor and cover boundary on desktop and touch', () => {
  assert.deepEqual(cutLineCoordinates({
    viewport: { width: 1440, height: 900 },
    scissors: { x: 100.8, y: 507.875, width: 36, height: 28.125 },
    topCover: { x: 0, y: 0, width: 1440, height: 540 },
    direction: 'left-to-right'
  }), { from: { x: 115, y: 538 }, to: { x: 1354, y: 538 } });

  assert.deepEqual(cutLineCoordinates({
    viewport: { width: 390, height: 844 },
    scissors: { x: 0, y: 481.09, width: 27.296875, height: 21.3125 },
    topCover: { x: 0, y: 0, width: 390, height: 506.390625 },
    direction: 'left-to-right'
  }), { from: { x: 20, y: 505 }, to: { x: 386, y: 505 } });
});

test('default touch cut follows the page rightward arrow', () => {
  assert.deepEqual(cutLineCoordinates({
    viewport: { width: 390, height: 844 },
    scissors: { x: 0, y: 481.09, width: 27.296875, height: 21.3125 },
    topCover: { x: 0, y: 0, width: 390, height: 506.390625 }
  }), { from: { x: 20, y: 505 }, to: { x: 386, y: 505 } });
});

test('cut gesture follows the configured reverse direction', () => {
  assert.deepEqual(cutLineCoordinates({
    viewport: { width: 1440, height: 900 },
    scissors: { x: 100.8, y: 507.875, width: 36, height: 28.125 },
    topCover: { x: 0, y: 0, width: 1440, height: 540 },
    direction: 'right-to-left'
  }), { from: { x: 1354, y: 538 }, to: { x: 115, y: 538 } });
});

test('cut gesture rejects missing geometry and unknown directions', () => {
  assert.throws(() => cutLineCoordinates({ direction: 'diagonal' }), /direction/);
});
