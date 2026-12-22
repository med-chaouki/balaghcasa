import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import express from 'express'
import bcrypt from 'bcryptjs'
import app from '../server/app.js'
import pool from '../server/db.js'
import { signAccessToken } from '../server/middleware/auth.js'
import { assertDevDatabase } from '../scripts/assert-dev-db.js'
import { signUploadParams, UPLOAD_FOLDER } from '../server/cloudinary.js'

const runId = crypto.randomBytes(4).toString('hex')
const citizenEmail = `test-report-citizen-${runId}@example.test`
const otherEmail = `test-report-other-${runId}@example.test`
const strongPassword = `ReportTest!${runId}99`
const testIps = new Set()

function uniqueTestIp(octet) {
  const ip = `203.0.113.${octet}`
  testIps.add(ip)
  return ip
}

// Slight offset in latitude (approx 1 meter per 0.000009 deg)
function offsetLat(baseLat, metersNorth) {
  return Number((baseLat + metersNorth / 111320).toFixed(7))
}

let server
let baseUrl
let dbVerified = false
let citizenUser
let otherUser
let citizenToken
let otherToken
let insidePoint // { lat, lng, arrondissementId }
let cloudName
let validPhotoUrl
const createdClientUuids = []

before(async () => {
  await assertDevDatabase(pool)
  dbVerified = true

  cloudName = (process.env.CLOUDINARY_CLOUD_NAME || 'testcloud').trim()
  validPhotoUrl = `https://res.cloudinary.com/${cloudName}/image/upload/v1734840000/${UPLOAD_FOLDER}/sample-${runId}.jpg`

  // Pick a random in-coverage point with room for the 60 m test offset and
  // no existing reports nearby. This keeps shared dev DÉMO data from affecting
  // the nearby-report assertions.
  const arrRes = await pool.query(`
    SELECT
      a.id,
      ST_Y(candidate.geom)::float AS lat,
      ST_X(candidate.geom)::float AS lng
    FROM arrondissements a
    CROSS JOIN LATERAL ST_Dump(ST_GeneratePoints(a.geom, 256, $1)) candidate
    WHERE NOT ST_DWithin(
      ST_Boundary(a.geom)::geography,
      candidate.geom::geography,
      100
    )
      AND NOT EXISTS (
        SELECT 1
        FROM reports r
        WHERE ST_DWithin(r.geom::geography, candidate.geom::geography, 100)
      )
    ORDER BY random()
    LIMIT 1
  `, [crypto.randomInt(1, 2 ** 31 - 1)])
  assert.ok(arrRes.rows.length > 0, 'expected at least one seeded arrondissement')
  insidePoint = {
    arrondissementId: arrRes.rows[0].id,
    lat: arrRes.rows[0].lat,
    lng: arrRes.rows[0].lng,
  }

  const hash = await bcrypt.hash(strongPassword, 10)
  const u1 = await pool.query(
    `INSERT INTO users (email, password_hash, role, arrondissement_id)
     VALUES ($1, $2, 'citizen', NULL)
     RETURNING id, email, role, arrondissement_id`,
    [citizenEmail, hash]
  )
  citizenUser = u1.rows[0]
  citizenToken = signAccessToken(citizenUser)

  const u2 = await pool.query(
    `INSERT INTO users (email, password_hash, role, arrondissement_id)
     VALUES ($1, $2, 'citizen', NULL)
     RETURNING id, email, role, arrondissement_id`,
    [otherEmail, hash]
  )
  otherUser = u2.rows[0]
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
    if (createdClientUuids.length > 0) {
      await pool.query('DELETE FROM reports WHERE client_uuid = ANY($1::uuid[])', [
        createdClientUuids,
      ])
    }
    await pool.query('DELETE FROM users WHERE email = ANY($1)', [[citizenEmail, otherEmail]])
    if (testIps.size > 0) {
      const keys = []
      for (const ip of testIps) {
        keys.push(`create_report:${ip}`, `upload_signature:${ip}`)
      }
      await pool.query('DELETE FROM rate_limits WHERE key = ANY($1)', [keys])
    }
  }
  await pool.end()
})

