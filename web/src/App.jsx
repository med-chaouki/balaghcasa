import { useCallback, useEffect, useRef, useState } from 'react'
import { GeoJSON, MapContainer, Marker, Popup, TileLayer, useMapEvents } from 'react-leaflet'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import AuthForm from './components/AuthForm.jsx'
import './App.css'

const CASABLANCA_CENTER = [33.5731, -7.5898]
const DEFAULT_ZOOM = 12

const ROLE_LABELS = {
  citizen: 'Citoyen',
  agent: 'Agent',
  admin: 'Admin',
}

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

function getViewFromPath() {
  const path = window.location.pathname
  if (path === '/login') return 'login'
  if (path === '/register') return 'register'
  return 'map'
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
  const [view, setView] = useState(getViewFromPath)
  // Access token is kept strictly in React memory (never localStorage/sessionStorage).
  const [accessToken, setAccessToken] = useState(null)
  const [user, setUser] = useState(null)

  const [arrondissements, setArrondissements] = useState(null)
  const [loadError, setLoadError] = useState(null)
  const [pin, setPin] = useState(null)
  const [locateState, setLocateState] = useState({ status: 'idle' })

  const markerRef = useRef(null)
  const locateAbortRef = useRef(null)

  const navigate = useCallback((nextView) => {
    const nextPath =
      nextView === 'login' ? '/login' : nextView === 'register' ? '/register' : '/'
    if (window.location.pathname !== nextPath) {
      window.history.pushState({}, '', nextPath)
    }
    setView(nextView)
  }, [])

  useEffect(() => {
    const onPopState = () => setView(getViewFromPath())
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  // Silently try to restore session from the httpOnly refresh cookie on load.
  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/auth/refresh', {
      method: 'POST',
      credentials: 'include',
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) return
        const body = await res.json()
        setAccessToken(body.accessToken)
        setUser(body.user)
      })
      .catch(() => {})

    return () => controller.abort()
  }, [])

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

  const handleAuthSuccess = useCallback(
    (token, nextUser) => {
      setAccessToken(token)
      setUser(nextUser)
      navigate('map')
    },
    [navigate]
  )

  const handleLogout = useCallback(async () => {
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'include',
        headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
      })
    } finally {
      setAccessToken(null)
      setUser(null)
    }
  }, [accessToken])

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
        <div className="banner-left">
          <button
            type="button"
            className="disclaimer-brand"
            onClick={() => navigate('map')}
          >
            BalaghCasa
          </button>
          <span className="disclaimer-text">Projet indépendant, non officiel.</span>
        </div>

        <nav className="banner-actions" aria-label="Compte utilisateur">
          {user ? (
            <>
              <div className="user-pill" title={user.email}>
                <span className="user-email">{user.email}</span>
                <span className="role-badge">{ROLE_LABELS[user.role] || user.role}</span>
              </div>
              <button type="button" className="nav-btn" onClick={handleLogout}>
                Déconnexion
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="nav-btn"
                onClick={() => navigate('login')}
              >
                Connexion
              </button>
              <button
                type="button"
                className="nav-btn nav-btn-primary"
                onClick={() => navigate('register')}
              >
                Inscription
              </button>
            </>
          )}
        </nav>
      </header>

      {view === 'login' || view === 'register' ? (
        <AuthForm
          mode={view}
          onSuccess={handleAuthSuccess}
          onSwitchMode={(nextMode) => navigate(nextMode)}
          onCancel={() => navigate('map')}
        />
      ) : (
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
      )}
    </div>
  )
}

export default App
