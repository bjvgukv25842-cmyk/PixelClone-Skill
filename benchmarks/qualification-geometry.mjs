export function cutLineCoordinates({ viewport, scissors, topCover, direction = 'left-to-right' }) {
  if (!['left-to-right', 'right-to-left'].includes(direction)) {
    throw new Error('Invalid cut direction');
  }
  const values = [viewport?.width, viewport?.height, scissors?.x, scissors?.width, topCover?.y, topCover?.height];
  if (values.some(value => !Number.isFinite(value)) || viewport.width <= 0 ||
      scissors.width <= 0 || topCover.height <= 0) {
    throw new Error('Cut gesture needs valid rendered geometry');
  }
  const touchViewport = viewport.width <= 600;
  const scissorsX = Math.round(scissors.x + scissors.width * 0.4);
  const leftStart = touchViewport ? Math.round(viewport.width * 0.05) : scissorsX;
  const rightStart = touchViewport ? viewport.width - 4 : Math.round(viewport.width * 0.94);
  const lineY = Math.round(topCover.y + topCover.height) - (touchViewport ? 1 : 2);
  const start = direction === 'left-to-right' ? leftStart : rightStart;
  const end = direction === 'left-to-right' ? rightStart : leftStart;
  return { from: { x: start, y: lineY }, to: { x: end, y: lineY } };
}
