function pointInRing(lng, lat, ring) {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    const cross = (lng - xi) * (yj - yi) - (lat - yi) * (xj - xi)
    const onSegment =
      Math.abs(cross) < 1e-10 &&
      lng >= Math.min(xi, xj) - 1e-10 && lng <= Math.max(xi, xj) + 1e-10 &&
      lat >= Math.min(yi, yj) - 1e-10 && lat <= Math.max(yi, yj) + 1e-10
    if (onSegment) return 0
    const crosses = (yi > lat) !== (yj > lat) &&
      lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi
    if (crosses) inside = !inside
  }
  return inside ? 1 : -1
}

function polygonCoversPoint(rings, lng, lat) {
  if (!rings?.length) return false
  const outer = pointInRing(lng, lat, rings[0])
  if (outer < 0) return false
  if (outer === 0) return true
  for (const hole of rings.slice(1)) {
    const holeResult = pointInRing(lng, lat, hole)
    if (holeResult > 0) return false
    if (holeResult === 0) return true
  }
  return true
}

function findCoveredArrondissement(collection, lat, lng) {
  return collection?.features?.find(({ geometry }) => {
    if (geometry?.type === 'Polygon') return polygonCoversPoint(geometry.coordinates, lng, lat)
    if (geometry?.type === 'MultiPolygon') {
      return geometry.coordinates.some((polygon) => polygonCoversPoint(polygon, lng, lat))
    }
    return false
  }) || null
}

export function getCachedLocateResult(collection, lat, lng) {
  if (!Array.isArray(collection?.features) || collection.features.length === 0) {
    return { status: 'error', offline: true, offlineReason: 'boundariesUnavailable' }
  }
  const feature = findCoveredArrondissement(collection, lat, lng)
  if (!feature) return { status: 'outside', offline: true }
  return {
    status: 'found',
    offline: true,
    data: {
      id: feature.properties?.id ?? feature.id,
      name_fr: feature.properties?.name_fr || '',
      name_ar: feature.properties?.name_ar || '',
    },
  }
}
