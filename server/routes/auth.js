import crypto from 'node:crypto'
import { Router } from 'express'
import bcrypt from 'bcryptjs'
import { z } from 'zod'
import pool from '../db.js'
import { requireAuth, signAccessToken } from '../middleware/auth.js'
import { rateLimit } from '../middleware/rateLimit.js'

const router = Router()

const BCRYPT_ROUNDS = 12
const REFRESH_COOKIE_NAME = 'balaghcasa_refresh'
const REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('dummy-password-for-timing-protection', BCRYPT_ROUNDS)

const REFRESH_COOKIE_OPTIONS = {
  httpOnly: true,
  secure: true,
  sameSite: 'strict',
  path: '/api/auth',
}

const registerSchema = z.object({
  email: z.string().trim().toLowerCase().email('Adresse e-mail invalide.').max(254),
  password: z
    .string()
    .min(8, 'Le mot de passe doit contenir au moins 8 caractères.')
    .max(128, 'Le mot de passe est trop long.'),
})

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Adresse e-mail invalide.').max(254),
  password: z.string().min(1, 'Mot de passe requis.').max(128),
})

const registerLimiter = rateLimit({
  action: 'register',
  windowMs: 15 * 60 * 1000,
  max: 5,
})

const loginLimiter = rateLimit({
  action: 'login',
  windowMs: 15 * 60 * 1000,
  max: 10,
})

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex')
}

function generateRefreshToken() {
  return crypto.randomBytes(32).toString('base64url')
}

function formatUser(row) {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    arrondissement_id: row.arrondissement_id ?? null,
    ...(row.arrondissement_name_fr !== undefined
      ? {
          arrondissement_name_fr: row.arrondissement_name_fr ?? null,
          arrondissement_name_ar: row.arrondissement_name_ar ?? null,
        }
      : {}),
  }
}

async function createAndSetRefreshToken(db, userId, res) {
  const rawToken = generateRefreshToken()
  const tokenHash = hashToken(rawToken)
  const expiresAt = new Date(Date.now() + REFRESH_TTL_MS)

  await db.query(
    `INSERT INTO refresh_tokens (user_id, token_hash, expires_at)
     VALUES ($1, $2, $3)`,
    [userId, tokenHash, expiresAt]
  )

  res.cookie(REFRESH_COOKIE_NAME, rawToken, {
    ...REFRESH_COOKIE_OPTIONS,
    maxAge: REFRESH_TTL_MS,
  })
}

router.post('/auth/register', registerLimiter, async (req, res, next) => {
  try {
    if (process.env.ALLOW_SIGNUP !== 'true') {
      return res.status(403).json({ error: 'Les inscriptions sont actuellement fermées.' })
    }

    const parsed = registerSchema.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Données invalides.',
      })
    }

    const { email, password } = parsed.data
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS)

    // Always create a citizen; ignore any role or arrondissement_id sent by the client.
    const insertRes = await pool.query(
      `INSERT INTO users (email, password_hash, role, arrondissement_id)
       VALUES ($1, $2, 'citizen', NULL)
       RETURNING id, email, role, arrondissement_id`,
      [email, passwordHash]
    )

    const user = insertRes.rows[0]
    await createAndSetRefreshToken(pool, user.id, res)
    const accessToken = signAccessToken(user)

    return res.status(201).json({ accessToken, user: formatUser(user) })
  } catch (err) {
    if (err?.code === '23505') {
      return res.status(409).json({ error: 'Cette adresse e-mail est déjà utilisée.' })
    }
    return next(err)
  }
})

router.post('/auth/login', loginLimiter, async (req, res, next) => {
  try {
    const parsed = loginSchema.safeParse(req.body)
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Identifiants invalides.',
      })
    }

    const { email, password } = parsed.data
    const result = await pool.query(
      `SELECT id, email, password_hash, role, arrondissement_id
       FROM users
       WHERE email = $1`,
      [email]
    )

    const user = result.rows[0]
    const passwordValid = await bcrypt.compare(
      password,
      user ? user.password_hash : DUMMY_PASSWORD_HASH
    )

    if (!user || !passwordValid) {
      return res.status(401).json({ error: 'Identifiants invalides.' })
    }

    await createAndSetRefreshToken(pool, user.id, res)
    const accessToken = signAccessToken(user)

    return res.json({ accessToken, user: formatUser(user) })
  } catch (err) {
    return next(err)
  }
})

router.post('/auth/refresh', async (req, res, next) => {
  const rawToken = req.cookies?.[REFRESH_COOKIE_NAME]
  if (!rawToken || typeof rawToken !== 'string') {
    return res.status(401).json({ error: 'Session expirée.' })
  }

  const tokenHash = hashToken(rawToken)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')

    const result = await client.query(
      `SELECT
         rt.id AS token_id,
         rt.expires_at,
         rt.revoked_at,
         u.id,
         u.email,
         u.role,
         u.arrondissement_id
       FROM refresh_tokens rt
       JOIN users u ON u.id = rt.user_id
       WHERE rt.token_hash = $1
       FOR UPDATE`,
      [tokenHash]
    )

    const row = result.rows[0]
    if (!row || row.revoked_at !== null || new Date(row.expires_at) <= new Date()) {
      await client.query('ROLLBACK')
      res.clearCookie(REFRESH_COOKIE_NAME, REFRESH_COOKIE_OPTIONS)
      return res.status(401).json({ error: 'Session expirée.' })
    }

    await client.query('UPDATE refresh_tokens SET revoked_at = now() WHERE id = $1', [
      row.token_id,
    ])
    await createAndSetRefreshToken(client, row.id, res)

    await client.query('COMMIT')

    const user = {
      id: row.id,
      email: row.email,
      role: row.role,
      arrondissement_id: row.arrondissement_id,
    }
    const accessToken = signAccessToken(user)

    return res.json({ accessToken, user: formatUser(user) })
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    return next(err)
  } finally {
    client.release()
  }
})

router.post('/auth/logout', async (req, res, next) => {
  try {
    const rawToken = req.cookies?.[REFRESH_COOKIE_NAME]
    if (rawToken && typeof rawToken === 'string') {
      await pool.query(
        `UPDATE refresh_tokens
         SET revoked_at = now()
         WHERE token_hash = $1 AND revoked_at IS NULL`,
        [hashToken(rawToken)]
      )
    }

    res.clearCookie(REFRESH_COOKIE_NAME, REFRESH_COOKIE_OPTIONS)
    return res.json({ ok: true })
  } catch (err) {
    return next(err)
  }
})

router.get('/me', requireAuth, async (req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT
         u.id,
         u.email,
         u.role,
         u.arrondissement_id,
         a.name_fr AS arrondissement_name_fr,
         a.name_ar AS arrondissement_name_ar
       FROM users u
       LEFT JOIN arrondissements a ON a.id = u.arrondissement_id
       WHERE u.id = $1`,
      [req.user.id]
    )

    if (result.rows.length === 0) {
      return res.status(401).json({ error: 'Utilisateur introuvable.' })
    }

    return res.json(formatUser(result.rows[0]))
  } catch (err) {
    return next(err)
  }
})

export default router
