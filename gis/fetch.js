import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import osmtogeojson from 'osmtogeojson'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const outputPath = path.join(__dirname, 'arrondissements.geojson')

const OVERPASS_ENDPOINTS = [
  'https://lz4.overpass-api.de/api/interpreter',
  'https://z.overpass-api.de/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
]

const QUERY = `[out:json][timeout:60];
relation["network"="Arrondissements de la Commune de Casablanca / Maroc"];
out geom;`

function parseOsmId(feature) {
  const raw = feature?.id ?? feature?.properties?.id
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw === 'string') {
    const match = raw.match(/(\d+)$/)
    if (match) return Number(match[1])
  }
  return null
}

async function fetchOverpass() {
  let lastError
  for (const url of OVERPASS_ENDPOINTS) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          'Accept': 'application/json',
          'User-Agent': 'balaghcasa/1.0 (https://github.com/med-chaouki/balaghcasa)',
        },
        body: new URLSearchParams({ data: QUERY }).toString(),
        signal: AbortSignal.timeout(70000),
      })
      const text = await res.text()
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} from ${url}: ${text.slice(0, 160).replace(/\s+/g, ' ')}`)
      }
      if (!text.trim().startsWith('{')) {
        throw new Error(`Non-JSON response from ${url}: ${text.slice(0, 160).replace(/\s+/g, ' ')}`)
      }
      const data = JSON.parse(text)
      console.log(`Fetched from ${url}`)
      return data
    } catch (err) {
      lastError = err
      console.warn(`Overpass request failed on ${url}: ${err.message}`)
    }
  }
  throw lastError
}

const osmData = await fetchOverpass()
const relations = (osmData.elements || []).filter((el) => el.type === 'relation')
console.log(`Received ${relations.length} OSM relation(s).`)

const rawGeoJson = osmtogeojson(osmData)
const features = (rawGeoJson.features || [])
  .filter((f) => String(f.id || '').startsWith('relation/'))
  .map((f) => {
    const props = f.properties || {}
    const osm_id = parseOsmId(f)
    const name_fr = (props['name:fr'] ?? '').trim() || null
    const name_ar = (props['name:ar'] ?? '').trim() || null
    return {
      type: 'Feature',
      properties: {
        osm_id,
        name_fr,
        name_ar,
      },
      geometry: f.geometry,
    }
  })
  .sort((a, b) => (a.properties.osm_id ?? 0) - (b.properties.osm_id ?? 0))

const collection = {
  type: 'FeatureCollection',
  features,
}

await fs.writeFile(outputPath, JSON.stringify(collection, null, 2) + '\n', 'utf8')
console.log(`Saved ${features.length} feature(s) to ${outputPath}`)

const issues = []
if (features.length !== 16) {
  issues.push(`Expected 16 features, got ${features.length}`)
}

for (const f of features) {
  const { osm_id, name_fr, name_ar } = f.properties
  const geomType = f.geometry?.type
  if (typeof osm_id !== 'number' || !Number.isFinite(osm_id)) {
    issues.push(`Feature missing numeric osm_id: ${JSON.stringify(f.properties)}`)
  }
  if (geomType !== 'Polygon' && geomType !== 'MultiPolygon') {
    issues.push(`osm_id=${osm_id} has geometry type ${geomType}`)
  }
  if (!name_fr) {
    issues.push(`osm_id=${osm_id} missing name:fr`)
  }
  if (!name_ar) {
    issues.push(`osm_id=${osm_id} missing name:ar`)
  }
}

console.log('\nFeatures summary:')
for (const f of features) {
  const { osm_id, name_fr, name_ar } = f.properties
  console.log(`  - ${osm_id} | ${f.geometry?.type} | fr=${name_fr ?? 'MISSING'} | ar=${name_ar ?? 'MISSING'}`)
}

if (issues.length > 0) {
  console.error('\nValidation issues found:')
  for (const issue of issues) console.error(`  ! ${issue}`)
  process.exitCode = 1
} else {
  console.log('\nValidation passed: 16 Polygon/MultiPolygon features with osm_id, name_fr, and name_ar.')
}
