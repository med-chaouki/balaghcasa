import crypto from 'node:crypto'
import bcrypt from 'bcryptjs'
import pool from '../server/db.js'
import { assertDevDatabase } from './assert-dev-db.js'

const DEMO_EMAIL = 'demo-data@balaghcasa.invalid'
const DEMO_PREFIX = 'DÉMO — Donnée fictive pour présentation'
const STATUSES = [
  'new',
  'acknowledged',
  'in_progress',
  'resolved',
  'rejected',
  'duplicate',
]
const STATUS_PATHS = {
  new: [],
  acknowledged: ['acknowledged'],
  in_progress: ['acknowledged', 'in_progress'],
  resolved: ['acknowledged', 'in_progress', 'resolved'],
  rejected: ['acknowledged', 'rejected'],
  duplicate: ['acknowledged', 'duplicate'],
}

async function findOrCreateDemoUser(client) {
  const existing = await client.query('SELECT id FROM users WHERE email = $1', [DEMO_EMAIL])
  if (existing.rows[0]) return existing.rows[0].id

  const inaccessiblePasswordHash = await bcrypt.hash(crypto.randomBytes(48).toString('hex'), 10)
  const inserted = await client.query(
    `INSERT INTO users (email, password_hash, role, arrondissement_id)
     VALUES ($1, $2, 'citizen', NULL)
     RETURNING id`,
    [DEMO_EMAIL, inaccessiblePasswordHash]
  )
  return inserted.rows[0].id
}

async function deleteDemoData(client) {
  await client.query('BEGIN')
  try {
    const deleted = await client.query(
      `DELETE FROM reports
       WHERE is_demo = true AND description LIKE $1
       RETURNING id`,
      [`${DEMO_PREFIX}%`]
    )
    const removedUser = await client.query(
      `DELETE FROM users u
       WHERE u.email = $1
         AND NOT EXISTS (SELECT 1 FROM reports r WHERE r.user_id = u.id)`,
      [DEMO_EMAIL]
    )
    await client.query('COMMIT')
    return { reports: deleted.rowCount, users: removedUser.rowCount }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  }
}

async function createDemoData(client) {
  const alreadyCreated = await client.query(
    `SELECT count(*)::int AS count
     FROM reports
     WHERE is_demo = true AND description LIKE $1`,
    [`${DEMO_PREFIX}%`]
  )
  if (alreadyCreated.rows[0].count > 0) {
    throw new Error('DÉMO reports already exist. Run "npm run demo-data:delete" before recreating them.')
  }

  const arrondissements = await client.query(`
    SELECT
      id,
      name_fr,
      ST_X(ST_PointOnSurface(geom))::float AS lng,
      ST_Y(ST_PointOnSurface(geom))::float AS lat
    FROM arrondissements
    ORDER BY name_fr ASC
  `)
  if (arrondissements.rows.length !== 16) {
    throw new Error(`Expected 16 arrondissements; found ${arrondissements.rows.length}. No demo reports were created.`)
  }

  const categories = await client.query('SELECT id, code FROM categories ORDER BY code ASC')
  if (categories.rows.length < 5) {
    throw new Error(`Expected at least 5 categories; found ${categories.rows.length}. No demo reports were created.`)
  }

  await client.query('BEGIN')
  try {
    const userId = await findOrCreateDemoUser(client)
    const demoReportIds = []

    for (let index = 0; index < arrondissements.rows.length; index += 1) {
      const arrondissement = arrondissements.rows[index]
      const category = categories.rows[index % categories.rows.length]
      const status = STATUSES[index % STATUSES.length]
      const duplicateOf = status === 'duplicate' ? demoReportIds.at(-1) || null : null
      const description = `${DEMO_PREFIX}. Exemple fictif de ${category.code} dans l’arrondissement ${arrondissement.name_fr}. Aucun incident réel.`

      const inserted = await client.query(
        `INSERT INTO reports (
           client_uuid, user_id, category_id, arrondissement_id, description,
           photo_url, photo_approved, status, duplicate_of, is_demo, geom, created_at
         )
         VALUES (
           $1, $2, $3, $4, $5, NULL, false, 'new', NULL, true,
           ST_SetSRID(ST_MakePoint($6, $7), 4326),
           NOW() - ($8::int * INTERVAL '1 day')
         )
         RETURNING id`,
        [
          crypto.randomUUID(),
          userId,
          category.id,
          arrondissement.id,
          description,
          arrondissement.lng,
          arrondissement.lat,
          index,
        ]
      )
      const reportId = inserted.rows[0].id
      demoReportIds.push(reportId)

      await client.query(
        `INSERT INTO report_history (report_id, actor_id, old_status, new_status, note)
         VALUES ($1, $2, NULL, 'new', 'DÉMO — Création fictive.')`,
        [reportId, userId]
      )

      let oldStatus = 'new'
      for (const nextStatus of STATUS_PATHS[status]) {
        await client.query(
          `UPDATE reports
           SET status = $2,
               duplicate_of = CASE WHEN $2 = 'duplicate' THEN $3::uuid ELSE duplicate_of END
           WHERE id = $1`,
          [reportId, nextStatus, duplicateOf]
        )
        await client.query(
          `INSERT INTO report_history (report_id, actor_id, old_status, new_status, note)
           VALUES ($1, $2, $3, $4, 'DÉMO — Étape fictive de présentation.')`,
          [reportId, userId, oldStatus, nextStatus]
        )
        oldStatus = nextStatus
      }
    }

    await client.query('COMMIT')
    return { reports: demoReportIds.length, arrondissements: arrondissements.rows.length }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  }
}

async function verifyDemoData(client) {
  const result = await client.query(
    `SELECT
       count(*)::int AS reports,
       count(DISTINCT r.arrondissement_id)::int AS arrondissements,
       count(DISTINCT r.category_id)::int AS categories,
       count(DISTINCT r.status)::int AS statuses,
       bool_and(r.is_demo AND left(r.description, length($1)) = $1 AND ST_Covers(a.geom, r.geom)) AS all_marked_inside
     FROM reports r
     JOIN arrondissements a ON a.id = r.arrondissement_id
     WHERE r.is_demo AND r.description LIKE $1 || '%'`,
    [DEMO_PREFIX]
  )
  const summary = result.rows[0]
  if (
    summary.reports !== 16 ||
    summary.arrondissements !== 16 ||
    summary.categories < 5 ||
    summary.statuses < 5 ||
    summary.all_marked_inside !== true
  ) {
    throw new Error('DÉMO data verification failed. Expected 16 marked reports inside 16 arrondissements with varied categories and statuses.')
  }
  return summary
}

async function main() {
  await assertDevDatabase(pool)
  const client = await pool.connect()
  try {
    if (process.argv.includes('--delete')) {
      const result = await deleteDemoData(client)
      console.log(`Deleted ${result.reports} DÉMO reports and ${result.users} unused DÉMO account.`)
      return
    }
    if (process.argv.includes('--verify')) {
      const result = await verifyDemoData(client)
      console.log(`Verified ${result.reports} DÉMO reports in ${result.arrondissements} arrondissements, across ${result.categories} categories and ${result.statuses} statuses; all are inside their assigned boundaries.`)
      return
    }
    const result = await createDemoData(client)
    console.log(`Created ${result.reports} DÉMO reports across ${result.arrondissements} arrondissements. Use "npm run demo-data:delete" to remove them.`)
  } finally {
    client.release()
    await pool.end()
  }
}

main().catch((error) => {
  console.error(error?.message || 'Demo data operation failed.')
  process.exitCode = 1
})
