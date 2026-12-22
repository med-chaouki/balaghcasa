import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pool from '../../server/db.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const geojsonPath = path.resolve(__dirname, '../../gis/arrondissements.geojson')

const raw = await fs.readFile(geojsonPath, 'utf8')
const collection = JSON.parse(raw)

if (collection.type !== 'FeatureCollection' || !Array.isArray(collection.features)) {
  throw new Error('gis/arrondissements.geojson is not a valid FeatureCollection')
}

const client = await pool.connect()
try {
  await client.query('BEGIN')

  for (const feature of collection.features) {
    const { osm_id, name_fr, name_ar } = feature.properties || {}
    if (typeof osm_id !== 'number' || !Number.isFinite(osm_id)) {
      throw new Error(`Invalid osm_id in feature: ${JSON.stringify(feature.properties)}`)
    }
    if (!feature.geometry) {
      throw new Error(`Missing geometry for osm_id=${osm_id}`)
    }

    await client.query(
      `INSERT INTO arrondissements (osm_id, name_fr, name_ar, geom)
       VALUES (
         $2,
         $3,
         $4,
         ST_Multi(
           ST_CollectionExtract(
             ST_MakeValid(
               ST_SetSRID(ST_GeomFromGeoJSON($1), 4326)
             ),
             3
           )
         )
       )
       ON CONFLICT (osm_id) DO UPDATE SET
         name_fr = EXCLUDED.name_fr,
         name_ar = EXCLUDED.name_ar,
         geom = EXCLUDED.geom`,
      [JSON.stringify(feature.geometry), osm_id, name_fr, name_ar]
    )
  }

  await client.query('COMMIT')
  console.log(`Upserted ${collection.features.length} arrondissement(s).`)
} catch (err) {
  await client.query('ROLLBACK')
  throw err
} finally {
  client.release()
  await pool.end()
}
