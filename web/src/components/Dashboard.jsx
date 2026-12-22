import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import HeatMapPanel from './HeatMapPanel.jsx'
import {
  getLocalizedCategoryName,
  getLocalizedField,
  isDefaultHistoryNote,
  translateApiError,
  translateDefaultHistoryNote,
} from '../i18n.js'
import {
  ALLOWED_STATUS_TRANSITIONS,
  formatDate,
  getStatusMeta,
  NOTE_REQUIRED_STATUSES,
  OPEN_STATUSES_PARAM,
  REPORT_STATUS_ORDER,
} from '../lib/reportStatus.js'

const PAGE_LIMIT = 20

const TRANSITION_BUTTON_TONE = {
  acknowledged: 'warn',
  in_progress: 'info',
  resolved: 'success',
  rejected: 'danger',
  duplicate: 'purple',
}

const INITIAL_FILTERS = {
  arrondissement: '',
  category: '',
  status: '',
  from: '',
  to: '',
}

function buildQueryParams(filters, isAgent, extra = {}) {
  const params = new URLSearchParams()
  if (!isAgent && filters.arrondissement) {
    params.set('arrondissement', filters.arrondissement)
  }
  if (filters.category) params.set('category', filters.category)
  if (filters.status) params.set('status', filters.status)
  if (filters.from) params.set('from', filters.from)
  if (filters.to) params.set('to', filters.to)
  for (const [k, v] of Object.entries(extra)) {
    if (v !== undefined && v !== null && String(v) !== '') {
      params.set(k, String(v))
    }
  }
  return params
}

