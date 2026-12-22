import { useCallback, useEffect, useRef, useState } from 'react'
import { GeoJSON, MapContainer, Marker, Popup, TileLayer, useMap, useMapEvents } from 'react-leaflet'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import AuthForm from './components/AuthForm.jsx'
import Dashboard from './components/Dashboard.jsx'
import MyReports from './components/MyReports.jsx'
import ReportMarkers from './components/ReportMarkers.jsx'
import ReportSheet from './components/ReportSheet.jsx'
import { escapeHtml, REPORT_STATUS_META, REPORT_STATUS_ORDER } from './lib/reportStatus.js'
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
    <path d="M14 1C6.82 1 1 6.82 1 14C1 23.75 14 37 14 37C14 37 27 23.75 27 14C27 6.82 21.18 1 14 1Z" fill="#0f766e" stroke="#ffffff" stroke-width="2"/>
    <circle cx="14" cy="14" r="5" fill="#ffffff"/>
  </svg>`,
  iconSize: [28, 38],
  iconAnchor: [14, 37],
  popupAnchor: [0, -34],
})

const reportDraftPinIcon = L.divIcon({
  className: 'pin-icon-wrapper',
  html: `<svg width="32" height="44" viewBox="0 0 28 38" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <path d="M14 1C6.82 1 1 6.82 1 14C1 23.75 14 37 14 37C14 37 27 23.75 27 14C27 6.82 21.18 1 14 1Z" fill="#dc2626" stroke="#ffffff" stroke-width="2.2"/>
    <circle cx="14" cy="14" r="5.5" fill="#ffffff"/>
  </svg>`,
  iconSize: [32, 44],
  iconAnchor: [16, 43],
  popupAnchor: [0, -38],
})

function getViewFromPath() {
  const path = window.location.pathname
  if (path === '/login') return 'login'
  if (path === '/register') return 'register'
  if (path === '/dashboard' || path.startsWith('/dashboard/')) return 'dashboard'
  if (path === '/mes-signalements' || path.startsWith('/mes-signalements/')) return 'myReports'
  return 'map'
}

function MapEventsBridge({ onSelect, onBoundsChange, mapRef }) {
  const map = useMap()

  useEffect(() => {
    mapRef.current = map
    onBoundsChange(map.getBounds())
    return () => {
      if (mapRef.current === map) {
        mapRef.current = null
      }
    }
  }, [map, mapRef, onBoundsChange])

  useMapEvents({
    click(event) {
      onSelect(event.latlng)
    },
    moveend() {
      onBoundsChange(map.getBounds())
    },
  })

  return null
}

function App() {
  const [view, setView] = useState(getViewFromPath)
  // Access token is kept strictly in React memory (never localStorage/sessionStorage).
  const [accessToken, setAccessToken] = useState(null)
  const [user, setUser] = useState(null)
  const [authChecked, setAuthChecked] = useState(false)
  const [pendingReportAfterLogin, setPendingReportAfterLogin] = useState(false)
  const [pendingDashboardAfterLogin, setPendingDashboardAfterLogin] = useState(false)
  const [pendingMyReportsAfterLogin, setPendingMyReportsAfterLogin] = useState(false)

  const [arrondissements, setArrondissements] = useState(null)
  const [categories, setCategories] = useState([])
  const [reports, setReports] = useState(null)
  const [loadError, setLoadError] = useState(null)
  const [legendOpen, setLegendOpen] = useState(false)

  const [pin, setPin] = useState(null)
  const [locateState, setLocateState] = useState({ status: 'idle' })

  const [reportOpen, setReportOpen] = useState(false)
  const [reportPin, setReportPin] = useState(null)
  const [reportLocateState, setReportLocateState] = useState({ status: 'idle' })
  const [gpsLoading, setGpsLoading] = useState(false)
  const [gpsError, setGpsError] = useState(null)

  const mapRef = useRef(null)
  const markerRef = useRef(null)
  const locateAbortRef = useRef(null)
  const reportLocateAbortRef = useRef(null)
  const reportsAbortRef = useRef(null)
  const reportsDebounceRef = useRef(null)
  const lastBoundsRef = useRef(null)

  const navigate = useCallback((nextView) => {
    const nextPath =
      nextView === 'login'
        ? '/login'
        : nextView === 'register'
          ? '/register'
          : nextView === 'dashboard'
            ? '/dashboard'
            : nextView === 'myReports'
              ? '/mes-signalements'
              : '/'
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
      .finally(() => {
        if (!controller.signal.aborted) {
          setAuthChecked(true)
        }
      })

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

    fetch('/api/categories', { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : []))
      .then((data) => {
        if (Array.isArray(data)) setCategories(data)
      })
      .catch(() => {})

    return () => controller.abort()
  }, [])

  const fetchReportsForBounds = useCallback((bounds) => {
    if (!bounds) return
    lastBoundsRef.current = bounds

    if (reportsAbortRef.current) {
      reportsAbortRef.current.abort()
    }
    const controller = new AbortController()
    reportsAbortRef.current = controller

    const bbox = [
      bounds.getWest().toFixed(6),
      bounds.getSouth().toFixed(6),
      bounds.getEast().toFixed(6),
      bounds.getNorth().toFixed(6),
    ].join(',')

    const params = new URLSearchParams({ bbox, limit: '500' })
    fetch(`/api/reports?${params.toString()}`, { signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return res.json()
      })
      .then((data) => {
        if (data && data.type === 'FeatureCollection') {
          setReports(data)
        }
      })
      .catch((err) => {
        if (err.name === 'AbortError') return
      })
  }, [])

  const handleBoundsChange = useCallback(
    (bounds) => {
      if (reportsDebounceRef.current) {
        clearTimeout(reportsDebounceRef.current)
      }
      reportsDebounceRef.current = setTimeout(() => {
        fetchReportsForBounds(bounds)
      }, 200)
    },
    [fetchReportsForBounds]
  )

  useEffect(() => {
    return () => {
      if (reportsDebounceRef.current) clearTimeout(reportsDebounceRef.current)
      if (reportsAbortRef.current) reportsAbortRef.current.abort()
    }
  }, [])

  useEffect(() => {
    if (!reportOpen && pin && markerRef.current) {
      markerRef.current.openPopup()
    }
  }, [pin, locateState, reportOpen])

  const locateCoords = useCallback((lat, lng, setTargetState, abortRef) => {
    setTargetState({ status: 'loading' })
    if (abortRef.current) {
      abortRef.current.abort()
    }
    const controller = new AbortController()
    abortRef.current = controller

    const params = new URLSearchParams({
      lat: lat.toFixed(6),
      lng: lng.toFixed(6),
    })

    fetch(`/api/locate?${params.toString()}`, { signal: controller.signal })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}))
        if (res.status === 422) {
          setTargetState({
            status: 'outside',
            message: body.error || 'Position hors de la zone couverte.',
          })
          return
        }
        if (!res.ok) {
          throw new Error(body.error || `HTTP ${res.status}`)
        }
        setTargetState({
          status: 'found',
          data: body,
        })
      })
      .catch((err) => {
        if (err.name === 'AbortError') return
        setTargetState({
          status: 'error',
          message: 'Erreur lors de la localisation.',
        })
      })
  }, [])

  const handleAuthSuccess = useCallback(
    (token, nextUser) => {
      setAccessToken(token)
      setUser(nextUser)
      if (pendingDashboardAfterLogin) {
        setPendingDashboardAfterLogin(false)
        setPendingMyReportsAfterLogin(false)
        setPendingReportAfterLogin(false)
        navigate('dashboard')
        return
      }
      if (pendingMyReportsAfterLogin) {
        setPendingMyReportsAfterLogin(false)
        setPendingReportAfterLogin(false)
        navigate('myReports')
        return
      }
      navigate('map')
      if (pendingReportAfterLogin) {
        setPendingReportAfterLogin(false)
        setReportOpen(true)
        setPin(null)
        setGpsError(null)
      }
    },
    [navigate, pendingDashboardAfterLogin, pendingMyReportsAfterLogin, pendingReportAfterLogin]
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
      setReportOpen(false)
      setReportPin(null)
      setReportLocateState({ status: 'idle' })
      setPendingDashboardAfterLogin(false)
      setPendingMyReportsAfterLogin(false)
      if (view === 'dashboard' || view === 'myReports') {
        navigate('map')
      }
    }
  }, [accessToken, view, navigate])

  const handleOpenReport = useCallback(() => {
    if (!user || !accessToken) {
      setPendingReportAfterLogin(true)
      navigate('login')
      return
    }
    setPin(null)
    setGpsError(null)
    setReportOpen(true)
  }, [user, accessToken, navigate])

  const handleCloseReport = useCallback(() => {
    setReportOpen(false)
    setReportPin(null)
    setReportLocateState({ status: 'idle' })
    setGpsError(null)
    setGpsLoading(false)
  }, [])

  const handleMapClick = useCallback(
    (latlng) => {
      const { lat, lng } = latlng
      if (reportOpen) {
        setGpsError(null)
        setReportPin([lat, lng])
        locateCoords(lat, lng, setReportLocateState, reportLocateAbortRef)
        return
      }

      setPin([lat, lng])
      locateCoords(lat, lng, setLocateState, locateAbortRef)
    },
    [reportOpen, locateCoords]
  )

  const handleReportPinDragEnd = useCallback(
    (event) => {
      const { lat, lng } = event.target.getLatLng()
      setGpsError(null)
      setReportPin([lat, lng])
      locateCoords(lat, lng, setReportLocateState, reportLocateAbortRef)
    },
    [locateCoords]
  )

  const handleUseGps = useCallback(() => {
    setGpsError(null)
    if (!navigator.geolocation) {
      setGpsError('La géolocalisation n’est pas prise en charge par ce navigateur.')
      return
    }

    setGpsLoading(true)
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const { latitude: lat, longitude: lng } = position.coords
        setGpsLoading(false)
        setReportPin([lat, lng])
        locateCoords(lat, lng, setReportLocateState, reportLocateAbortRef)
        if (mapRef.current) {
          mapRef.current.setView([lat, lng], Math.max(mapRef.current.getZoom(), 16), {
            animate: true,
          })
        }
      },
      (err) => {
        setGpsLoading(false)
        if (err.code === err.PERMISSION_DENIED) {
          setGpsError('Accès à la position refusé. Touchez la carte pour placer le repère.')
        } else if (err.code === err.TIMEOUT) {
          setGpsError('Délai de localisation dépassé. Réessayez ou touchez la carte.')
        } else {
          setGpsError('Impossible d’obtenir votre position GPS.')
        }
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 10000 }
    )
  }, [locateCoords])

  const handleReportSubmitted = useCallback(() => {
    fetchReportsForBounds(mapRef.current?.getBounds() || lastBoundsRef.current)
  }, [fetchReportsForBounds])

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

  const canAccessDashboard = Boolean(
    user && (user.role === 'agent' || user.role === 'admin')
  )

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

        <nav className="banner-actions" aria-label="Navigation et compte">
          {(view === 'dashboard' || view === 'myReports') && (
            <button
              type="button"
              className="nav-btn"
              onClick={() => navigate('map')}
            >
              Carte
            </button>
          )}
          {user && (
            <button
              type="button"
              className={`nav-btn${view === 'myReports' ? ' nav-btn-active' : ''}`}
              onClick={() => navigate('myReports')}
            >
              Mes signalements
            </button>
          )}
          {canAccessDashboard && (
            <button
              type="button"
              className={`nav-btn${view === 'dashboard' ? ' nav-btn-active' : ' nav-btn-primary'}`}
              onClick={() => navigate('dashboard')}
            >
              Tableau de bord
            </button>
          )}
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
          onCancel={() => {
            setPendingReportAfterLogin(false)
            setPendingDashboardAfterLogin(false)
            setPendingMyReportsAfterLogin(false)
            navigate('map')
          }}
        />
      ) : view === 'myReports' ? (
        !authChecked ? (
          <main className="dash-guard-page">
            <div className="dash-guard-card">
              <p>Vérification de votre session…</p>
            </div>
          </main>
        ) : !user || !accessToken ? (
          <main className="dash-guard-page">
            <div className="dash-guard-card">
              <h1>Mes signalements</h1>
              <p>Connectez-vous pour suivre l’avancement de vos signalements.</p>
              <div className="dash-guard-actions">
                <button
                  type="button"
                  className="auth-submit"
                  onClick={() => {
                    setPendingMyReportsAfterLogin(true)
                    navigate('login')
                  }}
                >
                  Se connecter
                </button>
                <button
                  type="button"
                  className="report-btn-secondary"
                  onClick={() => navigate('map')}
                >
                  Retour à la carte
                </button>
              </div>
            </div>
          </main>
        ) : (
          <MyReports
            accessToken={accessToken}
            onRequireLogin={() => {
              setAccessToken(null)
              setUser(null)
              setPendingMyReportsAfterLogin(true)
              navigate('login')
            }}
            onPublicDataChanged={handleReportSubmitted}
          />
        )
      ) : view === 'dashboard' ? (
        !authChecked ? (
          <main className="dash-guard-page">
            <div className="dash-guard-card">
              <p>Vérification de votre session…</p>
            </div>
          </main>
        ) : !user || !accessToken ? (
          <main className="dash-guard-page">
            <div className="dash-guard-card">
              <h1>Tableau de bord</h1>
              <p>
                Connectez-vous avec un compte agent ou administrateur pour accéder à la gestion
                des signalements.
              </p>
              <div className="dash-guard-actions">
                <button
                  type="button"
                  className="auth-submit"
                  onClick={() => {
                    setPendingDashboardAfterLogin(true)
                    navigate('login')
                  }}
                >
                  Se connecter
                </button>
                <button
                  type="button"
                  className="report-btn-secondary"
                  onClick={() => navigate('map')}
                >
                  Retour à la carte
                </button>
              </div>
            </div>
          </main>
        ) : !canAccessDashboard ? (
          <main className="dash-guard-page">
            <div className="dash-guard-card">
              <h1>Accès refusé</h1>
              <p>
                Le tableau de bord est réservé aux agents et aux administrateurs.
              </p>
              <div className="dash-guard-actions">
                <button
                  type="button"
                  className="auth-submit"
                  onClick={() => navigate('map')}
                >
                  Retour à la carte
                </button>
              </div>
            </div>
          </main>
        ) : (
          <Dashboard
            accessToken={accessToken}
            user={user}
            arrondissements={arrondissements}
            categories={categories}
            onRequireLogin={() => {
              setAccessToken(null)
              setUser(null)
              setPendingDashboardAfterLogin(true)
              navigate('login')
            }}
            onPublicDataChanged={handleReportSubmitted}
          />
        )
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

            <ReportMarkers featureCollection={reports} />

            <MapEventsBridge
              onSelect={handleMapClick}
              onBoundsChange={handleBoundsChange}
              mapRef={mapRef}
            />

            {reportOpen && reportPin && (
              <Marker
                position={reportPin}
                icon={reportDraftPinIcon}
                draggable
                eventHandlers={{ dragend: handleReportPinDragEnd }}
              />
            )}

            {!reportOpen && pin && (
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

          {!reportOpen && (
            <>
              <button
                type="button"
                className="report-fab"
                onClick={handleOpenReport}
              >
                + Signaler un problème
              </button>

              <div className="legend-container">
                {legendOpen && (
                  <div className="legend-panel" role="region" aria-label="Légende des statuts">
                    {REPORT_STATUS_ORDER.map((statusKey) => {
                      const meta = REPORT_STATUS_META[statusKey]
                      return (
                        <div key={statusKey} className="legend-row">
                          <span
                            className="legend-dot"
                            style={{ background: meta.color }}
                          />
                          <span>{meta.label}</span>
                        </div>
                      )
                    })}
                  </div>
                )}
                <button
                  type="button"
                  className="legend-toggle"
                  onClick={() => setLegendOpen((open) => !open)}
                  aria-expanded={legendOpen}
                >
                  {legendOpen ? 'Masquer légende' : 'Légende'}
                </button>
              </div>
            </>
          )}

          {reportOpen && (
            <ReportSheet
              accessToken={accessToken}
              categories={categories}
              reportPin={reportPin}
              locateState={reportLocateState}
              onUseGps={handleUseGps}
              gpsLoading={gpsLoading}
              gpsError={gpsError}
              onClose={handleCloseReport}
              onSubmitted={handleReportSubmitted}
              onRequireLogin={() => {
                setAccessToken(null)
                setUser(null)
                setReportOpen(false)
                setPendingReportAfterLogin(true)
                navigate('login')
              }}
            />
          )}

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
