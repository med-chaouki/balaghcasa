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
const citizenEmail = `test-dash-citizen-${runId}@example.test`
const agent1Email = `test-dash-agent1-${runId}@example.test`
const agent2Email = `test-dash-agent2-${runId}@example.test`
const adminEmail = `test-dash-admin-${runId}@example.test`
const strongPassword = `DashTest!${runId}99`

let server
let baseUrl
let dbVerified = false

let arr1 // { id, name_fr, lat, lng }
let arr2 // { id, name_fr, lat, lng }
let roadsCategoryId
let lightingCategoryId
let wasteCategoryId

let citizenUser
let agent1User
let agent2User
let adminUser

let citizenToken
let agent1Token
let agent2Token
let adminToken

let cloudName
let photoUrl

const createdReportIds = []

async function insertSeededReport({
  userId,
  categoryId,
  arrondissementId,
  lat,
  lng,
  status = 'new',
  description = null,
  reportPhotoUrl = null,
  photoApproved = false,
  createdAt = new Date().toISOString(),
  resolvedAt = null,
}) {
  const clientUuid = crypto.randomUUID()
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
      clientUuid,
      userId,
      categoryId,
      arrondissementId,
      description,
      reportPhotoUrl,
      photoApproved,
      status,
      lng,
      lat,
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

  if (status === 'resolved' && resolvedAt) {
    await pool.query(
      `INSERT INTO report_history (report_id, actor_id, old_status, new_status, note, at)
       VALUES ($1, $2, 'in_progress', 'resolved', 'Problème résolu', $3)`,
      [reportId, adminUser.id, resolvedAt]
    )
  }

  return reportId
}

before(async () => {
  await assertDevDatabase(pool)
  dbVerified = true

  cloudName = (process.env.CLOUDINARY_CLOUD_NAME || 'testcloud').trim()
  photoUrl = `https://res.cloudinary.com/${cloudName}/image/upload/v1734840099/${UPLOAD_FOLDER}/dash-${runId}.jpg`

  const arrRes = await pool.query(`
    SELECT
      id,
      name_fr,
      ST_Y(ST_PointOnSurface(geom))::float AS lat,
      ST_X(ST_PointOnSurface(geom))::float AS lng
    FROM arrondissements
    ORDER BY id ASC
    OFFSET 2
    LIMIT 2
  `)
  assert.equal(arrRes.rows.length, 2, 'expected at least two seeded arrondissements')
  arr1 = arrRes.rows[0]
  arr2 = arrRes.rows[1]

  const catRes = await pool.query(
    `SELECT id, code FROM categories WHERE code = ANY($1::text[])`,
    [['roads', 'lighting', 'waste']]
  )
  const catMap = Object.fromEntries(catRes.rows.map((r) => [r.code, r.id]))
  roadsCategoryId = catMap.roads
  lightingCategoryId = catMap.lighting
  wasteCategoryId = catMap.waste
  assert.ok(roadsCategoryId && lightingCategoryId && wasteCategoryId, 'expected seeded categories')

  const hash = await bcrypt.hash(strongPassword, 10)
  const insertUser = async (email, role, arrId = null) => {
    const u = await pool.query(
      `INSERT INTO users (email, password_hash, role, arrondissement_id)
       VALUES ($1, $2, $3, $4)
       RETURNING id, email, role, arrondissement_id`,
      [email, hash, role, arrId]
    )
    return u.rows[0]
  }

  citizenUser = await insertUser(citizenEmail, 'citizen', null)
  agent1User = await insertUser(agent1Email, 'agent', arr1.id)
  agent2User = await insertUser(agent2Email, 'agent', arr2.id)
  adminUser = await insertUser(adminEmail, 'admin', null)

  citizenToken = signAccessToken(citizenUser)
  agent1Token = signAccessToken(agent1User)
  agent2Token = signAccessToken(agent2User)
  adminToken = signAccessToken(adminUser)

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
      [citizenEmail, agent1Email, agent2Email, adminEmail],
    ])
  }
  await pool.end()
})

