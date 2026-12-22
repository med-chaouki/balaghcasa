export const REPORT_STATUS_COLORS = {
  new: '#dc2626',
  acknowledged: '#d97706',
  in_progress: '#2563eb',
  resolved: '#059669',
  rejected: '#64748b',
  duplicate: '#7c3aed',
}

export const REPORT_STATUS_ORDER = [
  'new',
  'acknowledged',
  'in_progress',
  'resolved',
  'rejected',
  'duplicate',
]

export const ALLOWED_STATUS_TRANSITIONS = {
  new: ['acknowledged', 'rejected', 'duplicate'],
  acknowledged: ['in_progress'],
  in_progress: ['resolved'],
  resolved: ['acknowledged'],
  rejected: [],
  duplicate: [],
}

export const NOTE_REQUIRED_STATUSES = new Set(['rejected', 'duplicate'])

export const OPEN_STATUSES_PARAM = 'new,acknowledged,in_progress'

export function getStatusColor(status) {
  return REPORT_STATUS_COLORS[status] || '#475569'
}

export function getStatusMeta(status, t) {
  const color = getStatusColor(status)
  const label = t
    ? t(`statuses.${status}`, { defaultValue: status || t('common.unknown') })
    : status || ''
  return { label, color }
}

export function formatDate(iso, lang = 'fr') {
  if (!iso) return ''
  const locale = lang === 'ar' ? 'ar-MA' : 'fr-FR'
  try {
    return new Intl.DateTimeFormat(locale, {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso))
  } catch {
    return ''
  }
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}
