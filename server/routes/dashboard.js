import { Router } from 'express'
import { z } from 'zod'
import pool from '../db.js'
import { requireAuth, requireRole } from '../middleware/auth.js'

const router = Router()

const VALID_STATUSES = [
  'new',
  'acknowledged',
  'in_progress',
  'resolved',
  'rejected',
  'duplicate',
]

const OPEN_STATUSES = ['new', 'acknowledged', 'in_progress']
const HIDDEN_DEFAULT_HEAT_STATUSES = ['rejected', 'duplicate']

const ALLOWED_TRANSITIONS = {
  new: ['acknowledged', 'rejected', 'duplicate'],
  acknowledged: ['in_progress'],
  in_progress: ['resolved'],
  resolved: ['acknowledged'],
  rejected: [],
  duplicate: [],
}

const NOTE_REQUIRED_STATUSES = new Set(['rejected', 'duplicate'])

const DEFAULT_PAGE = 1
const DEFAULT_LIMIT = 20
const MAX_LIMIT = 100
const HEAT_MAX_POINTS = 5000
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/

const patchReportSchema = z.object({
  status: z.enum(VALID_STATUSES).optional(),
  note: z
    .union([z.string(), z.null(), z.undefined()])
    .optional()
    .transform((v) => {
      if (typeof v !== 'string') return null
      const trimmed = v.trim()
      return trimmed.length === 0 ? null : trimmed
    })
    .refine((v) => v === null || v.length <= 1000, {
      message: 'La note ne peut pas dépasser 1000 caractères.',
    }),
  photo_approved: z.boolean().optional(),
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

function parseStatuses(rawStatus) {
  if (rawStatus === undefined || rawStatus === null || String(rawStatus).trim() === '') {
    return { value: null }
  }
  const statuses = String(rawStatus)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (statuses.length === 0) return { value: null }
  for (const status of statuses) {
    if (!VALID_STATUSES.includes(status)) {
      return { error: `Statut invalide : ${status}.` }
    }
  }
  return { value: statuses }
}

function parseDateFilter(rawValue, label) {
  if (rawValue === undefined || rawValue === null || String(rawValue).trim() === '') {
    return { value: null }
  }
  const str = String(rawValue).trim()
  if (DATE_ONLY_REGEX.test(str)) {
    const [year, month, day] = str.split('-').map(Number)
    const parsed = new Date(Date.UTC(year, month - 1, day))
    if (
      parsed.getUTCFullYear() !== year ||
      parsed.getUTCMonth() !== month - 1 ||
      parsed.getUTCDate() !== day
    ) {
      return { error: `${label} invalide.` }
    }
    return { value: { raw: str, isDateOnly: true, timeMs: parsed.getTime() } }
  }
  const timeMs = Date.parse(str)
  if (!Number.isFinite(timeMs)) {
    return { error: `${label} invalide.` }
  }
  return { value: { raw: new Date(timeMs).toISOString(), isDateOnly: false, timeMs } }
}

async function resolveCategory(db, rawCategory) {
  const isNumericId = /^\d+$/.test(rawCategory)
  const res = isNumericId
    ? await db.query(
        'SELECT id, code, name_fr, name_ar FROM categories WHERE id = $1 LIMIT 1',
        [Number(rawCategory)]
      )
    : await db.query(
        'SELECT id, code, name_fr, name_ar FROM categories WHERE code = $1 LIMIT 1',
        [rawCategory]
      )
  return res.rows[0] || null
}

/**
 * Parses common dashboard/stats filters and enforces agent arrondissement scoping.
 * Returns either { status, error } or { conditions, params, hasStatusFilter }.
 */
async function buildFilterClause(req) {
  const conditions = []
  const params = []

  // Arrondissement scoping (server-enforced for agents).
  const rawArr =
    req.query.arrondissement !== undefined && String(req.query.arrondissement).trim() !== ''
      ? req.query.arrondissement
      : req.query.arrondissement_id

  const arrResult = parsePositiveInt(rawArr, null, 'arrondissement')
  if (arrResult.error) {
    return { status: 400, error: arrResult.error }
  }

  let effectiveArrondissementId = arrResult.value

  if (req.user.role === 'agent') {
    if (!Number.isInteger(req.user.arrondissement_id) || req.user.arrondissement_id <= 0) {
      return { status: 403, error: 'Arrondissement non assigné à ce compte agent.' }
    }
    if (
      effectiveArrondissementId !== null &&
      effectiveArrondissementId !== req.user.arrondissement_id
    ) {
      return { status: 403, error: 'Accès refusé pour cet arrondissement.' }
    }
    effectiveArrondissementId = req.user.arrondissement_id
  }

  if (effectiveArrondissementId !== null) {
    params.push(effectiveArrondissementId)
    conditions.push(`r.arrondissement_id = $${params.length}`)
  }

  // Category filter (code or numeric ID).
  if (req.query.category !== undefined && String(req.query.category).trim() !== '') {
    const category = await resolveCategory(pool, String(req.query.category).trim())
    if (!category) {
      return { status: 400, error: 'Catégorie invalide.' }
    }
    params.push(category.id)
    conditions.push(`r.category_id = $${params.length}`)
  }

  // Status filter (comma-separated).
  const statusResult = parseStatuses(req.query.status)
  if (statusResult.error) {
    return { status: 400, error: statusResult.error }
  }
  const hasStatusFilter = Boolean(statusResult.value)
  if (statusResult.value) {
    params.push(statusResult.value)
    conditions.push(`r.status = ANY($${params.length}::text[])`)
  }

  // Date range filters (support from/to and date_from/date_to).
  const rawFrom =
    req.query.from !== undefined && String(req.query.from).trim() !== ''
      ? req.query.from
      : req.query.date_from
  const rawTo =
    req.query.to !== undefined && String(req.query.to).trim() !== ''
      ? req.query.to
      : req.query.date_to

  const fromResult = parseDateFilter(rawFrom, 'Date de début')
  if (fromResult.error) {
    return { status: 400, error: fromResult.error }
  }
  const toResult = parseDateFilter(rawTo, 'Date de fin')
  if (toResult.error) {
    return { status: 400, error: toResult.error }
  }
  if (fromResult.value && toResult.value && fromResult.value.timeMs > toResult.value.timeMs) {
    return { status: 400, error: 'La date de début doit être antérieure à la date de fin.' }
  }

  if (fromResult.value) {
    params.push(fromResult.value.raw)
    conditions.push(
      fromResult.value.isDateOnly
        ? `r.created_at >= $${params.length}::date`
        : `r.created_at >= $${params.length}::timestamptz`
    )
  }

  if (toResult.value) {
    params.push(toResult.value.raw)
    conditions.push(
      toResult.value.isDateOnly
        ? `r.created_at < ($${params.length}::date + interval '1 day')`
        : `r.created_at <= $${params.length}::timestamptz`
    )
  }

  return { conditions, params, hasStatusFilter }
}

function formatDashboardReport(row) {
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
    duplicate_of: row.duplicate_of,
    is_demo: row.is_demo,
    lat: row.lat,
    lng: row.lng,
    created_at: row.created_at,
  }
}

async function fetchReportWithJoins(db, reportId) {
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
       r.duplicate_of,
       r.is_demo,
       ST_Y(r.geom)::float AS lat,
       ST_X(r.geom)::float AS lng,
       r.created_at
     FROM reports r
     JOIN categories c ON c.id = r.category_id
     JOIN arrondissements a ON a.id = r.arrondissement_id
     WHERE r.id = $1
     LIMIT 1`,
    [reportId]
  )
  return res.rows[0] || null
}

async function fetchReportHistory(db, reportId) {
  const res = await db.query(
    `SELECT
       h.id,
       h.report_id,
       h.actor_id,
       u.email AS actor_email,
       u.role AS actor_role,
       h.old_status,
       h.new_status,
       h.note,
       h.at
     FROM report_history h
     LEFT JOIN users u ON u.id = h.actor_id
     WHERE h.report_id = $1
     ORDER BY h.at ASC, h.id ASC`,
    [reportId]
  )
  return res.rows
}

// GET /api/dashboard/reports: paginated list, oldest open first, server-scoped for agents.
router.get(
  '/dashboard/reports',
  requireAuth,
  requireRole('agent', 'admin'),
  async (req, res, next) => {
    try {
      const pageResult = parsePositiveInt(req.query.page, DEFAULT_PAGE, 'page')
      if (pageResult.error) {
        return res.status(400).json({ error: pageResult.error })
      }
      const limitResult = parsePositiveInt(req.query.limit, DEFAULT_LIMIT, 'limit', MAX_LIMIT)
      if (limitResult.error) {
        return res.status(400).json({ error: limitResult.error })
      }

      const filter = await buildFilterClause(req)
      if (filter.error) {
        return res.status(filter.status).json({ error: filter.error })
      }

      const whereClause =
        filter.conditions.length > 0 ? `WHERE ${filter.conditions.join(' AND ')}` : ''
      const page = pageResult.value
      const limit = limitResult.value
      const offset = (page - 1) * limit

      const countRes = await pool.query(
        `SELECT COUNT(*)::int AS total
         FROM reports r
         ${whereClause}`,
        filter.params
      )
      const total = countRes.rows[0]?.total || 0
      const totalPages = Math.max(1, Math.ceil(total / limit))

      const listParams = [...filter.params, limit, offset]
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
           r.duplicate_of,
           r.is_demo,
           ST_Y(r.geom)::float AS lat,
           ST_X(r.geom)::float AS lng,
           r.created_at
         FROM reports r
         JOIN categories c ON c.id = r.category_id
         JOIN arrondissements a ON a.id = r.arrondissement_id
         ${whereClause}
         ORDER BY
           CASE WHEN r.status = ANY($${listParams.length + 1}::text[]) THEN 0 ELSE 1 END ASC,
           CASE WHEN r.status = ANY($${listParams.length + 1}::text[]) THEN r.created_at END ASC,
           r.created_at DESC,
           r.id ASC
         LIMIT $${listParams.length - 1}
         OFFSET $${listParams.length}`,
        [...listParams, OPEN_STATUSES]
      )

      return res.json({
        items: listRes.rows.map(formatDashboardReport),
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
  }
)

// GET /api/dashboard/reports/:id: single report detail with full report_history.
router.get(
  '/dashboard/reports/:id',
  requireAuth,
  requireRole('agent', 'admin'),
  async (req, res, next) => {
    try {
      const reportId = req.params.id
      if (!UUID_REGEX.test(reportId)) {
        return res.status(400).json({ error: 'Identifiant de signalement invalide.' })
      }

      const report = await fetchReportWithJoins(pool, reportId)
      if (!report) {
        return res.status(404).json({ error: 'Signalement introuvable.' })
      }

      if (req.user.role === 'agent' && report.arrondissement_id !== req.user.arrondissement_id) {
        return res.status(403).json({ error: 'Accès refusé pour cet arrondissement.' })
      }

      const history = await fetchReportHistory(pool, reportId)
      return res.json({
        ...formatDashboardReport(report),
        history,
      })
    } catch (err) {
      return next(err)
    }
  }
)

// PATCH /api/reports/:id: status transition, note, and/or photo approval in one transaction.
router.patch(
  '/reports/:id',
  requireAuth,
  requireRole('agent', 'admin'),
  async (req, res, next) => {
    const reportId = req.params.id
    if (!UUID_REGEX.test(reportId)) {
      return res.status(400).json({ error: 'Identifiant de signalement invalide.' })
    }

    const parsed = patchReportSchema.safeParse(req.body ?? {})
    if (!parsed.success) {
      return res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Données invalides.',
      })
    }

    const { status: requestedStatus, note, photo_approved: requestedPhotoApproved } = parsed.data

    const client = await pool.connect()
    try {
      await client.query('BEGIN')

      const currentRes = await client.query(
        `SELECT id, status, arrondissement_id, photo_url, photo_approved
         FROM reports
         WHERE id = $1
         FOR UPDATE`,
        [reportId]
      )

      const current = currentRes.rows[0]
      if (!current) {
        await client.query('ROLLBACK')
        return res.status(404).json({ error: 'Signalement introuvable.' })
      }

      if (req.user.role === 'agent' && current.arrondissement_id !== req.user.arrondissement_id) {
        await client.query('ROLLBACK')
        return res.status(403).json({ error: 'Accès refusé pour cet arrondissement.' })
      }

      const statusChanged = requestedStatus !== undefined && requestedStatus !== current.status
      const nextStatus = statusChanged ? requestedStatus : current.status

      if (statusChanged) {
        const allowed = ALLOWED_TRANSITIONS[current.status] || []
        if (!allowed.includes(nextStatus)) {
          await client.query('ROLLBACK')
          return res.status(400).json({
            error: `Transition de statut non autorisée : ${current.status} → ${nextStatus}.`,
          })
        }

        if (NOTE_REQUIRED_STATUSES.has(nextStatus) && !note) {
          await client.query('ROLLBACK')
          return res.status(400).json({
            error: 'Une note est obligatoire pour marquer ce signalement comme rejeté ou doublon.',
          })
        }
      }

      if (requestedPhotoApproved === true && !current.photo_url) {
        await client.query('ROLLBACK')
        return res.status(400).json({
          error: 'Ce signalement ne contient aucune photo à approuver.',
        })
      }

      const photoChanged =
        requestedPhotoApproved !== undefined && requestedPhotoApproved !== current.photo_approved
      const nextPhotoApproved =
        requestedPhotoApproved !== undefined ? requestedPhotoApproved : current.photo_approved

      if (!statusChanged && !photoChanged && !note) {
        await client.query('ROLLBACK')
        return res.status(400).json({
          error: 'Aucune modification fournie (statut, note ou photo).',
        })
      }

      if (statusChanged || photoChanged) {
        await client.query(
          `UPDATE reports
           SET status = $1,
               photo_approved = $2
           WHERE id = $3`,
          [nextStatus, nextPhotoApproved, reportId]
        )
      }

      const historyNote =
        note ||
        (photoChanged
          ? nextPhotoApproved
            ? 'Photo approuvée'
            : 'Photo masquée'
          : null)

      await client.query(
        `INSERT INTO report_history (report_id, actor_id, old_status, new_status, note)
         VALUES ($1, $2, $3, $4, $5)`,
        [reportId, req.user.id, current.status, nextStatus, historyNote]
      )

      const updated = await fetchReportWithJoins(client, reportId)
      const history = await fetchReportHistory(client, reportId)

      await client.query('COMMIT')

      return res.json({
        ...formatDashboardReport(updated),
        history,
      })
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      return next(err)
    } finally {
      client.release()
    }
  }
)

