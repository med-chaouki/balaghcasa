import { after, before, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import express from 'express'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import app from '../server/app.js'
import pool from '../server/db.js'
import { getJwtSecret, requireAuth, requireRole } from '../server/middleware/auth.js'
import { assertDevDatabase } from '../scripts/assert-dev-db.js'

const runId = crypto.randomBytes(4).toString('hex')
const citizenEmail = `test-citizen-${runId}@example.test`
const agentEmail = `test-agent-${runId}@example.test`
const strongPassword = `TestPass!${runId}99`
const testIps = new Set()

function uniqueTestIp(octet) {
  const ip = `198.51.100.${octet}`
  testIps.add(ip)
  return ip
}

let server
let baseUrl
let origAllowSignup
let dbVerified = false

function extractCookieValue(setCookieHeader, name) {
  if (!setCookieHeader) return null
  const match = setCookieHeader.match(new RegExp(`${name}=([^;]+)`))
  return match ? `${name}=${match[1]}` : null
}

before(async () => {
  await assertDevDatabase(pool)
  dbVerified = true

  origAllowSignup = process.env.ALLOW_SIGNUP
  process.env.ALLOW_SIGNUP = 'true'

  const testApp = express()
  testApp.set('trust proxy', 1)
  testApp.get(
    '/test-agent-only',
    requireAuth,
    requireRole('agent', 'admin'),
    (req, res) => {
      res.json({ ok: true, role: req.user.role, arrondissement_id: req.user.arrondissement_id })
    }
  )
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
  if (origAllowSignup !== undefined) {
    process.env.ALLOW_SIGNUP = origAllowSignup
  }
  if (server) {
    await new Promise((resolve) => server.close(resolve))
  }
  if (dbVerified) {
    await pool.query('DELETE FROM users WHERE email = ANY($1)', [[citizenEmail, agentEmail]])
    if (testIps.size > 0) {
      const keys = []
      for (const ip of testIps) {
        keys.push(`login:${ip}`, `register:${ip}`)
      }
      await pool.query('DELETE FROM rate_limits WHERE key = ANY($1)', [keys])
    }
  }
  await pool.end()
})

describe('Authentication and RBAC', () => {
  let citizenToken
  let citizenCookie

  it('register ignores role=admin and always creates a citizen with secure cookie', async () => {
    const res = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': uniqueTestIp(10),
      },
      body: JSON.stringify({
        email: citizenEmail,
        password: strongPassword,
        role: 'admin',
        arrondissement_id: 1,
      }),
    })

    assert.equal(res.status, 201)
    const body = await res.json()
    assert.ok(body.accessToken, 'expected accessToken')
    assert.equal(body.user.role, 'citizen')
    assert.equal(body.user.arrondissement_id, null)

    const setCookie = res.headers.get('set-cookie') || ''
    assert.match(setCookie, /balaghcasa_refresh=/i)
    assert.match(setCookie, /HttpOnly/i)
    assert.match(setCookie, /Secure/i)
    assert.match(setCookie, /SameSite=Strict/i)
    assert.match(setCookie, /Path=\/api\/auth/i)

    const dbRow = await pool.query('SELECT role, arrondissement_id FROM users WHERE email = $1', [
      citizenEmail,
    ])
    assert.equal(dbRow.rows[0].role, 'citizen')
    assert.equal(dbRow.rows[0].arrondissement_id, null)

    citizenToken = body.accessToken
    citizenCookie = extractCookieValue(setCookie, 'balaghcasa_refresh')
    assert.ok(citizenCookie)
  })

  it('login rejects wrong password with 401', async () => {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': uniqueTestIp(11),
      },
      body: JSON.stringify({
        email: citizenEmail,
        password: 'completely-wrong-password',
      }),
    })

    assert.equal(res.status, 401)
    const body = await res.json()
    assert.equal(body.accessToken, undefined)
    assert.equal(res.headers.get('set-cookie'), null)
  })

  it('rejects an expired access token on GET /api/me with 401', async () => {
    const expiredToken = jwt.sign(
      { role: 'citizen', arrondissement_id: null },
      getJwtSecret(),
      { algorithm: 'HS256', subject: '1', expiresIn: -10 }
    )

    const res = await fetch(`${baseUrl}/api/me`, {
      headers: { Authorization: `Bearer ${expiredToken}` },
    })

    assert.equal(res.status, 401)
  })

  it('blocks a citizen from calling an agent route (403) and allows an agent (200)', async () => {
    const citizenRes = await fetch(`${baseUrl}/test-agent-only`, {
      headers: { Authorization: `Bearer ${citizenToken}` },
    })
    assert.equal(citizenRes.status, 403)

    const arrRes = await pool.query('SELECT id FROM arrondissements ORDER BY id ASC LIMIT 1')
    const arrId = arrRes.rows[0].id
    const hash = await bcrypt.hash(strongPassword, 12)
    await pool.query(
      `INSERT INTO users (email, password_hash, role, arrondissement_id)
       VALUES ($1, $2, 'agent', $3)`,
      [agentEmail, hash, arrId]
    )

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': uniqueTestIp(12),
      },
      body: JSON.stringify({ email: agentEmail, password: strongPassword }),
    })
    assert.equal(loginRes.status, 200)
    const { accessToken: agentToken } = await loginRes.json()

    const agentRes = await fetch(`${baseUrl}/test-agent-only`, {
      headers: { Authorization: `Bearer ${agentToken}` },
    })
    assert.equal(agentRes.status, 200)
    const agentBody = await agentRes.json()
    assert.equal(agentBody.role, 'agent')
    assert.equal(agentBody.arrondissement_id, arrId)
  })

  it('rotates refresh tokens and revokes them on logout', async () => {
    const refreshRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: citizenCookie },
    })
    assert.equal(refreshRes.status, 200)
    const refreshBody = await refreshRes.json()
    assert.ok(refreshBody.accessToken)
    const rotatedCookie = extractCookieValue(refreshRes.headers.get('set-cookie'), 'balaghcasa_refresh')
    assert.ok(rotatedCookie)
    assert.notEqual(rotatedCookie, citizenCookie)

    // Reusing the old cookie must fail
    const reuseRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: citizenCookie },
    })
    assert.equal(reuseRes.status, 401)

    // Logout revokes the rotated cookie
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Cookie: rotatedCookie },
    })
    assert.equal(logoutRes.status, 200)

    const afterLogoutRes = await fetch(`${baseUrl}/api/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: rotatedCookie },
    })
    assert.equal(afterLogoutRes.status, 401)
  })

  it('blocks register when ALLOW_SIGNUP is false', async () => {
    process.env.ALLOW_SIGNUP = 'false'
    try {
      const res = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': uniqueTestIp(13),
        },
        body: JSON.stringify({
          email: `blocked-${runId}@example.test`,
          password: strongPassword,
        }),
      })
      assert.equal(res.status, 403)
    } finally {
      process.env.ALLOW_SIGNUP = 'true'
    }
  })

  it('rate-limits login attempts in the database (429 after 10 tries)', async () => {
    const ip = uniqueTestIp(14)
    let lastStatus = 0
    for (let i = 0; i < 11; i++) {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': ip,
        },
        body: JSON.stringify({
          email: citizenEmail,
          password: 'wrong-password',
        }),
      })
      lastStatus = res.status
      if (i < 10) {
        assert.equal(res.status, 401, `attempt ${i + 1} should return 401`)
      } else {
        assert.equal(res.status, 429, 'attempt 11 should be rate-limited (429)')
        assert.ok(res.headers.get('retry-after'))
      }
    }
    assert.equal(lastStatus, 429)
  })
})
