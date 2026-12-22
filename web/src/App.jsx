import { useCallback, useEffect, useRef, useState } from 'react'
import { GeoJSON, MapContainer, Marker, Popup, TileLayer, useMap, useMapEvents } from 'react-leaflet'
import { useTranslation } from 'react-i18next'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import AuthForm from './components/AuthForm.jsx'
import Dashboard from './components/Dashboard.jsx'
import MyReports from './components/MyReports.jsx'
import OfflineQueue from './components/OfflineQueue.jsx'
import ReportMarkers from './components/ReportMarkers.jsx'
import ReportSheet from './components/ReportSheet.jsx'
import { getLocalizedField, translateApiError } from './i18n.js'
import { escapeHtml, getStatusColor, REPORT_STATUS_ORDER } from './lib/reportStatus.js'
import { getCachedLocateResult } from './lib/offlineLocation.js'
import {
  clearOfflineIdentity,
  deleteQueuedReport,
  getOfflineIdentity,
  listQueuedReports,
  saveOfflineIdentity,
  sendQueuedReport,
} from './lib/offlineReports.js'
import { sendOwnedQueue } from './lib/offlineQueueRules.js'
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
  const { t, i18n } = useTranslation()
  const lang = i18n.language === 'ar' ? 'ar' : 'fr'

  const [view, setView] = useState(getViewFromPath)
  // Access token is kept strictly in React memory (never localStorage/sessionStorage).
  const [accessToken, setAccessToken] = useState(null)
  const [user, setUser] = useState(null)
  const [authChecked, setAuthChecked] = useState(false)
  const [isOnline, setIsOnline] = useState(() => navigator.onLine)
  const [pendingReportAfterLogin, setPendingReportAfterLogin] = useState(false)
  const [pendingDashboardAfterLogin, setPendingDashboardAfterLogin] = useState(false)
  const [pendingMyReportsAfterLogin, setPendingMyReportsAfterLogin] = useState(false)

  const [arrondissements, setArrondissements] = useState(null)
  const [categories, setCategories] = useState([])
  const [reports, setReports] = useState(null)
  const [loadErrorKey, setLoadErrorKey] = useState(null)
  const [legendOpen, setLegendOpen] = useState(false)
  const [queuedReports, setQueuedReports] = useState([])
  const [sendingReportId, setSendingReportId] = useState(null)

  const [pin, setPin] = useState(null)
  const [locateState, setLocateState] = useState({ status: 'idle' })

  const [reportOpen, setReportOpen] = useState(false)
  const [reportPin, setReportPin] = useState(null)
  const [reportLocateState, setReportLocateState] = useState({ status: 'idle' })
  const [gpsLoading, setGpsLoading] = useState(false)
  const [gpsErrorKey, setGpsErrorKey] = useState(null)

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
    async function restoreSession() {
      try {
        const res = await fetch('/api/auth/refresh', {
          method: 'POST',
          credentials: 'include',
          signal: controller.signal,
        })
        if (res.ok) {
          const body = await res.json()
          setAccessToken(body.accessToken)
          setUser(body.user)
          await saveOfflineIdentity(body.user)
          return
        }
      } catch (error) {
        if (error.name === 'AbortError') return
      }

      const identity = await getOfflineIdentity().catch(() => null)
      if (!controller.signal.aborted && identity) setUser(identity)
    }

    restoreSession().finally(() => {
      if (!controller.signal.aborted) setAuthChecked(true)
    })

    return () => controller.abort()
  }, [])

  useEffect(() => {
    const updateOnline = () => setIsOnline(navigator.onLine)
    window.addEventListener('online', updateOnline)
    window.addEventListener('offline', updateOnline)
    return () => {
      window.removeEventListener('online', updateOnline)
      window.removeEventListener('offline', updateOnline)
    }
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
        setLoadErrorKey(null)
      })
      .catch((err) => {
        if (err.name === 'AbortError') return
        setLoadErrorKey('map.loadArrondissementsError')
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
    if (!navigator.onLine) {
      setTargetState(getCachedLocateResult(arrondissements, lat, lng))
      return
    }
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
            rawError: body.error || 'outside covered area',
          })
          return
        }
        if (!res.ok) {
          throw new Error(body.error || '')
        }
        setTargetState({
          status: 'found',
          data: body,
        })
      })
      .catch((err) => {
        if (err.name === 'AbortError') return
        if (err instanceof TypeError || !navigator.onLine) {
          setTargetState(getCachedLocateResult(arrondissements, lat, lng))
        } else {
          setTargetState({ status: 'error', rawError: err.message || '' })
        }
      })
  }, [arrondissements])

  const handleAuthSuccess = useCallback(
    (token, nextUser) => {
      setAccessToken(token)
      setUser(nextUser)
      saveOfflineIdentity(nextUser).catch(() => {})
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
        setGpsErrorKey(null)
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
      await clearOfflineIdentity().catch(() => {})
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
    const canDraftOffline = Boolean(user?.offlineOnly && !navigator.onLine)
    if (!user || (!accessToken && !canDraftOffline)) {
      setPendingReportAfterLogin(true)
      navigate('login')
      return
    }
    setPin(null)
    setGpsErrorKey(null)
    setReportOpen(true)
  }, [user, accessToken, navigate])

  const handleCloseReport = useCallback(() => {
    setReportOpen(false)
    setReportPin(null)
    setReportLocateState({ status: 'idle' })
    setGpsErrorKey(null)
    setGpsLoading(false)
  }, [])

  const handleMapClick = useCallback(
    (latlng) => {
      const { lat, lng } = latlng
      if (reportOpen) {
        setGpsErrorKey(null)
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
      setGpsErrorKey(null)
      setReportPin([lat, lng])
      locateCoords(lat, lng, setReportLocateState, reportLocateAbortRef)
    },
    [locateCoords]
  )

  const handleUseGps = useCallback(() => {
    setGpsErrorKey(null)
    if (!navigator.geolocation) {
      setGpsErrorKey('map.gpsUnsupported')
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
          setGpsErrorKey('map.gpsDenied')
        } else if (err.code === err.TIMEOUT) {
          setGpsErrorKey('map.gpsTimeout')
        } else {
          setGpsErrorKey('map.gpsError')
        }
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 10000 }
    )
  }, [locateCoords])

  const handleReportSubmitted = useCallback(() => {
    fetchReportsForBounds(mapRef.current?.getBounds() || lastBoundsRef.current)
  }, [fetchReportsForBounds])

  const refreshQueuedReports = useCallback(async (ownerId = user?.id) => {
    if (!ownerId) {
      setQueuedReports([])
      return
    }
    const records = await listQueuedReports(ownerId).catch(() => [])
    setQueuedReports(records)
  }, [user?.id])

  const sendQueued = useCallback(async (selectedReport) => {
    if (!user?.id) return
    if (!accessToken) {
      navigate('login')
      return
    }

    const records = selectedReport
      ? [selectedReport]
      : await listQueuedReports(user.id).catch(() => [])
    const outcomes = await sendOwnedQueue(records, user.id, async (report) => {
      setSendingReportId(report.clientUuid)
      return sendQueuedReport(report, accessToken, (updated) => {
        setQueuedReports((current) => current.map((item) =>
          item.clientUuid === updated.clientUuid ? updated : item
        ))
      })
    })
    for (const { result } of outcomes) {
      if (result.status === 'sent') handleReportSubmitted()
      if (result.status === 'needsLogin') {
        setAccessToken(null)
        setUser((current) => current
          ? { id: current.id, email: current.email, offlineOnly: true }
          : null
        )
        navigate('login')
        break
      }
    }
    setSendingReportId(null)
    await refreshQueuedReports(user.id)
    return outcomes.find((item) => item.clientUuid === selectedReport?.clientUuid)?.result || null
  }, [accessToken, handleReportSubmitted, navigate, refreshQueuedReports, user])

  const handleDeleteQueued = useCallback(async (clientUuid) => {
    if (!user?.id) return
    await deleteQueuedReport(clientUuid, user.id)
    await refreshQueuedReports(user.id)
  }, [refreshQueuedReports, user?.id])

  useEffect(() => {
    if (!user?.id) {
      setQueuedReports([])
      return
    }
    refreshQueuedReports(user.id)
  }, [refreshQueuedReports, user?.id])

  useEffect(() => {
    if (!accessToken || !user?.id || !isOnline) return
    sendQueued()
  }, [accessToken, isOnline, sendQueued, user?.id])

  const onEachArrondissement = useCallback(
    (feature, layer) => {
      const props = feature.properties || {}
      const primary = getLocalizedField(props, 'name', lang)
      const secondary = lang === 'fr' ? props.name_ar : props.name_fr
      const dirAttr = lang === 'ar' ? 'rtl' : 'ltr'
      const html = `
        <div dir="${dirAttr}">
          <div>${escapeHtml(primary)}</div>
          ${secondary ? `<div class="tooltip-ar">${escapeHtml(secondary)}</div>` : ''}
        </div>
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
    },
    [lang]
  )

  const toggleLanguage = useCallback(
    (nextLang) => {
      if (i18n.language !== nextLang) {
        i18n.changeLanguage(nextLang)
      }
    },
    [i18n]
  )

  const resolvedLocateState =
    locateState.status === 'outside'
      ? {
          status: 'outside',
          message: translateApiError(locateState.rawError, t, 'map.outsideArea'),
        }
      : locateState.status === 'error'
        ? {
            status: 'error',
            message: locateState.offline
              ? t(`offline.${locateState.offlineReason === 'boundariesUnavailable' ? 'boundariesUnavailable' : 'locationVerifyFailed'}`)
              : translateApiError(locateState.rawError, t, 'map.locateError'),
          }
        : locateState

  const resolvedReportLocateState =
    reportLocateState.status === 'outside'
      ? {
          status: 'outside',
          message: translateApiError(reportLocateState.rawError, t, 'map.outsideArea'),
        }
      : reportLocateState.status === 'error'
        ? {
            status: 'error',
            message: reportLocateState.offline
              ? t(`offline.${reportLocateState.offlineReason === 'boundariesUnavailable' ? 'boundariesUnavailable' : 'locationVerifyFailed'}`)
              : translateApiError(reportLocateState.rawError, t, 'map.locateError'),
          }
        : reportLocateState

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
            <img src="/logo-option-1-fr-dark.svg" alt={t('app.brand')} />
          </button>
          <span className="disclaimer-text">{t('app.disclaimer')}</span>
        </div>

        <nav className="banner-actions" aria-label={t('nav.ariaLabel')}>
          <div className="lang-switcher" role="group" aria-label={t('nav.languageLabel')}>
            <button
              type="button"
              className={`lang-btn${lang === 'fr' ? ' active' : ''}`}
              onClick={() => toggleLanguage('fr')}
              aria-pressed={lang === 'fr'}
              lang="fr"
            >
              FR
            </button>
            <span className="lang-sep" aria-hidden="true">/</span>
            <button
              type="button"
              className={`lang-btn${lang === 'ar' ? ' active' : ''}`}
              onClick={() => toggleLanguage('ar')}
              aria-pressed={lang === 'ar'}
              lang="ar"
            >
              العربية
            </button>
          </div>
          {(view === 'dashboard' || view === 'myReports') && (
            <button
              type="button"
              className="nav-btn"
              onClick={() => navigate('map')}
            >
              {t('nav.map')}
            </button>
          )}
          {user && (
            <button
              type="button"
              className={`nav-btn${view === 'myReports' ? ' nav-btn-active' : ''}`}
              onClick={() => navigate('myReports')}
            >
              {t('nav.myReports')}
            </button>
          )}
          {canAccessDashboard && (
            <button
              type="button"
              className={`nav-btn${view === 'dashboard' ? ' nav-btn-active' : ' nav-btn-primary'}`}
              onClick={() => navigate('dashboard')}
            >
              {t('nav.dashboard')}
            </button>
          )}
          {user ? (
            <>
              <div className="user-pill" title={user.email}>
                <span className="user-email" dir="ltr">{user.email}</span>
                <span className="role-badge">
                  {user.offlineOnly
                    ? t('offline.accountStored')
                    : t(`roles.${user.role}`, { defaultValue: user.role })}
                </span>
              </div>
              <button type="button" className="nav-btn" onClick={handleLogout}>
                {t('nav.logout')}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="nav-btn"
                onClick={() => navigate('login')}
              >
                {t('nav.login')}
              </button>
              <button
                type="button"
                className="nav-btn nav-btn-primary"
                onClick={() => navigate('register')}
              >
                {t('nav.register')}
              </button>
            </>
          )}
        </nav>
      </header>

      <OfflineQueue
        reports={queuedReports}
        isOnline={isOnline}
        canSend={Boolean(accessToken && user?.id)}
        sendingId={sendingReportId}
        onSend={sendQueued}
        onDelete={handleDeleteQueued}
        onLogin={() => {
          setPendingReportAfterLogin(false)
          navigate('login')
        }}
      />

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
              <p>{t('common.checkingSession')}</p>
            </div>
          </main>
        ) : !user || !accessToken ? (
          <main className="dash-guard-page">
            <div className="dash-guard-card">
              <h1>{t('myReports.title')}</h1>
              <p>{t('myReports.loginPrompt')}</p>
              <div className="dash-guard-actions">
                <button
                  type="button"
                  className="auth-submit"
                  onClick={() => {
                    setPendingMyReportsAfterLogin(true)
                    navigate('login')
                  }}
                >
                  {t('auth.loginSubmit')}
                </button>
                <button
                  type="button"
                  className="report-btn-secondary"
                  onClick={() => navigate('map')}
                >
                  {t('common.backToMap')}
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
              <p>{t('common.checkingSession')}</p>
            </div>
          </main>
        ) : !user || !accessToken ? (
          <main className="dash-guard-page">
            <div className="dash-guard-card">
              <h1>{t('dashboard.title')}</h1>
              <p>{t('dashboard.loginPrompt')}</p>
              <div className="dash-guard-actions">
                <button
                  type="button"
                  className="auth-submit"
                  onClick={() => {
                    setPendingDashboardAfterLogin(true)
                    navigate('login')
                  }}
                >
                  {t('auth.loginSubmit')}
                </button>
                <button
                  type="button"
                  className="report-btn-secondary"
                  onClick={() => navigate('map')}
                >
                  {t('common.backToMap')}
                </button>
              </div>
            </div>
          </main>
        ) : !canAccessDashboard ? (
          <main className="dash-guard-page">
            <div className="dash-guard-card">
              <h1>{t('dashboard.accessDeniedTitle')}</h1>
              <p>{t('dashboard.accessDeniedBody')}</p>
              <div className="dash-guard-actions">
                <button
                  type="button"
                  className="auth-submit"
                  onClick={() => navigate('map')}
                >
                  {t('common.backToMap')}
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
          <div className="map-ltr-shell" dir="ltr">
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
                  key={`arr-layer-${lang}`}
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
                    <div className="locate-popup" dir={lang === 'ar' ? 'rtl' : 'ltr'}>
                      {resolvedLocateState.status === 'loading' && (
                        <div className="locate-loading">{t('map.locating')}</div>
                      )}
                      {resolvedLocateState.status === 'found' && (
                        <>
                          <div className="locate-title">
                            {getLocalizedField(resolvedLocateState.data, 'name', lang)}
                          </div>
                          {(lang === 'fr'
                            ? resolvedLocateState.data.name_ar
                            : resolvedLocateState.data.name_fr) && (
                            <div className="locate-ar">
                              {lang === 'fr'
                                ? resolvedLocateState.data.name_ar
                                : resolvedLocateState.data.name_fr}
                            </div>
                          )}
                        </>
                      )}
                      {resolvedLocateState.status === 'outside' && (
                        <div className="locate-outside">{resolvedLocateState.message}</div>
                      )}
                      {resolvedLocateState.status === 'error' && (
                        <div className="locate-error">{resolvedLocateState.message}</div>
                      )}
                      <div className="locate-coords" dir="ltr">
                        {pin[0].toFixed(5)}, {pin[1].toFixed(5)}
                      </div>
                    </div>
                  </Popup>
                </Marker>
              )}
            </MapContainer>
          </div>

          {!reportOpen && (
            <>
              <button
                type="button"
                className="report-fab"
                onClick={handleOpenReport}
              >
                {t('map.reportFab')}
              </button>

              <div className="legend-container">
                {legendOpen && (
                  <div className="legend-panel" role="region" aria-label={t('map.legendAria')}>
                    {REPORT_STATUS_ORDER.map((statusKey) => (
                      <div key={statusKey} className="legend-row">
                        <span
                          className="legend-dot"
                          style={{ background: getStatusColor(statusKey) }}
                        />
                        <span>{t(`statuses.${statusKey}`)}</span>
                      </div>
                    ))}
                  </div>
                )}
                <button
                  type="button"
                  className="legend-toggle"
                  onClick={() => setLegendOpen((open) => !open)}
                  aria-expanded={legendOpen}
                >
                  {legendOpen ? t('map.hideLegend') : t('map.legend')}
                </button>
              </div>
            </>
          )}

          {reportOpen && (
            <ReportSheet
              accessToken={accessToken}
              ownerId={user?.id}
              categories={categories}
              reportPin={reportPin}
              locateState={resolvedReportLocateState}
              onUseGps={handleUseGps}
              gpsLoading={gpsLoading}
              gpsError={gpsErrorKey ? t(gpsErrorKey) : null}
              onClose={handleCloseReport}
              onSubmitted={handleReportSubmitted}
              onQueueChanged={() => refreshQueuedReports(user?.id)}
              onSendQueued={sendQueued}
              onRequireLogin={() => {
                setAccessToken(null)
                setUser((current) => current
                  ? { id: current.id, email: current.email, offlineOnly: true }
                  : null
                )
                setReportOpen(false)
                setPendingReportAfterLogin(false)
                navigate('login')
              }}
            />
          )}

          {loadErrorKey && (
            <div className="map-error-toast" role="alert">
              {t(loadErrorKey)}
            </div>
          )}
        </main>
      )}
    </div>
  )
}

export default App
