import assert from 'node:assert/strict'
import test from 'node:test'
import { sendOwnedQueue } from '../web/src/lib/offlineQueueRules.js'

test('queued reports are dispatched only for the matching owner', async () => {
  const sent = []
  const reports = [
    { clientUuid: 'owner-a-report', ownerId: 1, status: 'queued' },
    { clientUuid: 'owner-b-report', ownerId: 2, status: 'queued' },
  ]

  const outcomes = await sendOwnedQueue(reports, 1, async (report) => {
    sent.push(report.clientUuid)
    return { status: 'sent' }
  })

  assert.deepEqual(sent, ['owner-a-report'])
  assert.deepEqual(outcomes.map(({ clientUuid }) => clientUuid), ['owner-a-report'])
})

test('rejected queued reports are not retried automatically', async () => {
  let sendCount = 0
  const outcomes = await sendOwnedQueue(
    [{ clientUuid: 'rejected-report', ownerId: 1, status: 'rejected' }],
    1,
    async () => {
      sendCount += 1
      return { status: 'sent' }
    }
  )

  assert.equal(sendCount, 0)
  assert.deepEqual(outcomes, [])
})
