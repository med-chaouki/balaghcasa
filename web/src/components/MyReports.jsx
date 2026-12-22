import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  getLocalizedCategoryName,
  getLocalizedField,
  isDefaultHistoryNote,
  translateApiError,
  translateDefaultHistoryNote,
} from '../i18n.js'
import { formatDate, getStatusMeta } from '../lib/reportStatus.js'

const PAGE_LIMIT = 20

export default function MyReports({ accessToken, onRequireLogin, onPublicDataChanged }) {
  const { t, i18n } = useTranslation()
  const lang = i18n.language === 'ar' ? 'ar' : 'fr'

  const [page, setPage] = useState(1)
  const [reloadTick, setReloadTick] = useState(0)

  const [reportsData, setReportsData] = useState({
    items: [],
    pagination: { page: 1, limit: PAGE_LIMIT, total: 0, totalPages: 1 },
  })
  const [listLoading, setListLoading] = useState(true)
  const [listError, setListError] = useState(null)

  const [selectedId, setSelectedId] = useState(null)
  const [detail, setDetail] = useState(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState(null)

  const [reopenNote, setReopenNote] = useState('')
  const [reopenError, setReopenError] = useState(null)
  const [reopenSuccess, setReopenSuccess] = useState(null)
  const [reopenPending, setReopenPending] = useState(false)

  const noteInputRef = useRef(null)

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
    const params = new URLSearchParams({ page: String(page), limit: String(PAGE_LIMIT) })

    setListLoading(true)
    setListError(null)
    fetch(`/api/me/reports?${params.toString()}`, {
      headers: authHeaders,
      signal: controller.signal,
    })
      .then(async (res) => {
        if (handleAuthStatus(res.status)) return null
        const body = await res.json().catch(() => ({}))
        if (!res.ok) {
          throw new Error(body.error || '')
        }
        return body
      })
      .then((data) => {
        if (data) setReportsData(data)
      })
      .catch((err) => {
        if (err.name === 'AbortError') return
        setListError(translateApiError(err.message, t, 'myReports.loadError'))
      })
      .finally(() => {
        if (!controller.signal.aborted) setListLoading(false)
      })

    return () => controller.abort()
  }, [accessToken, authHeaders, page, reloadTick, handleAuthStatus, t])

  useEffect(() => {
    if (!accessToken || !selectedId) {
      setDetail(null)
      setDetailError(null)
      return
    }
    const controller = new AbortController()
    setDetailLoading(true)
    setDetailError(null)
    setReopenError(null)
    setReopenSuccess(null)

    fetch(`/api/me/reports/${selectedId}`, {
      headers: authHeaders,
      signal: controller.signal,
    })
      .then(async (res) => {
        if (handleAuthStatus(res.status)) return null
        const body = await res.json().catch(() => ({}))
        if (!res.ok) {
          throw new Error(body.error || '')
        }
        return body
      })
      .then((data) => {
        if (data) setDetail(data)
      })
      .catch((err) => {
        if (err.name === 'AbortError') return
        setDetailError(translateApiError(err.message, t, 'myReports.detailLoadError'))
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailLoading(false)
      })

    return () => controller.abort()
  }, [accessToken, authHeaders, selectedId, handleAuthStatus, t])

  const handleSelectReport = useCallback((report) => {
    setSelectedId(report.id)
    setDetail((prev) => (prev?.id === report.id ? prev : { ...report, history: [] }))
    setReopenNote('')
    setReopenError(null)
    setReopenSuccess(null)
  }, [])

  const handleReopenSubmit = useCallback(
    async (event) => {
      event.preventDefault()
      if (!selectedId || !accessToken) return

      const trimmedNote = reopenNote.trim()
      if (!trimmedNote) {
        setReopenError(t('myReports.reopenNoteRequired'))
        noteInputRef.current?.focus()
        return
      }

      setReopenPending(true)
      setReopenError(null)
      setReopenSuccess(null)
      try {
        const res = await fetch(`/api/me/reports/${selectedId}/reopen`, {
          method: 'POST',
          headers: {
            ...authHeaders,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ note: trimmedNote }),
        })

        if (handleAuthStatus(res.status)) return

        const body = await res.json().catch(() => ({}))
        if (!res.ok) {
          setReopenError(translateApiError(body.error, t, 'myReports.reopenError'))
          return
        }

        setDetail(body)
        setReopenNote('')
        setReopenSuccess(t('myReports.reopenSuccess'))
        setReloadTick((tick) => tick + 1)
        if (onPublicDataChanged) onPublicDataChanged()
      } catch {
        setReopenError(t('common.networkError'))
      } finally {
        setReopenPending(false)
      }
    },
    [selectedId, accessToken, authHeaders, reopenNote, handleAuthStatus, onPublicDataChanged, t]
  )

  const { items, pagination } = reportsData

  return (
    <main className="dash-page">
      <div className="dash-header-row">
        <div className="dash-title-group">
          <h1 className="dash-title">{t('myReports.title')}</h1>
          <span className="dash-scope-badge">
            {t('myReports.count', { count: pagination.total })}
          </span>
        </div>

        <button
          type="button"
          className="dash-refresh-btn"
          onClick={() => setReloadTick((tick) => tick + 1)}
          disabled={listLoading}
        >
          {t('common.refresh')}
        </button>
      </div>

      <div className={`dash-workspace${selectedId ? ' has-selection' : ''}`}>
        <section className="dash-list-pane" aria-label={t('myReports.listAria')}>
          <div className="dash-list-meta">{t('myReports.sortNote')}</div>

          {listError && (
            <div className="dash-error" role="alert">
              {listError}
            </div>
          )}

          {listLoading ? (
            <div className="dash-empty">{t('myReports.loading')}</div>
          ) : items.length === 0 ? (
            <div className="dash-empty">{t('myReports.empty')}</div>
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
                            ? t('myReports.photoTagApproved')
                            : t('myReports.photoTagPending')}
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

        <aside className="dash-detail-pane" aria-label={t('myReports.detailAria')}>
          {!selectedId ? (
            <div className="dash-detail-placeholder">
              {t('myReports.detailPlaceholder')}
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
                        <h3>{t('myReports.photoHeading')}</h3>
                        <span
                          className={`dash-photo-tag${detail.photo_approved ? ' approved' : ''}`}
                        >
                          {detail.photo_approved
                            ? t('myReports.photoPublic')
                            : t('myReports.photoPending')}
                        </span>
                      </div>
                      <a href={detail.photo_url} target="_blank" rel="noopener noreferrer">
                        <img
                          src={detail.photo_url}
                          alt={t('common.photoAlt')}
                          className="dash-detail-photo"
                        />
                      </a>
                      {!detail.photo_approved && (
                        <p className="dash-photo-privacy-note">
                          {t('myReports.photoPrivacyNote')}
                        </p>
                      )}
                    </section>
                  )}

                  {reopenSuccess && (
                    <div className="dash-success" role="status">
                      {reopenSuccess}
                    </div>
                  )}

                  {detail.status === 'resolved' && (
                    <section className="dash-section">
                      <h3>{t('myReports.reopenHeading')}</h3>

                      {reopenError && (
                        <div className="dash-error" role="alert">
                          {reopenError}
                        </div>
                      )}

                      <form onSubmit={handleReopenSubmit} className="dash-note-form">
                        <label className="dash-filter-field">
                          {t('myReports.reopenNoteLabel')}
                          <textarea
                            ref={noteInputRef}
                            className="dash-input dash-textarea"
                            dir="auto"
                            rows={3}
                            maxLength={1000}
                            value={reopenNote}
                            onChange={(e) => setReopenNote(e.target.value)}
                            placeholder={t('myReports.reopenNotePlaceholder')}
                            disabled={reopenPending}
                          />
                        </label>
                        <button
                          type="submit"
                          className="dash-btn dash-btn-warn"
                          disabled={reopenPending}
                        >
                          {reopenPending
                            ? t('myReports.reopening')
                            : t('myReports.reopenButton')}
                        </button>
                      </form>
                    </section>
                  )}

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
                              {entry.actor_role && (
                                <div className="dash-history-actor">
                                  {t(`roles.${entry.actor_role}`, {
                                    defaultValue: entry.actor_role,
                                  })}
                                </div>
                              )}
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
    </main>
  )
}
