export function formalExecutionReadiness() {
  return {
    ready: false,
    reasons: [
      'formal model traffic has no verified network allowlist',
      'independent model credentials and a real request have not been verified',
      'the current host does not isolate the process view exposed through /proc'
    ]
  };
}