describe('Dashboard API, RBAC, transitions, stats, and public map filtering', () => {
  let arr1OpenOldId
  let arr1OpenNewId
  let arr1RejectTargetId
  let arr1DuplicateTargetId
  let arr1NoPhotoId
  let arr1Resolved2dId
  let arr1Resolved6dId
  let arr2ReportId

  before(async () => {
    // Seed reports with deterministic timestamps well in the past so pagination/order tests stay isolated.
    arr1OpenOldId = await insertSeededReport({
      userId: citizenUser.id,
      categoryId: roadsCategoryId,
      arrondissementId: arr1.id,
      lat: arr1.lat,
      lng: arr1.lng,
      status: 'new',
      description: `ARR1_OLD_${runId}`,
      reportPhotoUrl: photoUrl,
      photoApproved: false,
      createdAt: '2025-01-02T10:00:00Z',
    })

    arr1OpenNewId = await insertSeededReport({
      userId: citizenUser.id,
      categoryId: lightingCategoryId,
      arrondissementId: arr1.id,
      lat: arr1.lat + 0.0002,
      lng: arr1.lng,
      status: 'acknowledged',
      description: `ARR1_NEW_${runId}`,
      createdAt: '2025-01-05T10:00:00Z',
    })

    arr1RejectTargetId = await insertSeededReport({
      userId: citizenUser.id,
      categoryId: wasteCategoryId,
      arrondissementId: arr1.id,
      lat: arr1.lat + 0.0004,
      lng: arr1.lng,
      status: 'new',
      description: `ARR1_REJECT_${runId}`,
      createdAt: '2025-01-06T10:00:00Z',
    })

    arr1DuplicateTargetId = await insertSeededReport({
      userId: citizenUser.id,
      categoryId: wasteCategoryId,
      arrondissementId: arr1.id,
      lat: arr1.lat + 0.0006,
      lng: arr1.lng,
      status: 'new',
      description: `ARR1_DUP_${runId}`,
      createdAt: '2025-01-07T10:00:00Z',
    })

    arr1NoPhotoId = await insertSeededReport({
      userId: citizenUser.id,
      categoryId: roadsCategoryId,
      arrondissementId: arr1.id,
      lat: arr1.lat + 0.0008,
      lng: arr1.lng,
      status: 'new',
      description: `ARR1_NOPHOTO_${runId}`,
      createdAt: '2025-01-08T10:00:00Z',
    })

    arr1Resolved2dId = await insertSeededReport({
      userId: citizenUser.id,
      categoryId: roadsCategoryId,
      arrondissementId: arr1.id,
      lat: arr1.lat - 0.0002,
      lng: arr1.lng,
      status: 'resolved',
      description: `ARR1_RES2_${runId}`,
      createdAt: '2025-01-01T10:00:00Z',
      resolvedAt: '2025-01-03T10:00:00Z', // 2 days
    })

    arr1Resolved6dId = await insertSeededReport({
      userId: citizenUser.id,
      categoryId: roadsCategoryId,
      arrondissementId: arr1.id,
      lat: arr1.lat - 0.0004,
      lng: arr1.lng,
      status: 'resolved',
      description: `ARR1_RES6_${runId}`,
      createdAt: '2025-01-10T10:00:00Z',
      resolvedAt: '2025-01-16T10:00:00Z', // 6 days
    })

    arr2ReportId = await insertSeededReport({
      userId: citizenUser.id,
      categoryId: roadsCategoryId,
      arrondissementId: arr2.id,
      lat: arr2.lat,
      lng: arr2.lng,
      status: 'new',
      description: `ARR2_REPORT_${runId}`,
      createdAt: '2025-01-03T10:00:00Z',
    })
  })

  it('requires authentication (401) on all dashboard and stats endpoints', async () => {
    const endpoints = [
      { method: 'GET', url: '/api/dashboard/reports' },
      { method: 'GET', url: `/api/dashboard/reports/${arr1OpenOldId}` },
      { method: 'PATCH', url: `/api/reports/${arr1OpenOldId}`, body: { note: 'Test' } },
      { method: 'GET', url: '/api/stats' },
      { method: 'GET', url: '/api/stats/heat' },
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

  it('returns 403 for a citizen on all dashboard, stats, and PATCH endpoints', async () => {
    const endpoints = [
      { method: 'GET', url: '/api/dashboard/reports' },
      { method: 'GET', url: `/api/dashboard/reports/${arr1OpenOldId}` },
      {
        method: 'PATCH',
        url: `/api/reports/${arr1OpenOldId}`,
        body: { status: 'acknowledged' },
      },
      { method: 'GET', url: '/api/stats' },
      { method: 'GET', url: '/api/stats/heat' },
    ]
    for (const ep of endpoints) {
      const res = await fetch(`${baseUrl}${ep.url}`, {
        method: ep.method,
        headers: {
          Authorization: `Bearer ${citizenToken}`,
          ...(ep.body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: ep.body ? JSON.stringify(ep.body) : undefined,
      })
      assert.equal(res.status, 403, `expected 403 for citizen ${ep.method} ${ep.url}`)
    }

    // Confirm DB unchanged
    const dbCheck = await pool.query('SELECT status FROM reports WHERE id = $1', [arr1OpenOldId])
    assert.equal(dbCheck.rows[0].status, 'new')
  })

  it("blocks an agent from viewing or modifying another arrondissement's report (403)", async () => {
    // List scoped to agent1's arrondissement only
    const listRes = await fetch(
      `${baseUrl}/api/dashboard/reports?from=2025-01-01&to=2025-01-31&limit=50`,
      { headers: { Authorization: `Bearer ${agent1Token}` } }
    )
    assert.equal(listRes.status, 200)
    const listBody = await listRes.json()
    assert.ok(listBody.items.every((item) => item.arrondissement_id === arr1.id))
    assert.ok(!listBody.items.some((item) => item.id === arr2ReportId))

    // Explicit query for another arrondissement -> 403
    for (const url of [
      `/api/dashboard/reports?arrondissement=${arr2.id}`,
      `/api/stats?arrondissement=${arr2.id}`,
      `/api/stats/heat?arrondissement=${arr2.id}`,
    ]) {
      const res = await fetch(`${baseUrl}${url}`, {
        headers: { Authorization: `Bearer ${agent1Token}` },
      })
      assert.equal(res.status, 403, `expected 403 for agent1 accessing ${url}`)
    }

    // Detail GET for arr2 report -> 403
    const detailRes = await fetch(`${baseUrl}/api/dashboard/reports/${arr2ReportId}`, {
      headers: { Authorization: `Bearer ${agent1Token}` },
    })
    assert.equal(detailRes.status, 403)

    // PATCH for arr2 report -> 403 and report + history remain untouched
    const patchRes = await fetch(`${baseUrl}/api/reports/${arr2ReportId}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${agent1Token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ status: 'acknowledged', note: 'Cross-arr attempt' }),
    })
    assert.equal(patchRes.status, 403)

    const dbCheck = await pool.query('SELECT status FROM reports WHERE id = $1', [arr2ReportId])
    assert.equal(dbCheck.rows[0].status, 'new')
    const histCheck = await pool.query(
      'SELECT COUNT(*)::int AS cnt FROM report_history WHERE report_id = $1',
      [arr2ReportId]
    )
    assert.equal(histCheck.rows[0].cnt, 1)

    // Agent2 (who owns arr2) CAN read it
    const ownDetailRes = await fetch(`${baseUrl}/api/dashboard/reports/${arr2ReportId}`, {
      headers: { Authorization: `Bearer ${agent2Token}` },
    })
    assert.equal(ownDetailRes.status, 200)
  })

  it('orders oldest open first, filters by category/status/date, and paginates', async () => {
    const res = await fetch(
      `${baseUrl}/api/dashboard/reports?from=2025-01-01&to=2025-01-31&page=1&limit=2`,
      { headers: { Authorization: `Bearer ${agent1Token}` } }
    )
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.pagination.page, 1)
    assert.equal(body.pagination.limit, 2)
    assert.equal(body.pagination.total, 7)
    assert.equal(body.pagination.totalPages, 4)
    assert.equal(body.items.length, 2)
    // Oldest open reports in arr1 are arr1OpenOldId (Jan 2) then arr1OpenNewId (Jan 5)
    assert.equal(body.items[0].id, arr1OpenOldId)
    assert.equal(body.items[1].id, arr1OpenNewId)

    // Page 2 continues with next open reports
    const page2Res = await fetch(
      `${baseUrl}/api/dashboard/reports?from=2025-01-01&to=2025-01-31&page=2&limit=2`,
      { headers: { Authorization: `Bearer ${agent1Token}` } }
    )
    const page2Body = await page2Res.json()
    assert.equal(page2Body.items[0].id, arr1RejectTargetId)
    assert.equal(page2Body.items[1].id, arr1DuplicateTargetId)

    // Last page shows closed reports after all open ones
    const lastRes = await fetch(
      `${baseUrl}/api/dashboard/reports?from=2025-01-01&to=2025-01-31&page=4&limit=2`,
      { headers: { Authorization: `Bearer ${agent1Token}` } }
    )
    const lastBody = await lastRes.json()
    assert.equal(lastBody.items[0].status, 'resolved')

    // Filter by category and status
    const filteredRes = await fetch(
      `${baseUrl}/api/dashboard/reports?category=lighting&status=acknowledged&from=2025-01-01&to=2025-01-31`,
      { headers: { Authorization: `Bearer ${agent1Token}` } }
    )
    assert.equal(filteredRes.status, 200)
    const filtered = await filteredRes.json()
    assert.equal(filtered.items.length, 1)
    assert.equal(filtered.items[0].id, arr1OpenNewId)

    // Admin sees both arr1 and arr2 reports and can filter to arr2
    const adminArr2Res = await fetch(
      `${baseUrl}/api/dashboard/reports?arrondissement=${arr2.id}&from=2025-01-01&to=2025-01-31`,
      { headers: { Authorization: `Bearer ${adminToken}` } }
    )
    assert.equal(adminArr2Res.status, 200)
    const adminArr2Body = await adminArr2Res.json()
    assert.equal(adminArr2Body.items.length, 1)
    assert.equal(adminArr2Body.items[0].id, arr2ReportId)
  })

  it('rejects a missing or blank note when marking rejected or duplicate (400)', async () => {
    for (const [targetId, nextStatus] of [
      [arr1RejectTargetId, 'rejected'],
      [arr1DuplicateTargetId, 'duplicate'],
    ]) {
      for (const payload of [
        { status: nextStatus },
        { status: nextStatus, note: '' },
        { status: nextStatus, note: '    ' },
      ]) {
        const res = await fetch(`${baseUrl}/api/reports/${targetId}`, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${agent1Token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        })
        assert.equal(
          res.status,
          400,
          `expected 400 for ${nextStatus} with note=${JSON.stringify(payload.note)}`
        )
      }

      const dbCheck = await pool.query('SELECT status FROM reports WHERE id = $1', [targetId])
      assert.equal(dbCheck.rows[0].status, 'new')
      const histCheck = await pool.query(
        'SELECT COUNT(*)::int AS cnt FROM report_history WHERE report_id = $1',
        [targetId]
      )
      assert.equal(histCheck.rows[0].cnt, 1)
    }
  })

  it('rejects invalid status transitions (400) and writes no history', async () => {
    const invalidFromNew = ['resolved', 'in_progress']
    for (const badStatus of invalidFromNew) {
      const res = await fetch(`${baseUrl}/api/reports/${arr1OpenOldId}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${agent1Token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ status: badStatus, note: 'Invalid jump' }),
      })
      assert.equal(res.status, 400, `expected 400 for new -> ${badStatus}`)
    }

    const invalidFromAck = ['rejected', 'duplicate', 'resolved', 'new']
    for (const badStatus of invalidFromAck) {
      const res = await fetch(`${baseUrl}/api/reports/${arr1OpenNewId}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${agent1Token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ status: badStatus, note: 'Invalid from acknowledged' }),
      })
      assert.equal(res.status, 400, `expected 400 for acknowledged -> ${badStatus}`)
    }

    const invalidFromResolved = ['in_progress', 'rejected', 'duplicate', 'new']
    for (const badStatus of invalidFromResolved) {
      const res = await fetch(`${baseUrl}/api/reports/${arr1Resolved2dId}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${agent1Token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ status: badStatus, note: 'Invalid from resolved' }),
      })
      assert.equal(res.status, 400, `expected 400 for resolved -> ${badStatus}`)
    }

    // Confirm history count stayed 1 on arr1OpenOldId
    const histCheck = await pool.query(
      'SELECT COUNT(*)::int AS cnt FROM report_history WHERE report_id = $1',
      [arr1OpenOldId]
    )
    assert.equal(histCheck.rows[0].cnt, 1)
  })

  it('allows full valid workflow, photo moderation, note-only update, and records report_history', async () => {
    // Reject photo approval when report has no photo
    const noPhotoRes = await fetch(`${baseUrl}/api/reports/${arr1NoPhotoId}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${agent1Token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ photo_approved: true }),
    })
    assert.equal(noPhotoRes.status, 400)

    // Approve photo on arr1OpenOldId
    const approveRes = await fetch(`${baseUrl}/api/reports/${arr1OpenOldId}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${agent1Token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ photo_approved: true }),
    })
    assert.equal(approveRes.status, 200)
    const approvedBody = await approveRes.json()
    assert.equal(approvedBody.photo_approved, true)
    assert.equal(approvedBody.history.length, 2)

    // Public map now includes the approved photo URL
    const bbox = [arr1.lng - 0.01, arr1.lat - 0.01, arr1.lng + 0.01, arr1.lat + 0.01].join(',')
    const pubAfterApprove = await (await fetch(`${baseUrl}/api/reports?bbox=${bbox}`)).json()
    const featApproved = pubAfterApprove.features.find((f) => f.id === arr1OpenOldId)
    assert.ok(featApproved)
    assert.equal(featApproved.properties.photo_url, photoUrl)

    // Hide photo again
    const hideRes = await fetch(`${baseUrl}/api/reports/${arr1OpenOldId}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${agent1Token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ photo_approved: false }),
    })
    assert.equal(hideRes.status, 200)
    const pubAfterHide = await (await fetch(`${baseUrl}/api/reports?bbox=${bbox}`)).json()
    const featHidden = pubAfterHide.features.find((f) => f.id === arr1OpenOldId)
    assert.ok(featHidden)
    assert.equal(featHidden.properties.photo_url, undefined)

    // Valid transitions: new -> acknowledged -> in_progress -> resolved -> acknowledged
    for (const [nextStatus, note] of [
      ['acknowledged', 'Vu par agent'],
      ['in_progress', 'Équipe envoyée'],
      ['resolved', 'Réparation terminée'],
      ['acknowledged', 'Rouvert suite au contrôle'],
    ]) {
      const res = await fetch(`${baseUrl}/api/reports/${arr1OpenOldId}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${agent1Token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ status: nextStatus, note }),
      })
      assert.equal(res.status, 200, `expected 200 for transition to ${nextStatus}`)
      const body = await res.json()
      assert.equal(body.status, nextStatus)
      const lastEntry = body.history[body.history.length - 1]
      assert.equal(lastEntry.new_status, nextStatus)
      assert.equal(lastEntry.note, note)
      assert.equal(lastEntry.actor_id, agent1User.id)
    }

    // Standalone note keeps status unchanged
    const noteOnlyRes = await fetch(`${baseUrl}/api/reports/${arr1OpenOldId}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${agent1Token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ note: 'Note de suivi' }),
    })
    assert.equal(noteOnlyRes.status, 200)
    const noteBody = await noteOnlyRes.json()
    assert.equal(noteBody.status, 'acknowledged')
    assert.equal(noteBody.history[noteBody.history.length - 1].note, 'Note de suivi')

    // Reject and duplicate with valid note succeed, and then block further transitions
    const rejRes = await fetch(`${baseUrl}/api/reports/${arr1RejectTargetId}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${agent1Token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ status: 'rejected', note: 'Hors compétence municipale' }),
    })
    assert.equal(rejRes.status, 200)
    assert.equal((await rejRes.json()).status, 'rejected')

    const dupRes = await fetch(`${baseUrl}/api/reports/${arr1DuplicateTargetId}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${agent1Token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ status: 'duplicate', note: 'Doublon du signalement voisin' }),
    })
    assert.equal(dupRes.status, 200)
    assert.equal((await dupRes.json()).status, 'duplicate')

    // Cannot transition out of rejected
    const fromRejRes = await fetch(`${baseUrl}/api/reports/${arr1RejectTargetId}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ status: 'acknowledged', note: 'Try reopen rejected' }),
    })
    assert.equal(fromRejRes.status, 400)

    // Public map hides rejected and duplicate reports even when requested via ?status=
    const pubRes = await fetch(`${baseUrl}/api/reports?bbox=${bbox}&limit=200`)
    assert.equal(pubRes.status, 200)
    const pubData = await pubRes.json()
    const pubIds = new Set(pubData.features.map((f) => f.id))
    assert.ok(!pubIds.has(arr1RejectTargetId), 'public map must hide rejected reports')
    assert.ok(!pubIds.has(arr1DuplicateTargetId), 'public map must hide duplicate reports')

    const explicitHiddenRes = await fetch(
      `${baseUrl}/api/reports?bbox=${bbox}&status=rejected,duplicate`
    )
    assert.equal(explicitHiddenRes.status, 200)
    const explicitHiddenData = await explicitHiddenRes.json()
    assert.equal(explicitHiddenData.features.length, 0)
  })

  it('computes stats (by status, arrondissement, median days) and heat points', async () => {
    const agentStatsRes = await fetch(
      `${baseUrl}/api/stats?from=2025-01-01&to=2025-01-31`,
      { headers: { Authorization: `Bearer ${agent1Token}` } }
    )
    assert.equal(agentStatsRes.status, 200)
    const agentStats = await agentStatsRes.json()

    assert.equal(agentStats.total, 7)
    assert.equal(agentStats.by_status.new, 1) // arr1NoPhotoId
    assert.equal(agentStats.by_status.acknowledged, 2) // arr1OpenOldId (reopened) + arr1OpenNewId
    assert.equal(agentStats.by_status.in_progress, 0)
    assert.equal(agentStats.by_status.resolved, 2) // 2 days and 6 days -> median 4 days
    assert.equal(agentStats.by_status.rejected, 1)
    assert.equal(agentStats.by_status.duplicate, 1)
    assert.equal(agentStats.open_count, 3)
    assert.equal(agentStats.median_days_to_resolve, 4)
    assert.equal(agentStats.by_arrondissement.length, 1)
    assert.equal(agentStats.by_arrondissement[0].arrondissement_id, arr1.id)

    // Admin stats include both arr1 and arr2
    const adminStatsRes = await fetch(
      `${baseUrl}/api/stats?from=2025-01-01&to=2025-01-31`,
      { headers: { Authorization: `Bearer ${adminToken}` } }
    )
    assert.equal(adminStatsRes.status, 200)
    const adminStats = await adminStatsRes.json()
    assert.equal(adminStats.total, 8)
    assert.equal(adminStats.by_arrondissement.length, 2)

    // Heatmap excludes rejected and duplicate by default -> 5 points for arr1 (7 - 2)
    const heatRes = await fetch(
      `${baseUrl}/api/stats/heat?from=2025-01-01&to=2025-01-31`,
      { headers: { Authorization: `Bearer ${agent1Token}` } }
    )
    assert.equal(heatRes.status, 200)
    const heatBody = await heatRes.json()
    assert.equal(heatBody.count, 5)
    assert.equal(heatBody.points.length, 5)
    for (const point of heatBody.points) {
      assert.equal(point.length, 3)
      assert.equal(typeof point[0], 'number')
      assert.equal(typeof point[1], 'number')
      assert.equal(typeof point[2], 'number')
    }
  })
})
