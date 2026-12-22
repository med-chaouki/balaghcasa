import assert from 'node:assert/strict'
import test from 'node:test'
import { getCachedLocateResult } from '../web/src/lib/offlineLocation.js'

const cachedBoundaries = {
  type: 'FeatureCollection',
  features: [{
    type: 'Feature',
    id: 7,
    properties: { id: 7, name_fr: 'Arrondissement test', name_ar: 'مقاطعة اختبار' },
    geometry: {
      type: 'Polygon',
      coordinates: [
        [[-8, 33], [-7, 33], [-7, 34], [-8, 34], [-8, 33]],
        [[-7.7, 33.3], [-7.3, 33.3], [-7.3, 33.7], [-7.7, 33.7], [-7.7, 33.3]],
      ],
    },
  }],
}

test('offline location resolves the arrondissement from cached polygon boundaries', () => {
  const result = getCachedLocateResult(cachedBoundaries, 33.1, -7.9)

  assert.equal(result.status, 'found')
  assert.equal(result.data.id, 7)
  assert.equal(result.data.name_fr, 'Arrondissement test')
  assert.equal(result.offline, true)
})

test('offline location rejects points outside the cached boundaries and inside polygon holes', () => {
  assert.equal(getCachedLocateResult(cachedBoundaries, 34.2, -7.9).status, 'outside')
  assert.equal(getCachedLocateResult(cachedBoundaries, 33.5, -7.5).status, 'outside')
})

test('offline location includes polygon boundary points and reports when boundaries are unavailable', () => {
  assert.equal(getCachedLocateResult(cachedBoundaries, 33, -7.5).status, 'found')
  assert.equal(getCachedLocateResult(null, 33.5, -7.5).offlineReason, 'boundariesUnavailable')
})
