export function publicId(manifest, run) {
  const caseNumber = manifest.cases.findIndex(item => item.id === run.caseId) + 1;
  const groupNumber = manifest.groups.findIndex(item => item.id === run.groupId) + 1;
  if (!caseNumber || !groupNumber) throw new Error('Run is missing from manifest');
  return `${String(caseNumber).padStart(2, '0')}-${String(groupNumber).padStart(2, '0')}-${run.repeat}`;
}

export function internalRun(manifest, id) {
  return manifest.runs.find(run => publicId(manifest, run) === id) ?? null;
}

export function publicFeedback(manifest, records) {
  return {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    feedback: manifest.runs.filter(run => records.runs[run.id]?.review).map(run => ({
      id: publicId(manifest, run),
      caseId: run.caseId,
      label: manifest.groups.find(group => group.id === run.groupId).reviewLabel,
      repeat: run.repeat,
      review: records.runs[run.id].review
    }))
  };
}
