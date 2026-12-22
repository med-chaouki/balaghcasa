import { useEffect } from 'react'
import { useMap } from 'react-leaflet'
import { useTranslation } from 'react-i18next'
import L from 'leaflet'
import { MarkerClusterGroup } from 'leaflet.markercluster'
import 'leaflet.markercluster/dist/MarkerCluster.Default.css'
import { getLocalizedCategoryName, getLocalizedField } from '../i18n.js'
import { escapeHtml, formatDate, getStatusMeta } from '../lib/reportStatus.js'

function createReportIcon(status) {
  const { color } = getStatusMeta(status)
  return L.divIcon({
    className: 'report-marker-wrapper',
    html: `<span class="report-marker-dot" style="background:${color};"></span>`,
    iconSize: [20, 20],
    iconAnchor: [10, 10],
    popupAnchor: [0, -10],
  })
}

function buildPopupHtml(props, t, lang) {
  const meta = getStatusMeta(props.status, t)
  const dateLabel = formatDate(props.created_at, lang)
  const categoryLabel = getLocalizedCategoryName(props, lang, t)
  const arrLabel = getLocalizedField(props, 'arrondissement_name', lang)
  const hasApprovedPhoto = props.photo_approved === true && typeof props.photo_url === 'string'
  const dirAttr = lang === 'ar' ? 'rtl' : 'ltr'

  return `
    <div class="report-popup" dir="${dirAttr}">
      <div class="report-popup-header">
        <span class="report-status-badge" style="background:${meta.color};">${escapeHtml(meta.label)}</span>
        ${dateLabel ? `<span class="report-popup-date">${escapeHtml(dateLabel)}</span>` : ''}
      </div>
      <div class="report-popup-category">${escapeHtml(categoryLabel)}</div>
      ${arrLabel ? `<div class="report-popup-arr">${escapeHtml(arrLabel)}</div>` : ''}
      ${props.description ? `<p class="report-popup-desc" dir="auto">${escapeHtml(props.description)}</p>` : ''}
      ${hasApprovedPhoto ? `<img class="report-popup-photo" src="${escapeHtml(props.photo_url)}" alt="${escapeHtml(t('common.photoAlt'))}" loading="lazy" />` : ''}
    </div>
  `
}

export default function ReportMarkers({ featureCollection }) {
  const map = useMap()
  const { t, i18n } = useTranslation()
  const lang = i18n.language === 'ar' ? 'ar' : 'fr'

  useEffect(() => {
    const clusterGroup = new MarkerClusterGroup({
      showCoverageOnHover: false,
      maxClusterRadius: 48,
      spiderfyOnMaxZoom: true,
      clusterLabel(cluster) {
        return t('map.clusterLabel', { count: cluster.getChildCount() })
      },
      iconCreateFunction(cluster) {
        const count = cluster.getChildCount()
        const sizeClass = count >= 50 ? 'cluster-lg' : count >= 10 ? 'cluster-md' : 'cluster-sm'
        return L.divIcon({
          html: `<div class="report-cluster ${sizeClass}"><span>${count}</span></div>`,
          className: 'report-cluster-wrapper',
          iconSize: [38, 38],
        })
      },
    })

    const features = featureCollection?.features || []
    for (const feature of features) {
      const coords = feature?.geometry?.coordinates
      if (!Array.isArray(coords) || coords.length < 2) continue
      const [lng, lat] = coords
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue

      const props = feature.properties || {}
      const marker = L.marker([lat, lng], {
        icon: createReportIcon(props.status),
      })
      marker.bindPopup(buildPopupHtml(props, t, lang), { maxWidth: 260 })
      clusterGroup.addLayer(marker)
    }

    map.addLayer(clusterGroup)
    return () => {
      map.removeLayer(clusterGroup)
    }
  }, [map, featureCollection, t, lang])

  return null
}