// GET /api/stats: counts by status and arrondissement + median days to resolve.
router.get('/stats', requireAuth, requireRole('agent', 'admin'), async (req, res, next) => {
  try {
    const filter = await buildFilterClause(req)
    if (filter.error) {
      return res.status(filter.status).json({ error: filter.error })
    }

    const whereClause =
      filter.conditions.length > 0 ? `WHERE ${filter.conditions.join(' AND ')}` : ''

    const statusSql = `
      SELECT r.status, COUNT(*)::int AS count
      FROM reports r
      ${whereClause}
      GROUP BY r.status
    `

    const arrSql = `
      SELECT
        r.arrondissement_id,
        a.name_fr,
        a.name_ar,
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE r.status = ANY($${filter.params.length + 1}::text[]))::int AS open_count,
        COUNT(*) FILTER (WHERE r.status = 'resolved')::int AS resolved_count
      FROM reports r
      JOIN arrondissements a ON a.id = r.arrondissement_id
      ${whereClause}
      GROUP BY r.arrondissement_id, a.name_fr, a.name_ar
      ORDER BY total DESC, a.name_fr ASC
    `

    const medianSql = `
      WITH resolved_durations AS (
        SELECT
          EXTRACT(EPOCH FROM (h.resolved_at - r.created_at)) / 86400.0 AS days_to_resolve
        FROM reports r
        JOIN (
          SELECT report_id, MAX(at) AS resolved_at
          FROM report_history
          WHERE new_status = 'resolved'
          GROUP BY report_id
        ) h ON h.report_id = r.id
        ${whereClause ? `${whereClause} AND` : 'WHERE'} r.status = 'resolved'
          AND h.resolved_at >= r.created_at
      )
      SELECT ROUND(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY days_to_resolve)::numeric, 2)::float AS median_days
      FROM resolved_durations
    `

    const [statusRes, arrRes, medianRes] = await Promise.all([
      pool.query(statusSql, filter.params),
      pool.query(arrSql, [...filter.params, OPEN_STATUSES]),
      pool.query(medianSql, filter.params),
    ])

    const byStatus = Object.fromEntries(VALID_STATUSES.map((s) => [s, 0]))
    let total = 0
    for (const row of statusRes.rows) {
      if (row.status in byStatus) {
        byStatus[row.status] = row.count
      }
      total += row.count
    }

    const openCount = OPEN_STATUSES.reduce((acc, s) => acc + (byStatus[s] || 0), 0)
    const rawMedian = medianRes.rows[0]?.median_days
    const medianDaysToResolve =
      rawMedian === null || rawMedian === undefined || !Number.isFinite(Number(rawMedian))
        ? null
        : Number(rawMedian)

    return res.json({
      total,
      open_count: openCount,
      by_status: byStatus,
      by_arrondissement: arrRes.rows,
      median_days_to_resolve: medianDaysToResolve,
    })
  } catch (err) {
    return next(err)
  }
})

