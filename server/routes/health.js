import { Router } from 'express'
import pool from '../db.js'

const router = Router()

router.get('/health', async (_req, res, next) => {
  try {
    const result = await pool.query('SELECT PostGIS_Version() AS version')
    res.json({ ok: true, postgis: result.rows[0]?.version ?? null })
  } catch (err) {
    next(err)
  }
})

export default router
