import { useCallback, useEffect, useRef, useState } from 'react'
import { GeoJSON, MapContainer, Marker, Popup, TileLayer, useMapEvents } from 'react-leaflet'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import './App.css'

const CASABLANCA_CENTER = [33.5731, -7.5898]
const DEFAULT_ZOOM = 12

const DEFAULT_STYLE = {
  color: '#0f766e',
  weight: 1.4,
  opacity: 0.85,
  fillColor: '#14b8a6',
  fillOpacity: 0.14,
}

const HOVER_STYLE = {
  color: '#0d9488',
  weight: 2.4,
  opacity: 1,
  fillColor: '#14b8a6',
  fillOpacity: 0.28,
}

const pinIcon = L.divIcon({
  className: 'pin-icon-wrapper',
  html: `<svg width="28" height="38" viewBox="0 0 28 38" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <path d="M14 1C6.82 1 1 6.82 1 14C1 23.75 14 37 14 37C14 37 27 23.75 27 14C27 6.82 21.18 1 14 1Z" fill="#dc2626" stroke="#ffffff" stroke-width="2"/>
    <circle cx="14" cy="14" r="5" fill="#ffffff"/>
  </svg>`,
  iconSize: [28, 38],
  iconAnchor: [14, 37],
  popupAnchor: [0, -34],
})

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function MapClickHandler({ onSelect }) {
  useMapEvents({
    click(event) {
      onSelect(event.latlng)
    },
  })
  return null
}

function App() {
  const [arrondissements, setArrondissements] = useState(null)
  const [loadError, setLoadError] = useState(null)
  const [pin, setPin] = useState(null)
  const [locateState, setLocateState] = useState({ status: 'idle' })

  const markerRef = useRef(null)
  const locateAbortRef = useRef(null)

  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/arrondissements', { signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return res.json()
      })
      .then((data) => {
        setArrondissements(data)
        setLoadError(null)
      })
      .catch((err) => {
        if (err.name === 'AbortError') return
        setLoadError('Impossible de charger les arrondissements.')
      })

    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (pin && markerRef.current) {
      markerRef.current.openPopup()
    }
  }, [pin, locateState])

  const handleMapClick = useCallback((latlng) => {
    const { lat, lng } = latlng
    setPin([lat, lng])
    setLocateState({ status: 'loading' })

    if (locateAbortRef.current) {
      locateAbortRef.current.abort()
    }
    const controller = new AbortController()
    locateAbortRef.current = controller

    const params = new URLSearchParams({
      lat: lat.toFixed(6),
      lng: lng.toFixed(6),
    })

    fetch(`/api/locate?${params.toString()}`, { signal: controller.signal })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}))
        if (res.status === 422) {
          setLocateState({
            status: 'outside',
            message: body.error || 'outside covered area',
          })
          return
        }
        if (!res.ok) {
          throw new Error(body.error || `HTTP ${res.status}`)
        }
        setLocateState({
          status: 'found',
          data: body,
        })
      })
      .catch((err) => {
        if (err.name === 'AbortError') return
        setLocateState({
          status: 'error',
          message: 'Erreur lors de la localisation.',
        })
      })
  }, [])

  const onEachArrondissement = useCallback((feature, layer) => {
    const { name_fr, name_ar } = feature.properties || {}
    const html = `
      <div>${escapeHtml(name_fr || '')}</div>
      ${name_ar ? `<div class="tooltip-ar">${escapeHtml(name_ar)}</div>` : ''}
    `
    layer.bindTooltip(html, {
      sticky: true,
      direction: 'top',
      opacity: 0.96,
      className: 'arrondissement-tooltip',
    })

    layer.on({
      mouseover(event) {
        event.target.setStyle(HOVER_STYLE)
      },
      mouseout(event) {
        event.target.setStyle(DEFAULT_STYLE)
      },
    })
  }, [])

  return (
    <div className="app-shell">
      <header className="disclaimer-banner" role="banner">
        <span className="disclaimer-brand">BalaghCasa</span>
        <span className="disclaimer-text">Projet indépendant, non officiel.</span>
        <span className="disclaimer-hint">Touchez la carte pour localiser un arrondissement</span>
      </header>

      <main className="map-wrapper">
        <MapContainer
          center={CASABLANCA_CENTER}
          zoom={DEFAULT_ZOOM}
          className="map-canvas"
          scrollWheelZoom
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
          />

          {arrondissements && (
            <GeoJSON
              data={arrondissements}
              style={() => DEFAULT_STYLE}
              onEachFeature={onEachArrondissement}
            />
          )}

          <MapClickHandler onSelect={handleMapClick} />

          {pin && (
            <Marker position={pin} icon={pinIcon} ref={markerRef}>
              <Popup autoPan>
                <div className="locate-popup">
                  {locateState.status === 'loading' && (
                    <div className="locate-loading">Localisation…</div>
                  )}
                  {locateState.status === 'found' && (
                    <>
                      <div className="locate-title">{locateState.data.name_fr}</div>
                      {locateState.data.name_ar && (
                        <div className="locate-ar">{locateState.data.name_ar}</div>
                      )}
                    </>
                  )}
                  {locateState.status === 'outside' && (
                    <div className="locate-outside">{locateState.message}</div>
                  )}
                  {locateState.status === 'error' && (
                    <div className="locate-error">{locateState.message}</div>
                  )}
                  <div className="locate-coords">
                    {pin[0].toFixed(5)}, {pin[1].toFixed(5)}
                  </div>
                </div>
              </Popup>
            </Marker>
          )}
        </MapContainer>

        {loadError && (
          <div className="map-error-toast" role="alert">
            {loadError}
          </div>
        )}
      </main>
    </div>
  )
}

export default App
