import { useEffect } from 'react'
import { GeoJSON, MapContainer, TileLayer, useMap } from 'react-leaflet'
import { useTranslation } from 'react-i18next'
import { HeatLayer } from 'leaflet.heat'
import { getLocalizedField } from '../i18n.js'
import { escapeHtml } from '../lib/reportStatus.js'

const CASABLANCA_CENTER = [33.5731, -7.5898]
const DEFAULT_ZOOM = 11

const BOUNDARY_STYLE = {
  color: '#0f766e',
  weight: 1.2,
  opacity: 0.65,
  fillColor: '#14b8a6',
  fillOpacity: 0.05,
}

function HeatLayerBridge({ points, selectedArrondissementId, arrondissements }) {
  const map = useMap()

  useEffect(() => {
    const timer = setTimeout(() => {
      map.invalidateSize()
    }, 60)
    return () => clearTimeout(timer)
  }, [map])

  useEffect(() => {
    if (!Array.isArray(points) || points.length === 0) return
    const layer = new HeatLayer(points, {
      radius: 26,
      blur: 18,
      maxZoom: 16,
      minOpacity: 0.25,
      gradient: {
        0.2: '#0ea5e9',
        0.45: '#14b8a6',
        0.65: '#facc15',
        0.85: '#f97316',
        1.0: '#dc2626',
      },
    })
    map.addLayer(layer)
    return () => {
      map.removeLayer(layer)
    }
  }, [map, points])

  useEffect(() => {
    if (!selectedArrondissementId || !arrondissements?.features) return
    const feature = arrondissements.features.find(
      (f) => String(f.properties?.id) === String(selectedArrondissementId)
    )
    if (!feature) return
    try {
      const coords = []
      const collect = (arr) => {
        if (!Array.isArray(arr)) return
        if (typeof arr[0] === 'number' && typeof arr[1] === 'number') {
          coords.push([arr[1], arr[0]])
          return
        }
        for (const item of arr) collect(item)
      }
      collect(feature.geometry?.coordinates)
      if (coords.length > 0) {
        map.fitBounds(coords, { padding: [24, 24], maxZoom: 14 })
      }
    } catch {
      // Keep current map view if bounds cannot be derived.
    }
  }, [map, selectedArrondissementId, arrondissements])

  return null
}

export default function HeatMapPanel({
  points,
  loading,
  error,
  arrondissements,
  selectedArrondissementId,
}) {
  const { t, i18n } = useTranslation()
  const lang = i18n.language === 'ar' ? 'ar' : 'fr'

  const onEachFeature = (feature, layer) => {
    const props = feature.properties || {}
    const primary = getLocalizedField(props, 'name', lang)
    const secondary = lang === 'fr' ? props.name_ar : props.name_fr
    if (!primary && !secondary) return
    const dirAttr = lang === 'ar' ? 'rtl' : 'ltr'
    layer.bindTooltip(
      `<div dir="${dirAttr}"><div>${escapeHtml(primary)}</div>${secondary ? `<div class="tooltip-ar">${escapeHtml(secondary)}</div>` : ''}</div>`,
      { sticky: true, direction: 'top', opacity: 0.94, className: 'arrondissement-tooltip' }
    )
  }

  return (
    <div className="heat-panel">
      <div className="heat-panel-bar">
        <span className="heat-panel-count">
          {loading ? t('heat.loading') : t('heat.count', { count: points.length })}
        </span>
        <div className="heat-legend" aria-label={t('heat.legendAria')}>
          <span>{t('heat.low')}</span>
          <span className="heat-gradient-bar" />
          <span>{t('heat.high')}</span>
        </div>
      </div>

      {error && (
        <div className="dash-error" role="alert">
          {error}
        </div>
      )}

      <div className="heat-map-container" dir="ltr">
        <MapContainer
          center={CASABLANCA_CENTER}
          zoom={DEFAULT_ZOOM}
          className="heat-map-canvas"
          scrollWheelZoom
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
          />

          {arrondissements && (
            <GeoJSON
              key={`arr-${selectedArrondissementId || 'all'}-${lang}`}
              data={arrondissements}
              style={(feature) =>
                selectedArrondissementId &&
                String(feature?.properties?.id) === String(selectedArrondissementId)
                  ? { ...BOUNDARY_STYLE, weight: 2.2, color: '#0f766e', fillOpacity: 0.1 }
                  : BOUNDARY_STYLE
              }
              onEachFeature={onEachFeature}
            />
          )}

          <HeatLayerBridge
            points={points}
            selectedArrondissementId={selectedArrondissementId}
            arrondissements={arrondissements}
          />
        </MapContainer>

        {!loading && !error && points.length === 0 && (
          <div className="heat-empty-overlay" dir={lang === 'ar' ? 'rtl' : 'ltr'}>
            {t('heat.empty')}
          </div>
        )}
      </div>
    </div>
  )
}
