import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import express from 'express'
import bcrypt from 'bcryptjs'
import app from '../server/app.js'
import pool from '../server/db.js'
import { signAccessToken } from '../server/middleware/auth.js'
import { assertDevDatabase } from '../scripts/assert-dev-db.js'
import { UPLOAD_FOLDER } from '../server/cloudinary.js'

const runId = crypto.randomBytes(4).toString('hex')
const ownerEmail = `test-myrep-owner-${runId}@example.test`
const otherEmail = `test-myrep-other-${runId}@example.test`
const agentEmail = `test-myrep-agent-${runId}@example.test`
const strongPassword = `MyRepTest!${runId}99`

let server
let baseUrl
let dbVerified = false

let arr // { id, lat, lng }
let categoryId
let ownerUser
let otherUser
let agentUser
let ownerToken
let otherToken
let unapprovedPhotoUrl

const createdReportIds = []

async function insertReport({
  userId,
  status = 'new',
  description = null,
  photoUrl = null,
  photoApproved = false,
  createdAt = new Date().toISOString(),
  staffHistoryNote = null,
}) {
  const res = await pool.query(
    `INSERT INTO reports (
       client_uuid,
       user_id,
       category_id,
       arrondissement_id,
       description,
       photo_url,
       photo_approved,
       status,
       geom,
       created_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, ST_SetSRID(ST_MakePoint($9, $10), 4326), $11)
     RETURNING id`,
    [
      crypto.randomUUID(),
      userId,
      categoryId,
      arr.id,
      description,
      photoUrl,
      photoApproved,
      status,
      arr.lng,
      arr.lat,
      createdAt,
    ]
  )
  const reportId = res.rows[0].id
  createdReportIds.push(reportId)

  await pool.query(
    `INSERT INTO report_history (report_id, actor_id, old_status, new_status, note, at)
     VALUES ($1, $2, NULL, 'new', 'Signalement créé', $3)`,
    [reportId, userId, createdAt]
  )

  if (staffHistoryNote) {
    await pool.query(
      `INSERT INTO report_history (report_id, actor_id, old_status, new_status, note, at)
       VALUES ($1, $2, 'new', $3, $4, $5::timestamptz + interval '1 hour')`,
      [reportId, agentUser.id, status, staffHistoryNote, createdAt]
    )
  }

  return reportId
}

before(async () => {
  await assertDevDatabase(pool)
  dbVerified = true

  const cloudName = (process.env.CLOUDINARY_CLOUD_NAME || 'testcloud').trim()
  unapprovedPhotoUrl = `https://res.cloudinary.com/${cloudName}/image/upload/v1734840200/${UPLOAD_FOLDER}/myrep-${runId}.jpg`

  const arrRes = await pool.query(`
    SELECT
      id,
      ST_Y(ST_PointOnSurface(geom))::float AS lat,
      ST_X(ST_PointOnSurface(geom))::float AS lng
    FROM arrondissements
    ORDER BY id ASC
    OFFSET 4
    LIMIT 1
  `)
  assert.equal(arrRes.rows.length, 1, 'expected a seeded arrondissement')
  arr = arrRes.rows[0]

  const catRes = await pool.query('SELECT id FROM categories ORDER BY id ASC LIMIT 1')
  assert.equal(catRes.rows.length, 1, 'expected a seeded category')
  categoryId = catRes.rows[0].id

  const hash = await bcrypt.hash(strongPassword, 10)
  const insertUser = async (email, role, arrId = null) => {
    const res = await pool.query(
      `INSERT INTO users (email, password_hash, role, arrondissement_id)
       VALUES ($1, $2, $3, $4)
       RETURNING id, email, role, arrondissement_id`,
      [email, hash, role, arrId]
    )
    return res.rows[0]
  }

  ownerUser = await insertUser(ownerEmail, 'citizen', null)
  otherUser = await insertUser(otherEmail, 'citizen', null)
  agentUser = await insertUser(agentEmail, 'agent', arr.id)

  ownerToken = signAccessToken(ownerUser)
  otherToken = signAccessToken(otherUser)

  const testApp = express()
  testApp.set('trust proxy', 1)
  testApp.use(app)

  await new Promise((resolve) => {
    server = testApp.listen(0, () => {
      const addr = server.address()
      baseUrl = `http://127.0.0.1:${addr.port}`
      resolve()
    })
  })
})

after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve))
  }
  if (dbVerified) {
    if (createdReportIds.length > 0) {
      await pool.query('DELETE FROM reports WHERE id = ANY($1::uuid[])', [createdReportIds])
    }
    await pool.query('DELETE FROM users WHERE email = ANY($1::text[])', [
      [ownerEmail, otherEmail, agentEmail],
    ])
  }
  await pool.end()
})

