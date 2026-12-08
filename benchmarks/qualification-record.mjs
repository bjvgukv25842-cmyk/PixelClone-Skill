export function captureFailure(failure, events, diagnostics = [], assetCollection = null) {
  if (failure) return failure;
  if (assetCollection && (assetCollection.completed !== true ||
      assetCollection.excluded.length || assetCollection.auditFailures.length)) {
    return 'Reference asset collection incomplete or failed input audit';
  }
  const count = [...events, ...diagnostics].filter(event =>
    ['page-error', 'resource-failure', 'resource-http-error'].includes(event.type)).length;
  return count ? `${count} page or resource failures during capture` : null;
}
