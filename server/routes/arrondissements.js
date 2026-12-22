import { Router } from 'express'
import pool from '../db.js'

const router = Router()

router.get('/arrondissements', async (_req, res, next) => {
  try {
    const result = await pool.query(`
      SELECT jsonb_build_object(
        'type', 'FeatureCollection',
        'features', COALESCE(
          jsonb_agg(
            jsonb_build_object(
              'type', 'Feature',
              'id', id,
              'properties', jsonb_build_object(
                'id', id,
                'osm_id', osm_id,
                'name_fr', name_fr,
                'name_ar', name_ar
              ),
              'geometry', ST_AsGeoJSON(geom)::jsonb
            )
            ORDER BY name_fr ASC
          ),
          '[]'::jsonb
        )
      ) AS feature_collection
      FROM arrondissements
    `)
    res.json(result.rows[0].feature_collection)
  } catch (err) {
    next(err)
  }
})

export default router