describe('Citizen report tracking (/api/me/reports)', () => {
  let oldestResolvedId
  let middleNewId
  let newestAckId
  let inProgressId
  let rejectedId
  let duplicateId
  let otherUserResolvedId

  before(async () => {
    oldestResolvedId = await insertReport({
      userId: ownerUser.id,
      status: 'resolved',
      description: `OWNER_RESOLVED_${runId}`,
      photoUrl: unapprovedPhotoUrl,
      photoApproved: false,
      createdAt: '2025-02-01T10:00:00Z',
      staffHistoryNote: 'Intervention terminée par l’équipe',
    })

    middleNewId = await insertReport({
      userId: ownerUser.id,
      status: 'new',
      description: `OWNER_NEW_${runId}`,
      createdAt: '2025-02-02T10:00:00Z',
    })

    newestAckId = await insertReport({
      userId: ownerUser.id,
      status: 'acknowledged',
      description: `OWNER_ACK_${runId}`,
      createdAt: '2025-02-06T10:00:00Z',
    })

    inProgressId = await insertReport({
      userId: ownerUser.id,
      status: 'in_progress',
      description: `OWNER_PROG_${runId}`,
      createdAt: '2025-02-05T10:00:00Z',
    })

    rejectedId = await insertReport({
      userId: ownerUser.id,
      status: 'rejected',
      description: `OWNER_REJ_${runId}`,
      createdAt: '2025-02-04T10:00:00Z',
    })

    duplicateId = await insertReport({
      userId: ownerUser.id,
      status: 'duplicate',
      description: `OWNER_DUP_${runId}`,
      createdAt: '2025-02-03T10:00:00Z',
    })

    otherUserResolvedId = await insertReport({
      userId: otherUser.id,
      status: 'resolved',
      description: `OTHER_RESOLVED_${runId}`,
      createdAt: '2025-02-07T10:00:00Z',
    })
  })

  it('returns 401 when unauthenticated on all /api/me/reports endpoints', async () => {
    const endpoints = [
      { method: 'GET', url: '/api/me/reports' },
      { method: 'GET', url: `/api/me/reports/${oldestResolvedId}` },
      {
        method: 'POST',
        url: `/api/me/reports/${oldestResolvedId}/reopen`,
        body: { note: 'Still broken' },
      },
    ]

    for (const ep of endpoints) {
      const res = await fetch(`${baseUrl}${ep.url}`, {
        method: ep.method,
        headers: ep.body ? { 'Content-Type': 'application/json' } : {},
        body: ep.body ? JSON.stringify(ep.body) : undefined,
      })
      assert.equal(res.status, 401, `expected 401 for unauthenticated ${ep.method} ${ep.url}`)
    }
  })

  it('lists only the logged-in user reports, newest first, paginated', async () => {
    const p1Res = await fetch(`${baseUrl}/api/me/reports?page=1&limit=2`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    })
    assert.equal(p1Res.status, 200)
    const p1 = await p1Res.json()

    assert.equal(p1.pagination.page, 1)
    assert.equal(p1.pagination.limit, 2)
    assert.equal(p1.pagination.total, 6)
    assert.equal(p1.pagination.totalPages, 3)
    assert.deepEqual(
      p1.items.map((item) => item.id),
      [newestAckId, inProgressId]
    )

    const p3Res = await fetch(`${baseUrl}/api/me/reports?page=3&limit=2`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    })
    assert.equal(p3Res.status, 200)
    const p3 = await p3Res.json()
    assert.deepEqual(
      p3.items.map((item) => item.id),
      [middleNewId, oldestResolvedId]
    )
    assert.ok(!JSON.stringify(p1).includes(otherUserResolvedId))
    assert.ok(!JSON.stringify(p3).includes(otherUserResolvedId))
    // Owner sees their own unapproved photo in the list
    const resolvedItem = p3.items.find((i) => i.id === oldestResolvedId)
    assert.equal(resolvedItem.photo_approved, false)
    assert.equal(resolvedItem.photo_url, unapprovedPhotoUrl)
  })

  it("returns 404 when accessing or reopening another user's report", async () => {
    const detailRes = await fetch(`${baseUrl}/api/me/reports/${otherUserResolvedId}`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    })
    assert.equal(detailRes.status, 404)

    const reopenRes = await fetch(`${baseUrl}/api/me/reports/${otherUserResolvedId}/reopen`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ note: 'Attempting to reopen another user report' }),
    })
    assert.equal(reopenRes.status, 404)

    const dbCheck = await pool.query('SELECT status FROM reports WHERE id = $1', [
      otherUserResolvedId,
    ])
    assert.equal(dbCheck.rows[0].status, 'resolved')
    const histCheck = await pool.query(
      'SELECT COUNT(*)::int AS cnt FROM report_history WHERE report_id = $1',
      [otherUserResolvedId]
    )
    assert.equal(histCheck.rows[0].cnt, 1)
  })

  it('shows unapproved own photo and hides staff emails (role and note only) in history', async () => {
    const res = await fetch(`${baseUrl}/api/me/reports/${oldestResolvedId}`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    })
    assert.equal(res.status, 200)
    const body = await res.json()

    assert.equal(body.id, oldestResolvedId)
    assert.equal(body.photo_approved, false)
    assert.equal(body.photo_url, unapprovedPhotoUrl)
    assert.equal(body.history.length, 2)

    const staffEntry = body.history[1]
    assert.equal(staffEntry.actor_role, 'agent')
    assert.equal(staffEntry.note, 'Intervention terminée par l’équipe')
    assert.equal(staffEntry.actor_email, undefined)
    assert.equal(staffEntry.actor_id, undefined)

    const rawJson = JSON.stringify(body)
    assert.ok(!rawJson.includes(agentEmail), 'response must not contain staff email')
    assert.ok(!rawJson.includes(ownerEmail), 'response must not contain user email')
  })

  it('rejects reopen on non-resolved reports with 400 and writes no history', async () => {
    for (const [id, status] of [
      [middleNewId, 'new'],
      [newestAckId, 'acknowledged'],
      [inProgressId, 'in_progress'],
      [rejectedId, 'rejected'],
      [duplicateId, 'duplicate'],
    ]) {
      const res = await fetch(`${baseUrl}/api/me/reports/${id}/reopen`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${ownerToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ note: 'Trying to reopen non-resolved' }),
      })
      assert.equal(res.status, 400, `expected 400 for reopen on status=${status}`)

      const dbCheck = await pool.query('SELECT status FROM reports WHERE id = $1', [id])
      assert.equal(dbCheck.rows[0].status, status)
      const histCheck = await pool.query(
        'SELECT COUNT(*)::int AS cnt FROM report_history WHERE report_id = $1',
        [id]
      )
      assert.equal(histCheck.rows[0].cnt, 1)
    }
  })

  it('rejects reopen when note is missing or whitespace-only (400)', async () => {
    for (const payload of [{}, { note: '' }, { note: '   ' }]) {
      const res = await fetch(`${baseUrl}/api/me/reports/${oldestResolvedId}/reopen`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${ownerToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      })
      assert.equal(
        res.status,
        400,
        `expected 400 for missing/blank note=${JSON.stringify(payload.note)}`
      )
    }

    const dbCheck = await pool.query('SELECT status FROM reports WHERE id = $1', [oldestResolvedId])
    assert.equal(dbCheck.rows[0].status, 'resolved')
    const histCheck = await pool.query(
      'SELECT COUNT(*)::int AS cnt FROM report_history WHERE report_id = $1',
      [oldestResolvedId]
    )
    assert.equal(histCheck.rows[0].cnt, 2)
  })

  it('reopens a resolved report with a note, writes report_history atomically, and omits staff email', async () => {
    const reopenNote = 'Le trou est réapparu après la pluie'
    const res = await fetch(`${baseUrl}/api/me/reports/${oldestResolvedId}/reopen`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ note: reopenNote }),
    })
    assert.equal(res.status, 200)
    const body = await res.json()

    assert.equal(body.status, 'acknowledged')
    assert.equal(body.history.length, 3)

    const lastEntry = body.history[2]
    assert.equal(lastEntry.old_status, 'resolved')
    assert.equal(lastEntry.new_status, 'acknowledged')
    assert.equal(lastEntry.note, reopenNote)
    assert.equal(lastEntry.actor_role, 'citizen')
    assert.equal(lastEntry.actor_email, undefined)
    assert.equal(lastEntry.actor_id, undefined)
    assert.ok(!JSON.stringify(body).includes(agentEmail))

    const dbReport = await pool.query('SELECT status FROM reports WHERE id = $1', [
      oldestResolvedId,
    ])
    assert.equal(dbReport.rows[0].status, 'acknowledged')

    const dbHist = await pool.query(
      `SELECT actor_id, old_status, new_status, note
       FROM report_history
       WHERE report_id = $1
       ORDER BY at ASC, id ASC`,
      [oldestResolvedId]
    )
    assert.equal(dbHist.rows.length, 3)
    assert.equal(dbHist.rows[2].actor_id, ownerUser.id)
    assert.equal(dbHist.rows[2].old_status, 'resolved')
    assert.equal(dbHist.rows[2].new_status, 'acknowledged')
    assert.equal(dbHist.rows[2].note, reopenNote)

    // Reopening again fails because status is now acknowledged
    const secondRes = await fetch(`${baseUrl}/api/me/reports/${oldestResolvedId}/reopen`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ownerToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ note: 'Second reopen attempt' }),
    })
    assert.equal(secondRes.status, 400)
  })
})
