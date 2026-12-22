import { Router } from 'express'
import { z } from 'zod'
import pool from '../db.js'
import { requireAuth } from '../middleware/auth.js'

const router = Router()

const DEFAULT_PAGE = 1
const DEFAULT_LIMIT = 20
const MAX_LIMIT = 100
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const reopenSchema = z.object({
  note: z
    .string({ error: 'Une note est obligatoire pour rouvrir ce signalement.' })
    .trim()
    .min(1, 'Une note est obligatoire pour rouvrir ce signalement.')
    .max(1000, 'La note ne peut pas dépasser 1000 caractères.'),
})

function parsePositiveInt(rawValue, fallback, label, max = Number.MAX_SAFE_INTEGER) {
  if (rawValue === undefined || rawValue === null || String(rawValue).trim() === '') {
    return { value: fallback }
  }
  const str = String(rawValue).trim()
  if (!/^\d+$/.test(str)) {
    return { error: `${label} invalide.` }
  }
  const n = Number(str)
  if (!Number.isSafeInteger(n) || n <= 0) {
    return { error: `${label} invalide.` }
  }
  return { value: Math.min(n, max) }
}

function formatMyReport(row) {
  return {
    id: row.id,
    status: row.status,
    category_id: row.category_id,
    category: row.category_code,
    category_name_fr: row.category_name_fr,
    category_name_ar: row.category_name_ar,
    arrondissement_id: row.arrondissement_id,
    arrondissement_name_fr: row.arrondissement_name_fr,
    arrondissement_name_ar: row.arrondissement_name_ar,
    description: row.description,
    photo_url: row.photo_url,
    photo_approved: row.photo_approved,
    lat: row.lat,
    lng: row.lng,
    created_at: row.created_at,
  }
}

async function fetchOwnedReport(db, reportId, userId) {
  const res = await db.query(
    `SELECT
       r.id,
       r.status,
       r.category_id,
       c.code AS category_code,
       c.name_fr AS category_name_fr,
       c.name_ar AS category_name_ar,
       r.arrondissement_id,
       a.name_fr AS arrondissement_name_fr,
       a.name_ar AS arrondissement_name_ar,
       r.description,
       r.photo_url,
       r.photo_approved,
       ST_Y(r.geom)::float AS lat,
       ST_X(r.geom)::float AS lng,
       r.created_at
     FROM reports r
     JOIN categories c ON c.id = r.category_id
     JOIN arrondissements a ON a.id = r.arrondissement_id
     WHERE r.id = $1 AND r.user_id = $2
     LIMIT 1`,
    [reportId, userId]
  )
  return res.rows[0] || null
}

// Citizen-safe history: never return staff emails or actor IDs, only role and note.
async function fetchCitizenHistory(db, reportId) {
  const res = await db.query(
    `SELECT
       h.id,
       h.old_status,
       h.new_status,
       h.note,
       h.at,
       u.role AS actor_role
     FROM report_history h
     LEFT JOIN users u ON u.id = h.actor_id
     WHERE h.report_id = $1
     ORDER BY h.at ASC, h.id ASC`,
    [reportId]
  )
  return res.rows
}

