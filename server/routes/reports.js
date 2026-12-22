import { Router } from 'express'
import { z } from 'zod'
import pool from '../db.js'
import { requireAuth } from '../middleware/auth.js'
import { rateLimit } from '../middleware/rateLimit.js'
import { isAllowedCloudinaryUrl } from '../cloudinary.js'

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
const HIDDEN_PUBLIC_STATUSES = ['rejected', 'duplicate']
const NEARBY_RADIUS_METERS = 30
const DEFAULT_LIMIT = 500
const MAX_LIMIT = 1000

const createReportLimiter = rateLimit({
  action: 'create_report',
  windowMs: 15 * 60 * 1000,
  max: 10,
})

const queryCoord = (min, max) =>
  z
    .string()
    .trim()
    .min(1)
    .transform((val) => Number(val))
    .refine((num) => Number.isFinite(num) && num >= min && num <= max, {
      message: `must be a finite number between ${min} and ${max}`,
    })

const bodyCoord = (min, max) =>
  z.preprocess(
    (val) => (typeof val === 'string' && val.trim() !== '' ? Number(val) : val),
    z.number().finite().min(min).max(max)
  )

const nearbyQuerySchema = z.object({
  lat: queryCoord(-90, 90),
  lng: queryCoord(-180, 180),
  category: z.string().trim().min(1).max(64),
})

const createReportSchema = z.object({
  category: z
    .union([z.string().trim().min(1).max(64), z.number().int().positive()])
    .transform((v) => String(v)),
  lat: bodyCoord(-90, 90),
  lng: bodyCoord(-180, 180),
  description: z
    .union([z.string(), z.null(), z.undefined()])
    .transform((v) => (typeof v === 'string' ? v.trim() : ''))
    .refine((v) => v.length <= 500, {
      message: 'La description ne peut pas dépasser 500 caractères.',
    })
    .transform((v) => (v.length === 0 ? null : v)),
  photo_url: z
    .union([z.string(), z.null(), z.undefined()])
    .transform((v) => {
      if (typeof v !== 'string') return null
      const trimmed = v.trim()
      return trimmed.length === 0 ? null : trimmed
    }),
  client_uuid: z.string().uuid('client_uuid invalide.'),
})

