import { useTranslation } from 'react-i18next'
import { translateApiError } from '../i18n.js'

export default function OfflineQueue({
  reports,
  isOnline,
  canSend,
  sendingId,
  onSend,
  onDelete,
  onLogin,
}) {
  const { t } = useTranslation()
  if (!reports.length) return null

  return (
    <aside className="offline-queue" aria-label={t('offline.title')}>
      <div className="offline-queue-header">
        <div>
          <strong>{t('offline.title')}</strong>
          <span>{t('offline.count', { count: reports.length })}</span>
        </div>
        <button
          type="button"
          className="report-btn-primary offline-send-all"
          onClick={() => onSend()}
          disabled={!isOnline || !canSend || Boolean(sendingId)}
        >
          {t('offline.send')}
        </button>
      </div>
      {!isOnline && <p className="offline-queue-note">{t('offline.waitingForConnection')}</p>}
      {isOnline && !canSend && (
        <p className="offline-queue-note">
          {t('offline.loginToSend')}{' '}
          <button type="button" className="auth-link" onClick={onLogin}>
            {t('auth.loginSubmit')}
          </button>
        </p>
      )}
      <ul className="offline-queue-list">
        {reports.map((report) => {
          const isSending = sendingId === report.clientUuid
          const isRejected = report.status === 'rejected'
          const isLoginRequired = report.status === 'needsLogin'
          return (
            <li className="offline-queue-item" key={report.clientUuid}>
              <div className="offline-queue-item-copy">
                <strong>{t(`categories.${report.category}`, { defaultValue: report.category })}</strong>
                <span>{new Date(report.createdAt).toLocaleString()}</span>
                {isRejected ? (
                  <span className="offline-queue-error" role="alert">
                    {(() => {
                      const translated = translateApiError(report.error, t, 'offline.unknownServerError')
                      return translated === report.error ? t('offline.unknownServerError') : translated
                    })()}
                    {report.httpStatus ? ` (${t('offline.httpStatus', { status: report.httpStatus })})` : ''}
                  </span>
                ) : isLoginRequired ? (
                  <span className="offline-queue-error">{t('offline.sessionExpired')}</span>
                ) : report.error ? (
                  <span>{t('offline.serverUnavailable')}</span>
                ) : (
                  <span>{t('offline.saved')}</span>
                )}
              </div>
              <div className="offline-queue-item-actions">
                {isLoginRequired && !canSend && (
                  <button type="button" className="auth-link" onClick={onLogin}>
                    {t('auth.loginSubmit')}
                  </button>
                )}
                {!isRejected && !isLoginRequired && (
                  <button
                    type="button"
                    className="auth-link"
                    onClick={() => onSend(report)}
                    disabled={!isOnline || !canSend || isSending}
                  >
                    {isSending ? t('offline.sending') : t('offline.send')}
                  </button>
                )}
                <button
                  type="button"
                  className="auth-link offline-delete"
                  onClick={() => onDelete(report.clientUuid)}
                >
                  {t('offline.delete')}
                </button>
              </div>
            </li>
          )
        })}
      </ul>
    </aside>
  )
}