export default function Dashboard({
  accessToken,
  user,
  arrondissements,
  categories,
  onRequireLogin,
  onPublicDataChanged,
}) {
  const { t, i18n } = useTranslation()
  const lang = i18n.language === 'ar' ? 'ar' : 'fr'
  const numberLocale = lang === 'ar' ? 'ar-MA' : 'fr-FR'

  const isAgent = user?.role === 'agent'
  const isAdmin = user?.role === 'admin'

  const [filters, setFilters] = useState(INITIAL_FILTERS)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [activeTab, setActiveTab] = useState('list')
  const [page, setPage] = useState(1)
  const [reloadTick, setReloadTick] = useState(0)

  const [reportsData, setReportsData] = useState({
    items: [],
    pagination: { page: 1, limit: PAGE_LIMIT, total: 0, totalPages: 1 },
  })
  const [listLoading, setListLoading] = useState(true)
  const [listError, setListError] = useState(null)

  const [stats, setStats] = useState(null)
  const [statsLoading, setStatsLoading] = useState(true)
  const [statsError, setStatsError] = useState(null)

  const [heatPoints, setHeatPoints] = useState([])
  const [heatLoading, setHeatLoading] = useState(true)
  const [heatError, setHeatError] = useState(null)

  const [selectedId, setSelectedId] = useState(null)
  const [detail, setDetail] = useState(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState(null)

  const [noteInput, setNoteInput] = useState('')
  const [actionError, setActionError] = useState(null)
  const [actionSuccess, setActionSuccess] = useState(null)
  const [actionPending, setActionPending] = useState(false)

  const noteTextareaRef = useRef(null)

  const formatMedianDays = useCallback(
    (value) => {
      if (value === null || value === undefined || !Number.isFinite(Number(value))) {
        return '—'
      }
      const formatted = Number(value).toLocaleString(numberLocale, {
        minimumFractionDigits: 0,
        maximumFractionDigits: 1,
      })
      return t('common.daysShort', { value: formatted })
    },
    [numberLocale, t]
  )

  const arrondissementOptions = useMemo(() => {
    const features = arrondissements?.features || []
    return features
      .map((f) => ({
        id: f.properties?.id,
        name_fr: f.properties?.name_fr || '',
        name_ar: f.properties?.name_ar || '',
      }))
      .filter((a) => a.id !== undefined && a.id !== null)
      .sort((a, b) =>
        getLocalizedField(a, 'name', lang).localeCompare(
          getLocalizedField(b, 'name', lang),
          lang
        )
      )
  }, [arrondissements, lang])

  const agentArrondissementName = useMemo(() => {
    if (!isAgent) return null
    const match = arrondissementOptions.find(
      (a) => String(a.id) === String(user?.arrondissement_id)
    )
    if (match) return getLocalizedField(match, 'name', lang)
    const fromUser = getLocalizedField(user, 'arrondissement_name', lang)
    return fromUser || t('dashboard.arrondissementFallback', { id: user?.arrondissement_id })
  }, [isAgent, arrondissementOptions, user, lang, t])

  const activeFilterCount = useMemo(() => {
    let count = 0
    if (!isAgent && filters.arrondissement) count += 1
    if (filters.category) count += 1
    if (filters.status) count += 1
    if (filters.from) count += 1
    if (filters.to) count += 1
    return count
  }, [filters, isAgent])

  const authHeaders = useMemo(
    () => ({ Authorization: `Bearer ${accessToken}` }),
    [accessToken]
  )

  const handleAuthStatus = useCallback(
    (status) => {
      if (status === 401) {
        onRequireLogin()
        return true
      }
      return false
    },
    [onRequireLogin]
  )

  useEffect(() => {
    if (!accessToken) return
    const controller = new AbortController()
    const params = buildQueryParams(filters, isAgent, { page, limit: PAGE_LIMIT })

    setListLoading(true)
    setListError(null)
    fetch(`/api/dashboard/reports?${params.toString()}`, {
      headers: authHeaders,
      signal: controller.signal,
    })
      .then(async (res) => {
        if (handleAuthStatus(res.status)) return null
        const body = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(body.error || '')
        return body
      })
      .then((data) => {
        if (!data) return
        setReportsData(data)
      })
      .catch((err) => {
        if (err.name === 'AbortError') return
        setListError(translateApiError(err.message, t, 'dashboard.listLoadError'))
      })
      .finally(() => {
        if (!controller.signal.aborted) setListLoading(false)
      })

    return () => controller.abort()
  }, [accessToken, authHeaders, filters, isAgent, page, reloadTick, handleAuthStatus, t])

  useEffect(() => {
    if (!accessToken) return
    const controller = new AbortController()
    const params = buildQueryParams(filters, isAgent)
    const qs = params.toString()

    setStatsLoading(true)
    setStatsError(null)
    fetch(`/api/stats${qs ? `?${qs}` : ''}`, {
      headers: authHeaders,
      signal: controller.signal,
    })
      .then(async (res) => {
        if (handleAuthStatus(res.status)) return null
        const body = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(body.error || '')
        return body
      })
      .then((data) => {
        if (data) setStats(data)
      })
      .catch((err) => {
        if (err.name === 'AbortError') return
        setStatsError(translateApiError(err.message, t, 'dashboard.statsLoadError'))
      })
      .finally(() => {
        if (!controller.signal.aborted) setStatsLoading(false)
      })

    setHeatLoading(true)
    setHeatError(null)
    fetch(`/api/stats/heat${qs ? `?${qs}` : ''}`, {
      headers: authHeaders,
      signal: controller.signal,
    })
      .then(async (res) => {
        if (handleAuthStatus(res.status)) return null
        const body = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(body.error || '')
        return body
      })
      .then((data) => {
        if (data && Array.isArray(data.points)) setHeatPoints(data.points)
      })
      .catch((err) => {
        if (err.name === 'AbortError') return
        setHeatError(translateApiError(err.message, t, 'heat.loadError'))
      })
      .finally(() => {
        if (!controller.signal.aborted) setHeatLoading(false)
      })

    return () => controller.abort()
  }, [accessToken, authHeaders, filters, isAgent, reloadTick, handleAuthStatus, t])

  useEffect(() => {
    if (!accessToken || !selectedId) {
      setDetail(null)
      setDetailError(null)
      return
    }
    const controller = new AbortController()
    setDetailLoading(true)
    setDetailError(null)
    setActionError(null)
    setActionSuccess(null)

    fetch(`/api/dashboard/reports/${selectedId}`, {
      headers: authHeaders,
      signal: controller.signal,
    })
      .then(async (res) => {
        if (handleAuthStatus(res.status)) return null
        const body = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(body.error || '')
        return body
      })
      .then((data) => {
        if (data) setDetail(data)
      })
      .catch((err) => {
        if (err.name === 'AbortError') return
        setDetailError(translateApiError(err.message, t, 'dashboard.detailLoadError'))
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailLoading(false)
      })

    return () => controller.abort()
  }, [accessToken, authHeaders, selectedId, handleAuthStatus, t])

  const updateFilter = useCallback((key, value) => {
    setFilters((prev) => ({ ...prev, [key]: value }))
    setPage(1)
  }, [])

  const resetFilters = useCallback(() => {
    setFilters(INITIAL_FILTERS)
    setPage(1)
  }, [])

  const handleSelectReport = useCallback((report) => {
    setSelectedId(report.id)
    setDetail((prev) => (prev?.id === report.id ? prev : { ...report, history: [] }))
    setNoteInput('')
    setActionError(null)
    setActionSuccess(null)
  }, [])

  const handlePatch = useCallback(
    async (payload, successMsg) => {
      if (!selectedId || !accessToken) return
      setActionPending(true)
      setActionError(null)
      setActionSuccess(null)

      try {
        const res = await fetch(`/api/reports/${selectedId}`, {
          method: 'PATCH',
          headers: {
            ...authHeaders,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        })

        if (handleAuthStatus(res.status)) return

        const body = await res.json().catch(() => ({}))
        if (!res.ok) {
          setActionError(translateApiError(body.error, t, 'dashboard.updateError'))
          return
        }

        setDetail(body)
        if (payload.note) setNoteInput('')
        setActionSuccess(successMsg || t('dashboard.updateSuccess'))
        setReloadTick((tick) => tick + 1)
        if (onPublicDataChanged) onPublicDataChanged()
      } catch {
        setActionError(t('common.networkError'))
      } finally {
        setActionPending(false)
      }
    },
    [selectedId, accessToken, authHeaders, handleAuthStatus, onPublicDataChanged, t]
  )

  const handleTransitionClick = useCallback(
    (nextStatus) => {
      const trimmedNote = noteInput.trim()
      if (NOTE_REQUIRED_STATUSES.has(nextStatus) && !trimmedNote) {
        setActionError(t('dashboard.noteRequiredStatus'))
        noteTextareaRef.current?.focus()
        return
      }
      const payload = { status: nextStatus }
      if (trimmedNote) payload.note = trimmedNote
      const label = getStatusMeta(nextStatus, t).label
      handlePatch(payload, t('dashboard.statusUpdated', { status: label }))
    },
    [noteInput, handlePatch, t]
  )

  const handleAddNote = useCallback(
    (event) => {
      event.preventDefault()
      const trimmedNote = noteInput.trim()
      if (!trimmedNote) {
        setActionError(t('dashboard.noteRequiredAdd'))
        noteTextareaRef.current?.focus()
        return
      }
      handlePatch({ note: trimmedNote }, t('dashboard.noteAdded'))
    },
    [noteInput, handlePatch, t]
  )

  const handlePhotoApproval = useCallback(
    (approved) => {
      const trimmedNote = noteInput.trim()
      const payload = { photo_approved: approved }
      if (trimmedNote) payload.note = trimmedNote
      handlePatch(
        payload,
        approved ? t('dashboard.photoApprovedSuccess') : t('dashboard.photoHiddenSuccess')
      )
    },
    [noteInput, handlePatch, t]
  )

  const { items, pagination } = reportsData
  const allowedNextStatuses = detail ? ALLOWED_STATUS_TRANSITIONS[detail.status] || [] : []
  const byStatus = stats?.by_status || {}
  const effectiveHeatArrondissementId = isAgent
    ? user?.arrondissement_id
    : filters.arrondissement || null

  return (
    <main className="dash-page">
      <div className="dash-header-row">
        <div className="dash-title-group">
          <h1 className="dash-title">{t('dashboard.title')}</h1>
          <span className="dash-scope-badge">
            {isAgent
              ? t('dashboard.scopeAgent', { name: agentArrondissementName })
              : t('dashboard.scopeAll')}
          </span>
        </div>

        <button
          type="button"
          className="dash-refresh-btn"
          onClick={() => setReloadTick((tick) => tick + 1)}
          disabled={listLoading || statsLoading}
        >
          {t('common.refresh')}
        </button>
      </div>

      <section className="dash-stats-grid" aria-label={t('dashboard.statsAria')}>
        <div className="dash-stat-card">
          <span className="dash-stat-label">{t('dashboard.statTotal')}</span>
          <strong className="dash-stat-value">{statsLoading ? '…' : stats?.total ?? 0}</strong>
        </div>
        <div className="dash-stat-card dash-stat-new">
          <span className="dash-stat-label">{t('dashboard.statNew')}</span>
          <strong className="dash-stat-value">{statsLoading ? '…' : byStatus.new ?? 0}</strong>
        </div>
        <div className="dash-stat-card dash-stat-ack">
          <span className="dash-stat-label">{t('dashboard.statAcknowledged')}</span>
          <strong className="dash-stat-value">
            {statsLoading ? '…' : byStatus.acknowledged ?? 0}
          </strong>
        </div>
        <div className="dash-stat-card dash-stat-prog">
          <span className="dash-stat-label">{t('dashboard.statInProgress')}</span>
          <strong className="dash-stat-value">
            {statsLoading ? '…' : byStatus.in_progress ?? 0}
          </strong>
        </div>
        <div className="dash-stat-card dash-stat-res">
          <span className="dash-stat-label">{t('dashboard.statResolved')}</span>
          <strong className="dash-stat-value">
            {statsLoading ? '…' : byStatus.resolved ?? 0}
          </strong>
        </div>
        <div className="dash-stat-card dash-stat-median">
          <span className="dash-stat-label">{t('dashboard.statMedian')}</span>
          <strong className="dash-stat-value">
            {statsLoading ? '…' : formatMedianDays(stats?.median_days_to_resolve)}
          </strong>
        </div>
      </section>

      {statsError && (
        <div className="dash-error" role="alert">
          {statsError}
        </div>
      )}

      {!statsLoading && stats && (
        <div className="dash-secondary-counts">
          <span>
            {t('dashboard.secondaryOpen')} <strong>{stats.open_count ?? 0}</strong>
          </span>
          <span>
            {t('dashboard.secondaryRejected')} <strong>{byStatus.rejected ?? 0}</strong>
          </span>
          <span>
            {t('dashboard.secondaryDuplicate')} <strong>{byStatus.duplicate ?? 0}</strong>
          </span>
        </div>
      )}

      {isAdmin && Array.isArray(stats?.by_arrondissement) && stats.by_arrondissement.length > 0 && (
        <details className="dash-arr-breakdown">
          <summary>
            {t('dashboard.arrBreakdownTitle', { count: stats.by_arrondissement.length })}
          </summary>
          <div className="dash-arr-chips">
            {stats.by_arrondissement.map((row) => {
              const active = String(filters.arrondissement) === String(row.arrondissement_id)
              return (
                <button
                  key={row.arrondissement_id}
                  type="button"
                  className={`dash-arr-chip${active ? ' active' : ''}`}
                  onClick={() =>
                    updateFilter('arrondissement', active ? '' : String(row.arrondissement_id))
                  }
                >
                  <span className="dash-arr-chip-name">
                    {getLocalizedField(row, 'name', lang)}
                  </span>
                  <span className="dash-arr-chip-counts">
                    {t('dashboard.arrChipCounts', {
                      total: row.total,
                      open: row.open_count,
                    })}
                  </span>
                </button>
              )
            })}
          </div>
        </details>
      )}

      <section className="dash-filters-wrapper" aria-label={t('dashboard.filtersAria')}>
        <div className="dash-filters-mobile-bar">
          <button
            type="button"
            className="dash-filter-toggle-btn"
            onClick={() => setFiltersOpen((o) => !o)}
            aria-expanded={filtersOpen}
          >
            {filtersOpen ? t('dashboard.filtersHide') : t('dashboard.filtersShow')}
            {activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}
          </button>
          {activeFilterCount > 0 && (
            <button type="button" className="dash-link-btn" onClick={resetFilters}>
              {t('dashboard.filtersReset')}
            </button>
          )}
        </div>

        <div className={`dash-filters-grid${filtersOpen ? ' open' : ''}`}>
          <label className="dash-filter-field">
            {t('dashboard.filterArrondissement')}
            <select
              className="dash-input"
              value={isAgent ? String(user?.arrondissement_id ?? '') : filters.arrondissement}
              disabled={isAgent}
              onChange={(e) => updateFilter('arrondissement', e.target.value)}
            >
              {isAgent ? (
                <option value={String(user?.arrondissement_id ?? '')}>
                  {agentArrondissementName}
                </option>
              ) : (
                <>
                  <option value="">{t('dashboard.filterAllM')}</option>
                  {arrondissementOptions.map((a) => (
                    <option key={a.id} value={String(a.id)}>
                      {getLocalizedField(a, 'name', lang)}
                    </option>
                  ))}
                </>
              )}
            </select>
          </label>

          <label className="dash-filter-field">
            {t('dashboard.filterCategory')}
            <select
              className="dash-input"
              value={filters.category}
              onChange={(e) => updateFilter('category', e.target.value)}
            >
              <option value="">{t('dashboard.filterAllF')}</option>
              {categories.map((cat) => (
                <option key={cat.id} value={cat.code}>
                  {getLocalizedCategoryName(cat, lang, t)}
                </option>
              ))}
            </select>
          </label>

          <label className="dash-filter-field">
            {t('dashboard.filterStatus')}
            <select
              className="dash-input"
              value={filters.status}
              onChange={(e) => updateFilter('status', e.target.value)}
            >
              <option value="">{t('dashboard.filterAllM')}</option>
              <option value={OPEN_STATUSES_PARAM}>{t('dashboard.filterOpenOnly')}</option>
              {REPORT_STATUS_ORDER.map((statusKey) => (
                <option key={statusKey} value={statusKey}>
                  {t(`statuses.${statusKey}`)}
                </option>
              ))}
            </select>
          </label>

          <label className="dash-filter-field">
            {t('dashboard.filterFrom')}
            <input
              type="date"
              className="dash-input"
              dir="ltr"
              value={filters.from}
              max={filters.to || undefined}
              onChange={(e) => updateFilter('from', e.target.value)}
            />
          </label>

          <label className="dash-filter-field">
            {t('dashboard.filterTo')}
            <input
              type="date"
              className="dash-input"
              dir="ltr"
              value={filters.to}
              min={filters.from || undefined}
              onChange={(e) => updateFilter('to', e.target.value)}
            />
          </label>

          <div className="dash-filter-reset-cell">
            <button
              type="button"
              className="dash-reset-btn"
              onClick={resetFilters}
              disabled={activeFilterCount === 0}
            >
              {t('dashboard.filtersReset')}
            </button>
          </div>
        </div>
      </section>

      <div className="dash-tabs" role="tablist" aria-label={t('dashboard.viewTabsAria')}>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'list'}
          className={`dash-tab${activeTab === 'list' ? ' active' : ''}`}
          onClick={() => setActiveTab('list')}
        >
          {t('dashboard.tabList', { count: pagination.total })}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'heat'}
          className={`dash-tab${activeTab === 'heat' ? ' active' : ''}`}
          onClick={() => setActiveTab('heat')}
        >
          {t('dashboard.tabHeat')}
        </button>
      </div>

      {activeTab === 'heat' ? (
        <HeatMapPanel
          points={heatPoints}
          loading={heatLoading}
          error={heatError}
          arrondissements={arrondissements}
          selectedArrondissementId={effectiveHeatArrondissementId}
        />
      ) : (
        <div className={`dash-workspace${selectedId ? ' has-selection' : ''}`}>
          <section className="dash-list-pane" aria-label={t('dashboard.listAria')}>
            <div className="dash-list-meta">{t('dashboard.sortNote')}</div>

            {listError && (
              <div className="dash-error" role="alert">
                {listError}
              </div>
            )}

            {listLoading ? (
              <div className="dash-empty">{t('dashboard.listLoading')}</div>
            ) : items.length === 0 ? (
              <div className="dash-empty">{t('dashboard.listEmpty')}</div>
            ) : (
              <ul className="dash-report-list">
                {items.map((report) => {
                  const meta = getStatusMeta(report.status, t)
                  const isSelected = report.id === selectedId
                  return (
                    <li key={report.id}>
                      <button
                        type="button"
                        className={`dash-report-item${isSelected ? ' selected' : ''}`}
                        onClick={() => handleSelectReport(report)}
                      >
                        <div className="dash-report-item-top">
                          <span
                            className="report-status-badge"
                            style={{ background: meta.color }}
                          >
                            {meta.label}
                          </span>
                          <span className="dash-report-date">
                            {formatDate(report.created_at, lang)}
                          </span>
                        </div>
                        <div className="dash-report-cat">
                          {getLocalizedCategoryName(report, lang, t)}
                        </div>
                        <div className="dash-report-arr">
                          {getLocalizedField(report, 'arrondissement_name', lang)}
                        </div>
                        {report.description && (
                          <p className="dash-report-desc" dir="auto">
                            {report.description}
                          </p>
                        )}
                        {report.photo_url && (
                          <span
                            className={`dash-photo-tag${report.photo_approved ? ' approved' : ''}`}
                          >
                            {report.photo_approved
                              ? t('dashboard.photoTagApproved')
                              : t('dashboard.photoTagPending')}
                          </span>
                        )}
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}

            {pagination.totalPages > 1 && (
              <nav className="dash-pagination" aria-label={t('myReports.paginationAria')}>
                <button
                  type="button"
                  className="dash-page-btn"
                  disabled={pagination.page <= 1 || listLoading}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  <span className="dir-arrow" aria-hidden="true">←</span> {t('common.previous')}
                </button>
                <span className="dash-page-info">
                  {t('common.pageOf', {
                    page: pagination.page,
                    totalPages: pagination.totalPages,
                  })}
                </span>
                <button
                  type="button"
                  className="dash-page-btn"
                  disabled={pagination.page >= pagination.totalPages || listLoading}
                  onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
                >
                  {t('common.next')} <span className="dir-arrow" aria-hidden="true">→</span>
                </button>
              </nav>
            )}
          </section>

          <aside className="dash-detail-pane" aria-label={t('dashboard.detailAria')}>
            {!selectedId ? (
              <div className="dash-detail-placeholder">
                {t('dashboard.detailPlaceholder')}
              </div>
            ) : (
              <div className="dash-detail-card">
                <button
                  type="button"
                  className="dash-detail-back"
                  onClick={() => setSelectedId(null)}
                >
                  <span className="dir-arrow" aria-hidden="true">←</span> {t('common.backToList')}
                </button>

                {detailError && (
                  <div className="dash-error" role="alert">
                    {detailError}
                  </div>
                )}

                {detail && (
                  <>
                    <div className="dash-detail-header">
                      <span
                        className="report-status-badge"
                        style={{ background: getStatusMeta(detail.status, t).color }}
                      >
                        {getStatusMeta(detail.status, t).label}
                      </span>
                      <span className="dash-detail-id" dir="ltr" title={detail.id}>
                        #{detail.id.slice(0, 8)}
                      </span>
                    </div>

                    <h2 className="dash-detail-title">
                      {getLocalizedCategoryName(detail, lang, t)}
                    </h2>
                    <div className="dash-detail-sub">
                      <span>{getLocalizedField(detail, 'arrondissement_name', lang)}</span>
                      <span>·</span>
                      <span>{formatDate(detail.created_at, lang)}</span>
                    </div>
                    <div className="dash-detail-coords" dir="ltr">
                      {Number(detail.lat).toFixed(5)}, {Number(detail.lng).toFixed(5)}
                    </div>

                    {detail.description ? (
                      <p className="dash-detail-desc" dir="auto">
                        {detail.description}
                      </p>
                    ) : (
                      <p className="dash-detail-desc muted">{t('common.noDescription')}</p>
                    )}

                    {detail.photo_url && (
                      <section className="dash-section">
                        <div className="dash-section-head">
                          <h3>{t('dashboard.photoHeading')}</h3>
                          <span
                            className={`dash-photo-tag${detail.photo_approved ? ' approved' : ''}`}
                          >
                            {detail.photo_approved
                              ? t('dashboard.photoApprovedBadge')
                              : t('dashboard.photoHiddenBadge')}
                          </span>
                        </div>
                        <a href={detail.photo_url} target="_blank" rel="noopener noreferrer">
                          <img
                            src={detail.photo_url}
                            alt={t('common.photoAlt')}
                            className="dash-detail-photo"
                          />
                        </a>
                        <div className="dash-action-row">
                          <button
                            type="button"
                            className="dash-btn dash-btn-success"
                            disabled={actionPending || detail.photo_approved}
                            onClick={() => handlePhotoApproval(true)}
                          >
                            {t('dashboard.approvePhoto')}
                          </button>
                          <button
                            type="button"
                            className="dash-btn dash-btn-secondary"
                            disabled={actionPending || !detail.photo_approved}
                            onClick={() => handlePhotoApproval(false)}
                          >
                            {t('dashboard.hidePhoto')}
                          </button>
                        </div>
                      </section>
                    )}

                    <section className="dash-section">
                      <h3>{t('dashboard.actionsHeading')}</h3>

                      {actionError && (
                        <div className="dash-error" role="alert">
                          {actionError}
                        </div>
                      )}
                      {actionSuccess && (
                        <div className="dash-success" role="status">
                          {actionSuccess}
                        </div>
                      )}

                      <form onSubmit={handleAddNote} className="dash-note-form">
                        <label className="dash-filter-field">
                          {t('dashboard.noteLabel')}
                          <textarea
                            ref={noteTextareaRef}
                            className="dash-input dash-textarea"
                            dir="auto"
                            rows={3}
                            maxLength={1000}
                            value={noteInput}
                            onChange={(e) => setNoteInput(e.target.value)}
                            placeholder={t('dashboard.notePlaceholder')}
                            disabled={actionPending}
                          />
                        </label>
                        <button
                          type="submit"
                          className="dash-btn dash-btn-secondary"
                          disabled={actionPending || noteInput.trim().length === 0}
                        >
                          {t('dashboard.addNote')}
                        </button>
                      </form>

                      {allowedNextStatuses.length > 0 ? (
                        <div className="dash-transitions">
                          <span className="dash-transitions-label">
                            {t('dashboard.changeStatusLabel')}
                          </span>
                          <div className="dash-action-row wrap">
                            {allowedNextStatuses.map((nextStatus) => {
                              const label =
                                detail.status === 'resolved' && nextStatus === 'acknowledged'
                                  ? t('dashboard.transitions.reopen')
                                  : t(`dashboard.transitions.${nextStatus}`, {
                                      defaultValue: getStatusMeta(nextStatus, t).label,
                                    })
                              const tone = TRANSITION_BUTTON_TONE[nextStatus] || 'secondary'
                              const needsNote = NOTE_REQUIRED_STATUSES.has(nextStatus)
                              return (
                                <button
                                  key={nextStatus}
                                  type="button"
                                  className={`dash-btn dash-btn-${tone}`}
                                  disabled={actionPending}
                                  onClick={() => handleTransitionClick(nextStatus)}
                                >
                                  {label}
                                  {needsNote ? ' *' : ''}
                                </button>
                              )
                            })}
                          </div>
                        </div>
                      ) : (
                        <p className="dash-final-note">{t('dashboard.finalStatusNote')}</p>
                      )}
                    </section>

                    <section className="dash-section">
                      <h3>{t('history.heading')}</h3>
                      {detailLoading ? (
                        <div className="dash-history-empty">{t('history.loading')}</div>
                      ) : !detail.history || detail.history.length === 0 ? (
                        <div className="dash-history-empty">{t('history.empty')}</div>
                      ) : (
                        <ol className="dash-history-list">
                          {detail.history.map((entry) => {
                            const statusChanged = entry.old_status !== entry.new_status
                            const noteIsDefault = isDefaultHistoryNote(entry.note)
                            return (
                              <li key={entry.id} className="dash-history-item">
                                <div className="dash-history-top">
                                  <span className="dash-history-transition">
                                    {entry.old_status === null
                                      ? t('history.created', {
                                          status: getStatusMeta(entry.new_status, t).label,
                                        })
                                      : statusChanged
                                        ? t('history.changed', {
                                            oldStatus: getStatusMeta(entry.old_status, t).label,
                                            newStatus: getStatusMeta(entry.new_status, t).label,
                                          })
                                        : t('history.noteUpdate')}
                                  </span>
                                  <span className="dash-history-date">
                                    {formatDate(entry.at, lang)}
                                  </span>
                                </div>
                                {entry.note && (
                                  <p
                                    className="dash-history-note"
                                    dir={noteIsDefault ? undefined : 'auto'}
                                  >
                                    {translateDefaultHistoryNote(entry.note, t)}
                                  </p>
                                )}
                                <div className="dash-history-actor">
                                  <span dir="ltr">
                                    {entry.actor_email || t('common.systemActor')}
                                  </span>
                                  {entry.actor_role
                                    ? ` (${t(`roles.${entry.actor_role}`, {
                                        defaultValue: entry.actor_role,
                                      })})`
                                    : ''}
                                </div>
                              </li>
                            )
                          })}
                        </ol>
                      )}
                    </section>
                  </>
                )}
              </div>
            )}
          </aside>
        </div>
      )}
    </main>
  )
}