function parseBbox(rawBbox) {
  if (rawBbox === undefined || rawBbox === null || String(rawBbox).trim() === '') {
    return { value: null }
  }
  const parts = String(rawBbox).split(',').map((s) => s.trim())
  if (parts.length !== 4 || parts.some((p) => p === '')) {
    return { error: 'bbox invalide (format attendu : minLng,minLat,maxLng,maxLat).' }
  }
  const nums = parts.map(Number)
  if (nums.some((n) => !Number.isFinite(n))) {
    return { error: 'bbox invalide.' }
  }
  const [minLng, minLat, maxLng, maxLat] = nums
  if (minLng < -180 || maxLng > 180 || minLat < -90 || maxLat > 90) {
    return { error: 'bbox hors limites géographiques.' }
  }
  if (minLng > maxLng || minLat > maxLat) {
    return { error: 'bbox invalide (bornes inversées).' }
  }
  return { value: [minLng, minLat, maxLng, maxLat] }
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

function parseLimit(rawLimit) {
  if (rawLimit === undefined || rawLimit === null || String(rawLimit).trim() === '') {
    return { value: DEFAULT_LIMIT }
  }
  const n = Number(rawLimit)
  if (!Number.isInteger(n) || n <= 0) {
    return { error: 'limit invalide.' }
  }
  return { value: Math.min(n, MAX_LIMIT) }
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

function formatCreatedReport(row) {
  return {
    id: row.id,
    client_uuid: row.client_uuid,
    status: row.status,
    category: row.category_code,
    category_id: row.category_id,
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

async function fetchReportByClientUuid(db, clientUuid) {
  const res = await db.query(
    `SELECT
       r.id,
       r.client_uuid,
       r.user_id,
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
     WHERE r.client_uuid = $1
     LIMIT 1`,
    [clientUuid]
  )
  return res.rows[0] || null
}

// Public: open reports of the same category within 30 m (no user identity, no unapproved photo).
router.get('/reports/nearby', async (req, res, next) => {
  try {
    const parsed = nearbyQuerySchema.safeParse({
      lat: req.query.lat,
      lng: req.query.lng,
      category: req.query.category,
    })

    if (!parsed.success) {
      return res.status(400).json({
        error: 'Paramètres invalides.',
        details: parsed.error.flatten().fieldErrors,
      })
    }

    const { lat, lng, category: rawCategory } = parsed.data
    const category = await resolveCategory(pool, rawCategory)
    if (!category) {
      return res.status(400).json({ error: 'Catégorie invalide.' })
    }

    const result = await pool.query(
      `SELECT
         r.id,
         r.status,
         c.code AS category,
         c.name_fr AS category_name_fr,
         c.name_ar AS category_name_ar,
         r.description,
         CASE WHEN r.photo_approved THEN r.photo_url ELSE NULL END AS photo_url,
         r.photo_approved,
         ST_Y(r.geom)::float AS lat,
         ST_X(r.geom)::float AS lng,
         ROUND(
           ST_Distance(
             r.geom::geography,
             ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography
           )::numeric,
           1
         )::float AS distance_m,
         r.created_at
       FROM reports r
       JOIN categories c ON c.id = r.category_id
       WHERE r.category_id = $3
         AND r.status = ANY($4::text[])
         AND ST_DWithin(
           r.geom::geography,
           ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
           $5
         )
       ORDER BY distance_m ASC, r.created_at DESC
       LIMIT 20`,
      [lng, lat, category.id, OPEN_STATUSES, NEARBY_RADIUS_METERS]
    )

    const sanitized = result.rows.map((row) => {
      const item = {
        id: row.id,
        status: row.status,
        category: row.category,
        category_name_fr: row.category_name_fr,
        category_name_ar: row.category_name_ar,
        description: row.description,
        photo_approved: row.photo_approved,
        lat: row.lat,
        lng: row.lng,
        distance_m: row.distance_m,
        created_at: row.created_at,
      }
      if (row.photo_approved && row.photo_url) {
        item.photo_url = row.photo_url
      }
      return item
    })

    return res.json(sanitized)
  } catch (err) {
    return next(err)
  }
})

// Public GeoJSON feed: no user identity, and no photo unless photo_approved is true.
router.get('/reports', async (req, res, next) => {
  try {
    const bboxResult = parseBbox(req.query.bbox)
    if (bboxResult.error) {
      return res.status(400).json({ error: bboxResult.error })
    }

    const statusResult = parseStatuses(req.query.status)
    if (statusResult.error) {
      return res.status(400).json({ error: statusResult.error })
    }

    const limitResult = parseLimit(req.query.limit)
    if (limitResult.error) {
      return res.status(400).json({ error: limitResult.error })
    }

    const conditions = []
    const params = [HIDDEN_PUBLIC_STATUSES]
    conditions.push(`r.status <> ALL($1::text[])`)

    if (bboxResult.value) {
      const [minLng, minLat, maxLng, maxLat] = bboxResult.value
      params.push(minLng, minLat, maxLng, maxLat)
      const i = params.length - 3
      conditions.push(`r.geom && ST_MakeEnvelope($${i}, $${i + 1}, $${i + 2}, $${i + 3}, 4326)`)
    }

    if (statusResult.value) {
      params.push(statusResult.value)
      conditions.push(`r.status = ANY($${params.length}::text[])`)
    }

    if (req.query.category !== undefined && String(req.query.category).trim() !== '') {
      const category = await resolveCategory(pool, String(req.query.category).trim())
      if (!category) {
        return res.status(400).json({ error: 'Catégorie invalide.' })
      }
      params.push(category.id)
      conditions.push(`r.category_id = $${params.length}`)
    }

    params.push(limitResult.value)
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''

    const sql = `
      WITH filtered AS (
        SELECT
          r.id,
          r.status,
          c.code AS category,
          c.name_fr AS category_name_fr,
          c.name_ar AS category_name_ar,
          r.arrondissement_id,
          a.name_fr AS arrondissement_name_fr,
          a.name_ar AS arrondissement_name_ar,
          r.description,
          r.photo_approved,
          CASE WHEN r.photo_approved THEN r.photo_url ELSE NULL END AS photo_url,
          r.geom,
          r.created_at
        FROM reports r
        JOIN categories c ON c.id = r.category_id
        JOIN arrondissements a ON a.id = r.arrondissement_id
        ${whereClause}
        ORDER BY r.created_at DESC
        LIMIT $${params.length}
      )
      SELECT jsonb_build_object(
        'type', 'FeatureCollection',
        'features', COALESCE(
          jsonb_agg(
            jsonb_build_object(
              'type', 'Feature',
              'id', f.id,
              'properties', jsonb_build_object(
                'id', f.id,
                'status', f.status,
                'category', f.category,
                'category_name_fr', f.category_name_fr,
                'category_name_ar', f.category_name_ar,
                'arrondissement_id', f.arrondissement_id,
                'arrondissement_name_fr', f.arrondissement_name_fr,
                'arrondissement_name_ar', f.arrondissement_name_ar,
                'description', f.description,
                'photo_approved', f.photo_approved,
                'created_at', f.created_at
              ) || CASE
                WHEN f.photo_approved AND f.photo_url IS NOT NULL
                THEN jsonb_build_object('photo_url', f.photo_url)
                ELSE '{}'::jsonb
              END,
              'geometry', ST_AsGeoJSON(f.geom)::jsonb
            )
            ORDER BY f.created_at DESC
          ),
          '[]'::jsonb
        )
      ) AS feature_collection
      FROM filtered f
    `

    const result = await pool.query(sql, params)
    return res.json(result.rows[0].feature_collection)
  } catch (err) {
    return next(err)
  }
})

// Authenticated (any role): create a report with idempotent client_uuid.
router.post('/reports', requireAuth, createReportLimiter, async (req, res, next) => {
  const parsed = createReportSchema.safeParse({
    category: req.body?.category,
    lat: req.body?.lat,
    lng: req.body?.lng,
    description: req.body?.description,
    photo_url: req.body?.photo_url,
    client_uuid: req.body?.client_uuid,
  })

  if (!parsed.success) {
    return res.status(400).json({
      error: parsed.error.issues[0]?.message || 'Données invalides.',
    })
  }

  const { category: rawCategory, lat, lng, description, photo_url: photoUrl, client_uuid: clientUuid } =
    parsed.data

  if (photoUrl !== null && !isAllowedCloudinaryUrl(photoUrl)) {
    return res.status(400).json({
      error: 'URL de photo invalide : seule une image du dossier Cloudinary autorisé est acceptée.',
    })
  }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')

    // Fast path for repeated client_uuid before inserting.
    const existing = await fetchReportByClientUuid(client, clientUuid)
    if (existing) {
      await client.query('COMMIT')
      if (existing.user_id !== req.user.id) {
        return res.status(409).json({ error: 'Identifiant client déjà utilisé.' })
      }
      return res.status(200).json(formatCreatedReport(existing))
    }

    const category = await resolveCategory(client, rawCategory)
    if (!category) {
      await client.query('ROLLBACK')
      return res.status(400).json({ error: 'Catégorie invalide.' })
    }

    const arrRes = await client.query(
      `SELECT id, name_fr, name_ar
       FROM arrondissements
       WHERE ST_Covers(geom, ST_SetSRID(ST_MakePoint($1, $2), 4326))
       LIMIT 1`,
      [lng, lat]
    )

    if (arrRes.rows.length === 0) {
      await client.query('ROLLBACK')
      return res.status(422).json({ error: 'Position hors de la zone couverte.' })
    }

    const arr = arrRes.rows[0]

    const insertRes = await client.query(
      `INSERT INTO reports (
         client_uuid,
         user_id,
         category_id,
         arrondissement_id,
         description,
         photo_url,
         photo_approved,
         status,
         geom
       )
       VALUES ($1, $2, $3, $4, $5, $6, false, 'new', ST_SetSRID(ST_MakePoint($7, $8), 4326))
       RETURNING
         id,
         client_uuid,
         status,
         category_id,
         arrondissement_id,
         description,
         photo_url,
         photo_approved,
         ST_Y(geom)::float AS lat,
         ST_X(geom)::float AS lng,
         created_at`,
      [clientUuid, req.user.id, category.id, arr.id, description, photoUrl, lng, lat]
    )

    const created = insertRes.rows[0]

    await client.query(
      `INSERT INTO report_history (report_id, actor_id, old_status, new_status, note)
       VALUES ($1, $2, NULL, 'new', 'Signalement créé')`,
      [created.id, req.user.id]
    )

    await client.query('COMMIT')

    return res.status(201).json(
      formatCreatedReport({
        ...created,
        category_code: category.code,
        category_name_fr: category.name_fr,
        category_name_ar: category.name_ar,
        arrondissement_name_fr: arr.name_fr,
        arrondissement_name_ar: arr.name_ar,
      })
    )
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    if (err?.code === '23505') {
      // Handle concurrent duplicate client_uuid race cleanly.
      try {
        const existing = await fetchReportByClientUuid(pool, clientUuid)
        if (existing) {
          if (existing.user_id !== req.user.id) {
            return res.status(409).json({ error: 'Identifiant client déjà utilisé.' })
          }
          return res.status(200).json(formatCreatedReport(existing))
        }
      } catch {
        // Fall through to generic error handler.
      }
    }
    return next(err)
  } finally {
    client.release()
  }
})

export default router
