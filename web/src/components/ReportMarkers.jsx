import { useEffect } from 'react'
import { useMap } from 'react-leaflet'
import L from 'leaflet'
import { MarkerClusterGroup } from 'leaflet.markercluster'
import 'leaflet.markercluster/dist/MarkerCluster.Default.css'
import { escapeHtml, formatDateFr, getStatusMeta } from '../lib/reportStatus.js'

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

function buildPopupHtml(props) {
  const meta = getStatusMeta(props.status)
  const dateLabel = formatDateFr(props.created_at)
  const hasApprovedPhoto = props.photo_approved === true && typeof props.photo_url === 'string'

  return `
    <div class="report-popup">
      <div class="report-popup-header">
        <span class="report-status-badge" style="background:${meta.color};">${escapeHtml(meta.label)}</span>
        ${dateLabel ? `<span class="report-popup-date">${escapeHtml(dateLabel)}</span>` : ''}
      </div>
      <div class="report-popup-category">${escapeHtml(props.category_name_fr || props.category || '')}</div>
      ${props.arrondissement_name_fr ? `<div class="report-popup-arr">${escapeHtml(props.arrondissement_name_fr)}</div>` : ''}
      ${props.description ? `<p class="report-popup-desc">${escapeHtml(props.description)}</p>` : ''}
      ${hasApprovedPhoto ? `<img class="report-popup-photo" src="${escapeHtml(props.photo_url)}" alt="Photo du signalement" loading="lazy" />` : ''}
    </div>
  `
}

export default function ReportMarkers({ featureCollection }) {
  const map = useMap()

  useEffect(() => {
    const clusterGroup = new MarkerClusterGroup({
      showCoverageOnHover: false,
      maxClusterRadius: 48,
      spiderfyOnMaxZoom: true,
      clusterLabel(cluster) {
        return `${cluster.getChildCount()} signalements`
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
      marker.bindPopup(buildPopupHtml(props), { maxWidth: 260 })
      clusterGroup.addLayer(marker)
    }

    map.addLayer(clusterGroup)
    return () => {
      map.removeLayer(clusterGroup)
    }
  }, [map, featureCollection])

  return null
}
