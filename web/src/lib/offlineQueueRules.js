export async function sendOwnedQueue(reports, ownerId, sendReport) {
  const outcomes = []
  for (const report of reports) {
    if (report.ownerId !== ownerId || report.status === 'rejected') continue
    const result = await sendReport(report)
    outcomes.push({ clientUuid: report.clientUuid, result })
    if (result?.status === 'needsLogin') break
  }
  return outcomes
}