// GET /api/me/reports: logged-in user's own reports, newest first, paginated.
router.get('/me/reports', requireAuth, async (req, res, next) => {
  try {
    const pageResult = parsePositiveInt(req.query.page, DEFAULT_PAGE, 'page')
    if (pageResult.error) {
      return res.status(400).json({ error: pageResult.error })
    }
    const limitResult = parsePositiveInt(req.query.limit, DEFAULT_LIMIT, 'limit', MAX_LIMIT)
    if (limitResult.error) {
      return res.status(400).json({ error: limitResult.error })
    }

    const page = pageResult.value
    const limit = limitResult.value
    const offset = (page - 1) * limit

    const countRes = await pool.query(
      'SELECT COUNT(*)::int AS total FROM reports WHERE user_id = $1',
      [req.user.id]
    )
    const total = countRes.rows[0]?.total || 0
    const totalPages = Math.max(1, Math.ceil(total / limit))

    const listRes = await pool.query(
      `SELECT
         r.id,
         r.status,
         r.category_id,
         c.code AS category_code,
         c.name_fr AS category_name_fr,
         c.name_ar AS category_name_ar,
         r.arrondissement_id,
         a.name_fr AS arrondissement_name_fr,
         a.name_ar AS arrondissement_name_ar,
         r.description,
         r.photo_url,
         r.photo_approved,
         ST_Y(r.geom)::float AS lat,
         ST_X(r.geom)::float AS lng,
         r.created_at
       FROM reports r
       JOIN categories c ON c.id = r.category_id
       JOIN arrondissements a ON a.id = r.arrondissement_id
       WHERE r.user_id = $1
       ORDER BY r.created_at DESC, r.id ASC
       LIMIT $2
       OFFSET $3`,
      [req.user.id, limit, offset]
    )

    return res.json({
      items: listRes.rows.map(formatMyReport),
      pagination: {
        page,
        limit,
        total,
        totalPages,
      },
    })
  } catch (err) {
    return next(err)
  }
})

// GET /api/me/reports/:id: owner-only report detail with photo (even unapproved) and role-only history.
router.get('/me/reports/:id', requireAuth, async (req, res, next) => {
  try {
    const reportId = req.params.id
    if (!UUID_REGEX.test(reportId)) {
      return res.status(400).json({ error: 'Identifiant de signalement invalide.' })
    }

    const report = await fetchOwnedReport(pool, reportId, req.user.id)
    if (!report) {
      return res.status(404).json({ error: 'Signalement introuvable.' })
    }

    const history = await fetchCitizenHistory(pool, reportId)
    return res.json({
      ...formatMyReport(report),
      history,
    })
  } catch (err) {
    return next(err)
  }
})

// POST /api/me/reports/:id/reopen: owner-only, only when status === 'resolved', note required.
router.post('/me/reports/:id/reopen', requireAuth, async (req, res, next) => {
  const reportId = req.params.id
  if (!UUID_REGEX.test(reportId)) {
    return res.status(400).json({ error: 'Identifiant de signalement invalide.' })
  }

  const parsed = reopenSchema.safeParse(req.body ?? {})
  if (!parsed.success) {
    return res.status(400).json({
      error: parsed.error.issues[0]?.message || 'Une note est obligatoire pour rouvrir ce signalement.',
    })
  }

  const { note } = parsed.data
  const client = await pool.connect()
  try {
    await client.query('BEGIN')

    const currentRes = await client.query(
      `SELECT id, status
       FROM reports
       WHERE id = $1 AND user_id = $2
       FOR UPDATE`,
      [reportId, req.user.id]
    )

    const current = currentRes.rows[0]
    if (!current) {
      await client.query('ROLLBACK')
      return res.status(404).json({ error: 'Signalement introuvable.' })
    }

    if (current.status !== 'resolved') {
      await client.query('ROLLBACK')
      return res.status(400).json({
        error: 'Seul un signalement résolu peut être rouvert.',
      })
    }

    await client.query(
      `UPDATE reports
       SET status = 'acknowledged'
       WHERE id = $1`,
      [reportId]
    )

    await client.query(
      `INSERT INTO report_history (report_id, actor_id, old_status, new_status, note)
       VALUES ($1, $2, 'resolved', 'acknowledged', $3)`,
      [reportId, req.user.id, note]
    )

    const updated = await fetchOwnedReport(client, reportId, req.user.id)
    const history = await fetchCitizenHistory(client, reportId)

    await client.query('COMMIT')

    return res.json({
      ...formatMyReport(updated),
      history,
    })
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    return next(err)
  } finally {
    client.release()
  }
})

export default router
