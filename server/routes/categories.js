import { Router } from 'express'
import pool from '../db.js'

const router = Router()

router.get('/categories', async (_req, res, next) => {
  try {
    const result = await pool.query(
      'SELECT id, code, name_fr, name_ar FROM categories ORDER BY id ASC'
    )
    res.json(result.rows)
  } catch (err) {
    next(err)
  }
})

export default router
