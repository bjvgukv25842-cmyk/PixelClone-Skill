export function assertLocalCandidateUrl(url) {
  const parsed = new URL(url);
  if (!['http:', 'https:'].includes(parsed.protocol) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) {
    throw new Error('Evaluation requires a local candidate URL');
  }
  return parsed;
}

export function isCandidateRequestAllowed(candidateUrl, requestUrl) {
  try {
    return new URL(requestUrl).origin === new URL(candidateUrl).origin;
  } catch {
    return false;
  }
}
