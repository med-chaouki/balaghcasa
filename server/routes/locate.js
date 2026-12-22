import { Router } from 'express'
import { z } from 'zod'
import pool from '../db.js'

const router = Router()

const coordSchema = (min, max) =>
  z
    .string()
    .trim()
    .min(1)
    .transform((val) => Number(val))
    .refine((num) => Number.isFinite(num) && num >= min && num <= max, {
      message: `must be a finite number between ${min} and ${max}`,
    })

const locateQuerySchema = z.object({
  lat: coordSchema(-90, 90),
  lng: coordSchema(-180, 180),
})

router.get('/locate', async (req, res, next) => {
  try {
    const parsed = locateQuerySchema.safeParse({
      lat: req.query.lat,
      lng: req.query.lng,
    })

    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid coordinates',
        details: parsed.error.flatten().fieldErrors,
      })
    }

    const { lat, lng } = parsed.data
    const result = await pool.query(
      `SELECT id, osm_id, name_fr, name_ar
       FROM arrondissements
       WHERE ST_Covers(geom, ST_SetSRID(ST_MakePoint($1, $2), 4326))
       LIMIT 1`,
      [lng, lat]
    )

    if (result.rows.length === 0) {
      return res.status(422).json({ error: 'outside covered area' })
    }

    return res.json(result.rows[0])
  } catch (err) {
    return next(err)
  }
})

export default router
