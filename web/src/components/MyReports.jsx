import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { formatDateFr, getStatusMeta } from '../lib/reportStatus.js'

const PAGE_LIMIT = 20

const ROLE_LABELS = {
  citizen: 'Citoyen',
  agent: 'Agent',
  admin: 'Admin',
}

export default function MyReports({ accessToken, onRequireLogin, onPublicDataChanged }) {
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
        if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`)
        return body
      })
      .then((data) => {
        if (data) setReportsData(data)
      })
      .catch((err) => {
        if (err.name === 'AbortError') return
        setListError(err.message || 'Impossible de charger vos signalements.')
      })
      .finally(() => {
        if (!controller.signal.aborted) setListLoading(false)
      })

    return () => controller.abort()
  }, [accessToken, authHeaders, page, reloadTick, handleAuthStatus])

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
        if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`)
        return body
      })
      .then((data) => {
        if (data) setDetail(data)
      })
      .catch((err) => {
        if (err.name === 'AbortError') return
        setDetailError(err.message || 'Impossible de charger le détail du signalement.')
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailLoading(false)
      })

    return () => controller.abort()
  }, [accessToken, authHeaders, selectedId, handleAuthStatus])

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
        setReopenError('Une note est obligatoire pour rouvrir ce signalement.')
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
          setReopenError(body.error || 'Impossible de rouvrir ce signalement.')
          return
        }

        setDetail(body)
        setReopenNote('')
        setReopenSuccess('Votre signalement a été rouvert et transmis.')
        setReloadTick((t) => t + 1)
        if (onPublicDataChanged) onPublicDataChanged()
      } catch {
        setReopenError('Impossible de contacter le serveur.')
      } finally {
        setReopenPending(false)
      }
    },
    [selectedId, accessToken, authHeaders, reopenNote, handleAuthStatus, onPublicDataChanged]
  )

  const { items, pagination } = reportsData

  return (
    <main className="dash-page">
      <div className="dash-header-row">
        <div className="dash-title-group">
          <h1 className="dash-title">Mes signalements</h1>
          <span className="dash-scope-badge">
            {pagination.total} signalement{pagination.total > 1 ? 's' : ''}
          </span>
        </div>

        <button
          type="button"
          className="dash-refresh-btn"
          onClick={() => setReloadTick((t) => t + 1)}
          disabled={listLoading}
        >
          Actualiser
        </button>
      </div>

      <div className={`dash-workspace${selectedId ? ' has-selection' : ''}`}>
        {/* List pane */}
        <section className="dash-list-pane" aria-label="Liste de mes signalements">
          <div className="dash-list-meta">Tri : les plus récents en premier</div>

          {listError && (
            <div className="dash-error" role="alert">
              {listError}
            </div>
          )}

          {listLoading ? (
            <div className="dash-empty">Chargement de vos signalements…</div>
          ) : items.length === 0 ? (
            <div className="dash-empty">Vous n’avez encore soumis aucun signalement.</div>
          ) : (
            <ul className="dash-report-list">
              {items.map((report) => {
                const meta = getStatusMeta(report.status)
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
                          {formatDateFr(report.created_at)}
                        </span>
                      </div>
                      <div className="dash-report-cat">{report.category_name_fr}</div>
                      <div className="dash-report-arr">{report.arrondissement_name_fr}</div>
                      {report.description && (
                        <p className="dash-report-desc">{report.description}</p>
                      )}
                      {report.photo_url && (
                        <span
                          className={`dash-photo-tag${report.photo_approved ? ' approved' : ''}`}
                        >
                          {report.photo_approved ? 'Photo publiée' : 'Photo en attente'}
                        </span>
                      )}
                    </button>
                  </li>
                )
              })}
            </ul>
          )}

          {pagination.totalPages > 1 && (
            <nav className="dash-pagination" aria-label="Pagination">
              <button
                type="button"
                className="dash-page-btn"
                disabled={pagination.page <= 1 || listLoading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                ← Précédent
              </button>
              <span className="dash-page-info">
                Page {pagination.page} / {pagination.totalPages}
              </span>
              <button
                type="button"
                className="dash-page-btn"
                disabled={pagination.page >= pagination.totalPages || listLoading}
                onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
              >
                Suivant →
              </button>
            </nav>
          )}
        </section>

        {/* Detail pane */}
        <aside className="dash-detail-pane" aria-label="Détail du signalement">
          {!selectedId ? (
            <div className="dash-detail-placeholder">
              Sélectionnez un signalement pour voir son état, votre photo et l’historique de
              suivi.
            </div>
          ) : (
            <div className="dash-detail-card">
              <button
                type="button"
                className="dash-detail-back"
                onClick={() => setSelectedId(null)}
              >
                ← Retour à la liste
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
                      style={{ background: getStatusMeta(detail.status).color }}
                    >
                      {getStatusMeta(detail.status).label}
                    </span>
                    <span className="dash-detail-id" title={detail.id}>
                      #{detail.id.slice(0, 8)}
                    </span>
                  </div>

                  <h2 className="dash-detail-title">{detail.category_name_fr}</h2>
                  <div className="dash-detail-sub">
                    <span>{detail.arrondissement_name_fr}</span>
                    <span>·</span>
                    <span>{formatDateFr(detail.created_at)}</span>
                  </div>
                  <div className="dash-detail-coords">
                    {Number(detail.lat).toFixed(5)}, {Number(detail.lng).toFixed(5)}
                  </div>

                  {detail.description ? (
                    <p className="dash-detail-desc">{detail.description}</p>
                  ) : (
                    <p className="dash-detail-desc muted">Aucune description fournie.</p>
                  )}

                  {detail.photo_url && (
                    <section className="dash-section">
                      <div className="dash-section-head">
                        <h3>Photo</h3>
                        <span
                          className={`dash-photo-tag${detail.photo_approved ? ' approved' : ''}`}
                        >
                          {detail.photo_approved
                            ? 'Visible sur la carte'
                            : 'En attente de validation'}
                        </span>
                      </div>
                      <a href={detail.photo_url} target="_blank" rel="noopener noreferrer">
                        <img
                          src={detail.photo_url}
                          alt="Photo du signalement"
                          className="dash-detail-photo"
                        />
                      </a>
                      {!detail.photo_approved && (
                        <p className="dash-photo-privacy-note">
                          Cette photo est visible uniquement par vous tant qu’elle n’a pas été
                          approuvée.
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
                      <h3>Le problème persiste ?</h3>

                      {reopenError && (
                        <div className="dash-error" role="alert">
                          {reopenError}
                        </div>
                      )}

                      <form onSubmit={handleReopenSubmit} className="dash-note-form">
                        <label className="dash-filter-field">
                          Motif de réouverture (obligatoire)
                          <textarea
                            ref={noteInputRef}
                            className="dash-input dash-textarea"
                            rows={3}
                            maxLength={1000}
                            value={reopenNote}
                            onChange={(e) => setReopenNote(e.target.value)}
                            placeholder="Expliquez pourquoi ce signalement doit être rouvert…"
                            disabled={reopenPending}
                          />
                        </label>
                        <button
                          type="submit"
                          className="dash-btn dash-btn-warn"
                          disabled={reopenPending}
                        >
                          {reopenPending ? 'Réouverture…' : 'Rouvrir'}
                        </button>
                      </form>
                    </section>
                  )}

                  <section className="dash-section">
                    <h3>Historique</h3>
                    {detailLoading ? (
                      <div className="dash-history-empty">Chargement de l’historique…</div>
                    ) : !detail.history || detail.history.length === 0 ? (
                      <div className="dash-history-empty">Aucun événement enregistré.</div>
                    ) : (
                      <ol className="dash-history-list">
                        {detail.history.map((entry) => {
                          const statusChanged = entry.old_status !== entry.new_status
                          return (
                            <li key={entry.id} className="dash-history-item">
                              <div className="dash-history-top">
                                <span className="dash-history-transition">
                                  {entry.old_status === null
                                    ? `Création → ${getStatusMeta(entry.new_status).label}`
                                    : statusChanged
                                      ? `${getStatusMeta(entry.old_status).label} → ${getStatusMeta(entry.new_status).label}`
                                      : 'Mise à jour / Note'}
                                </span>
                                <span className="dash-history-date">
                                  {formatDateFr(entry.at)}
                                </span>
                              </div>
                              {entry.note && <p className="dash-history-note">{entry.note}</p>}
                              {entry.actor_role && (
                                <div className="dash-history-actor">
                                  {ROLE_LABELS[entry.actor_role] || entry.actor_role}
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