describe('Uploads signature and report submission', () => {
  let primaryReportId
  let primaryClientUuid
  let approvedReportId

  it('enforces a unique database constraint on reports.client_uuid', async () => {
    const constraint = await pool.query(`
      SELECT con.conname
      FROM pg_constraint con
      JOIN pg_attribute att
        ON att.attrelid = con.conrelid
       AND att.attnum = ANY(con.conkey)
      WHERE con.conrelid = 'reports'::regclass
        AND con.contype = 'u'
        AND att.attname = 'client_uuid'
        AND cardinality(con.conkey) = 1
    `)
    assert.equal(constraint.rows.length, 1, 'reports.client_uuid must have a single-column UNIQUE constraint')
  })

  it('POST /api/uploads/signature requires auth and signs fixed folder without leaking secret', async () => {
    const unauthRes = await fetch(`${baseUrl}/api/uploads/signature`, {
      method: 'POST',
      headers: { 'X-Forwarded-For': uniqueTestIp(10) },
    })
    assert.equal(unauthRes.status, 401)

    const res = await fetch(`${baseUrl}/api/uploads/signature`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${citizenToken}`,
        'Content-Type': 'application/json',
        'X-Forwarded-For': uniqueTestIp(11),
      },
      body: JSON.stringify({ folder: 'evil/folder', allowed_formats: ['exe'] }),
    })
    assert.equal(res.status, 200)
    const body = await res.json()

    assert.equal(body.folder, UPLOAD_FOLDER)
    assert.deepEqual(body.allowedFormats, ['jpg', 'jpeg', 'png', 'webp'])
    assert.equal(body.cloudName, cloudName)
    assert.equal(body.apiSecret, undefined)
    assert.equal(body.api_secret, undefined)
    assert.ok(!JSON.stringify(body).includes(process.env.CLOUDINARY_API_SECRET))

    const expectedSig = signUploadParams(
      {
        allowed_formats: body.allowedFormats.join(','),
        folder: UPLOAD_FOLDER,
        timestamp: body.timestamp,
      },
      process.env.CLOUDINARY_API_SECRET.trim()
    )
    assert.equal(body.signature, expectedSig)
  })

  it('POST /api/reports rejects unauthenticated requests with 401', async () => {
    const uuid = crypto.randomUUID()
    const res = await fetch(`${baseUrl}/api/reports`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': uniqueTestIp(12),
      },
      body: JSON.stringify({
        category: 'roads',
        lat: insidePoint.lat,
        lng: insidePoint.lng,
        description: 'Should fail without auth',
        client_uuid: uuid,
      }),
    })
    assert.equal(res.status, 401)
  })

  it('rejects a point outside Casablanca coverage with 422', async () => {
    const uuid = crypto.randomUUID()
    createdClientUuids.push(uuid)

    const res = await fetch(`${baseUrl}/api/reports`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${citizenToken}`,
        'Content-Type': 'application/json',
        'X-Forwarded-For': uniqueTestIp(13),
      },
      body: JSON.stringify({
        category: 'roads',
        lat: 34.0209, // Rabat (outside Casablanca arrondissements)
        lng: -6.8416,
        description: 'Outside coverage area',
        client_uuid: uuid,
      }),
    })

    assert.equal(res.status, 422)
    const dbCheck = await pool.query('SELECT id FROM reports WHERE client_uuid = $1', [uuid])
    assert.equal(dbCheck.rows.length, 0)
  })

  it('rejects foreign or malformed Cloudinary photo URLs with 400', async () => {
    const badUrls = [
      'https://evil.example.com/photo.jpg',
      `http://res.cloudinary.com/${cloudName}/image/upload/v1/${UPLOAD_FOLDER}/a.jpg`,
      `https://res.cloudinary.com/othercloud/image/upload/v1/${UPLOAD_FOLDER}/a.jpg`,
      `https://res.cloudinary.com/${cloudName}/image/upload/v1/otherfolder/a.jpg`,
      `https://res.cloudinary.com/${cloudName}/image/upload/w_500/${UPLOAD_FOLDER}/a.jpg`,
      `https://res.cloudinary.com/${cloudName}/image/upload/v1/${UPLOAD_FOLDER}/../secret.jpg`,
      `https://res.cloudinary.com/${cloudName}/image/upload/v1/${UPLOAD_FOLDER}/a.jpg?foo=bar`,
      `https://res.cloudinary.com/${cloudName}/image/upload/v1/${UPLOAD_FOLDER}/a.svg`,
    ]

    for (const [idx, badUrl] of badUrls.entries()) {
      const uuid = crypto.randomUUID()
      createdClientUuids.push(uuid)
      const res = await fetch(`${baseUrl}/api/reports`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${citizenToken}`,
          'Content-Type': 'application/json',
          'X-Forwarded-For': uniqueTestIp(20 + idx),
        },
        body: JSON.stringify({
          category: 'roads',
          lat: insidePoint.lat,
          lng: insidePoint.lng,
          description: 'Bad photo URL test',
          photo_url: badUrl,
          client_uuid: uuid,
        }),
      })
      assert.equal(res.status, 400, `expected 400 for photo_url: ${badUrl}`)
    }
  })

  it('rejects descriptions longer than 500 characters with 400', async () => {
    const uuid = crypto.randomUUID()
    const res = await fetch(`${baseUrl}/api/reports`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${citizenToken}`,
        'Content-Type': 'application/json',
        'X-Forwarded-For': uniqueTestIp(40),
      },
      body: JSON.stringify({
        category: 'roads',
        lat: insidePoint.lat,
        lng: insidePoint.lng,
        description: 'a'.repeat(501),
        client_uuid: uuid,
      }),
    })
    assert.equal(res.status, 400)
  })

  it('creates only one report when the same client_uuid is submitted twice', async () => {
    primaryClientUuid = crypto.randomUUID()
    createdClientUuids.push(primaryClientUuid)

    const ip = uniqueTestIp(41)
    const createRes = await fetch(`${baseUrl}/api/reports`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${citizenToken}`,
        'Content-Type': 'application/json',
        'X-Forwarded-For': ip,
      },
      body: JSON.stringify({
        category: 'roads',
        lat: insidePoint.lat,
        lng: insidePoint.lng,
        description: `Nid-de-poule test ${runId}`,
        photo_url: validPhotoUrl,
        client_uuid: primaryClientUuid,
      }),
    })

    assert.equal(createRes.status, 201)
    const created = await createRes.json()
    primaryReportId = created.id
    assert.equal(created.client_uuid, primaryClientUuid)
    assert.equal(created.arrondissement_id, insidePoint.arrondissementId)
    assert.equal(created.status, 'new')
    assert.equal(created.photo_approved, false)
    assert.equal(created.photo_url, validPhotoUrl)

    const historyRes = await pool.query(
      'SELECT actor_id, old_status, new_status FROM report_history WHERE report_id = $1',
      [primaryReportId]
    )
    assert.equal(historyRes.rows.length, 1)
    assert.equal(historyRes.rows[0].actor_id, citizenUser.id)
    assert.equal(historyRes.rows[0].old_status, null)
    assert.equal(historyRes.rows[0].new_status, 'new')

    // Repeating client_uuid from same user returns existing report (200) with no extra history.
    const repeatRes = await fetch(`${baseUrl}/api/reports`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${citizenToken}`,
        'Content-Type': 'application/json',
        'X-Forwarded-For': ip,
      },
      body: JSON.stringify({
        category: 'roads',
        lat: insidePoint.lat,
        lng: insidePoint.lng,
        description: 'Different text on retry',
        client_uuid: primaryClientUuid,
      }),
    })
    assert.equal(repeatRes.status, 200)
    const repeated = await repeatRes.json()
    assert.equal(repeated.id, primaryReportId)

    const reportCount = await pool.query(
      'SELECT count(*)::int AS count FROM reports WHERE client_uuid = $1',
      [primaryClientUuid]
    )
    assert.equal(reportCount.rows[0].count, 1)

    const historyAfter = await pool.query(
      'SELECT count(*)::int AS cnt FROM report_history WHERE report_id = $1',
      [primaryReportId]
    )
    assert.equal(historyAfter.rows[0].cnt, 1)

    // Repeating another user's client_uuid returns 409 without leaking the report.
    const crossUserRes = await fetch(`${baseUrl}/api/reports`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${otherToken}`,
        'Content-Type': 'application/json',
        'X-Forwarded-For': uniqueTestIp(42),
      },
      body: JSON.stringify({
        category: 'roads',
        lat: insidePoint.lat,
        lng: insidePoint.lng,
        description: 'Attempt collision',
        client_uuid: primaryClientUuid,
      }),
    })
    assert.equal(crossUserRes.status, 409)
  })

  it('GET /api/reports/nearby returns only open reports of same category within 30 m', async () => {
    // 60 m away (same category) -> should NOT appear
    const farUuid = crypto.randomUUID()
    createdClientUuids.push(farUuid)
    await fetch(`${baseUrl}/api/reports`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${citizenToken}`,
        'Content-Type': 'application/json',
        'X-Forwarded-For': uniqueTestIp(43),
      },
      body: JSON.stringify({
        category: 'roads',
        lat: offsetLat(insidePoint.lat, 60),
        lng: insidePoint.lng,
        description: `Far report ${runId}`,
        client_uuid: farUuid,
      }),
    })

    // 5 m away (different category) -> should NOT appear
    const diffCatUuid = crypto.randomUUID()
    createdClientUuids.push(diffCatUuid)
    await fetch(`${baseUrl}/api/reports`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${citizenToken}`,
        'Content-Type': 'application/json',
        'X-Forwarded-For': uniqueTestIp(44),
      },
      body: JSON.stringify({
        category: 'lighting',
        lat: offsetLat(insidePoint.lat, 5),
        lng: insidePoint.lng,
        description: `Lighting report ${runId}`,
        client_uuid: diffCatUuid,
      }),
    })

    // 8 m away (same category) but marked resolved -> should NOT appear
    const resolvedUuid = crypto.randomUUID()
    createdClientUuids.push(resolvedUuid)
    const resolvedRes = await fetch(`${baseUrl}/api/reports`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${citizenToken}`,
        'Content-Type': 'application/json',
        'X-Forwarded-For': uniqueTestIp(45),
      },
      body: JSON.stringify({
        category: 'roads',
        lat: offsetLat(insidePoint.lat, 8),
        lng: insidePoint.lng,
        description: `Resolved report ${runId}`,
        client_uuid: resolvedUuid,
      }),
    })
    const resolvedBody = await resolvedRes.json()
    await pool.query("UPDATE reports SET status = 'resolved' WHERE id = $1", [resolvedBody.id])

    const nearbyRes = await fetch(
      `${baseUrl}/api/reports/nearby?lat=${offsetLat(insidePoint.lat, 10)}&lng=${insidePoint.lng}&category=roads`
    )
    assert.equal(nearbyRes.status, 200)
    const nearby = await nearbyRes.json()

    assert.equal(nearby.length, 1)
    assert.equal(nearby[0].id, primaryReportId)
    assert.ok(nearby[0].distance_m <= 30)
    assert.equal(nearby[0].user_id, undefined)
    assert.equal(nearby[0].email, undefined)
    assert.equal(nearby[0].photo_url, undefined)
  })

  it('GET /api/reports returns public GeoJSON with no user identity and no unapproved photo', async () => {
    // Create a second report whose photo IS approved
    const approvedUuid = crypto.randomUUID()
    createdClientUuids.push(approvedUuid)
    const approvedPhotoUrl = `https://res.cloudinary.com/${cloudName}/image/upload/v1734840001/${UPLOAD_FOLDER}/approved-${runId}.jpg`
    const createApproved = await fetch(`${baseUrl}/api/reports`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${citizenToken}`,
        'Content-Type': 'application/json',
        'X-Forwarded-For': uniqueTestIp(46),
      },
      body: JSON.stringify({
        category: 'waste',
        lat: insidePoint.lat,
        lng: insidePoint.lng,
        description: `Approved photo report ${runId}`,
        photo_url: approvedPhotoUrl,
        client_uuid: approvedUuid,
      }),
    })
    assert.equal(createApproved.status, 201)
    const createdApproved = await createApproved.json()
    approvedReportId = createdApproved.id
    await pool.query('UPDATE reports SET photo_approved = true WHERE id = $1', [approvedReportId])

    const bbox = [
      insidePoint.lng - 0.01,
      insidePoint.lat - 0.01,
      insidePoint.lng + 0.01,
      insidePoint.lat + 0.01,
    ].join(',')

    const res = await fetch(`${baseUrl}/api/reports?bbox=${bbox}&limit=50`)
    assert.equal(res.status, 200)
    const geojson = await res.json()
    assert.equal(geojson.type, 'FeatureCollection')
    assert.ok(Array.isArray(geojson.features))

    const rawJson = JSON.stringify(geojson)
    assert.ok(!rawJson.includes(citizenEmail), 'must not expose user email')
    assert.ok(!rawJson.includes(primaryClientUuid), 'must not expose client_uuid')
    assert.ok(!rawJson.includes(validPhotoUrl), 'must not expose unapproved photo URL')
    assert.ok(rawJson.includes(approvedPhotoUrl), 'should expose approved photo URL')

    const unapprovedFeature = geojson.features.find((f) => f.id === primaryReportId)
    assert.ok(unapprovedFeature, 'expected unapproved report in GeoJSON')
    assert.equal(unapprovedFeature.properties.user_id, undefined)
    assert.equal(unapprovedFeature.properties.email, undefined)
    assert.equal(unapprovedFeature.properties.client_uuid, undefined)
    assert.equal(unapprovedFeature.properties.actor_id, undefined)
    assert.equal(unapprovedFeature.properties.photo_approved, false)
    assert.equal(unapprovedFeature.properties.photo_url, undefined)

    const approvedFeature = geojson.features.find((f) => f.id === approvedReportId)
    assert.ok(approvedFeature, 'expected approved report in GeoJSON')
    assert.equal(approvedFeature.properties.photo_approved, true)
    assert.equal(approvedFeature.properties.photo_url, approvedPhotoUrl)

    // Filter by status & category
    const filteredRes = await fetch(
      `${baseUrl}/api/reports?bbox=${bbox}&status=new&category=waste&limit=10`
    )
    assert.equal(filteredRes.status, 200)
    const filtered = await filteredRes.json()
    assert.equal(filtered.features.length, 1)
    assert.equal(filtered.features[0].id, approvedReportId)
  })

  it('rate-limits POST /api/reports (429 after 10 requests)', async () => {
    const ip = uniqueTestIp(90)
    let lastStatus = 0
    for (let i = 0; i < 11; i++) {
      const res = await fetch(`${baseUrl}/api/reports`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${citizenToken}`,
          'Content-Type': 'application/json',
          'X-Forwarded-For': ip,
        },
        body: JSON.stringify({
          category: 'roads',
          lat: 34.0209, // outside coverage -> 422, no DB row created, still counts against limiter
          lng: -6.8416,
          client_uuid: crypto.randomUUID(),
        }),
      })
      lastStatus = res.status
      if (i < 10) {
        assert.equal(res.status, 422, `attempt ${i + 1} should return 422`)
      } else {
        assert.equal(res.status, 429, 'attempt 11 should be rate-limited (429)')
        assert.ok(res.headers.get('retry-after'))
      }
    }
    assert.equal(lastStatus, 429)
  })
})
