export function classifyReferenceRequestFailure(request, localOriginalMediaUrl) {
  const range = typeof request.range === 'string' ? request.range : '';
  const isSingleByteRange = /^bytes=(?:\d+-\d*|-\d+)$/.test(range);
  const localOriginalMediaUrls = typeof localOriginalMediaUrl === 'string'
    ? [localOriginalMediaUrl]
    : Array.isArray(localOriginalMediaUrl) ? localOriginalMediaUrl : [];
  return localOriginalMediaUrls.includes(request.url) &&
    request.resourceType === 'media' && request.error === 'net::ERR_ABORTED' && isSingleByteRange
    ? 'local-original-media-range-cancelled'
    : 'resource-failure';
}

export function captureFailure(failure, events, diagnostics = [], assetCollection = null) {
  if (failure) return failure;
  const failedCutGesture = events.some(event =>
    event.type === 'action' && event.name === 'cut-along-line' && event.result === 'failed');
  if (failedCutGesture) return 'Required cut-along-line action failed';
  if (assetCollection && (assetCollection.completed !== true ||
      assetCollection.excluded.length || assetCollection.auditFailures.length)) {
    return 'Reference asset collection incomplete or failed input audit';
  }
  const count = [...events, ...diagnostics].filter(event =>
    ['page-error', 'resource-failure', 'resource-http-error'].includes(event.type)).length;
  return count ? `${count} page or resource failures during capture` : null;
}