// GET /api/stats/heat: heatmap points [lat, lng, intensity] for leaflet.heat.
router.get('/stats/heat', requireAuth, requireRole('agent', 'admin'), async (req, res, next) => {
  try {
    const filter = await buildFilterClause(req)
    if (filter.error) {
      return res.status(filter.status).json({ error: filter.error })
    }

    const conditions = [...filter.conditions]
    const params = [...filter.params]

    if (!filter.hasStatusFilter) {
      params.push(HIDDEN_DEFAULT_HEAT_STATUSES)
      conditions.push(`r.status <> ALL($${params.length}::text[])`)
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
    params.push(OPEN_STATUSES, HEAT_MAX_POINTS)

    const result = await pool.query(
      `SELECT
         ST_Y(r.geom)::float AS lat,
         ST_X(r.geom)::float AS lng,
         CASE
           WHEN r.status = ANY($${params.length - 1}::text[]) THEN 1.0
           WHEN r.status = 'resolved' THEN 0.5
           ELSE 0.3
         END::float AS intensity
       FROM reports r
       ${whereClause}
       ORDER BY r.created_at DESC
       LIMIT $${params.length}`,
      params
    )

    const points = result.rows.map((row) => [row.lat, row.lng, row.intensity])
    return res.json({
      points,
      count: points.length,
    })
  } catch (err) {
    return next(err)
  }
})

export default router
