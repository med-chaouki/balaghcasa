export const REPORT_STATUS_META = {
  new: { label: 'Nouveau', color: '#dc2626' },
  acknowledged: { label: 'Pris en compte', color: '#d97706' },
  in_progress: { label: 'En cours', color: '#2563eb' },
  resolved: { label: 'Résolu', color: '#059669' },
  rejected: { label: 'Rejeté', color: '#64748b' },
  duplicate: { label: 'Doublon', color: '#7c3aed' },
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

export function getStatusMeta(status) {
  return REPORT_STATUS_META[status] || { label: status || 'Inconnu', color: '#475569' }
}

export function formatDateFr(iso) {
  if (!iso) return ''
  try {
    return new Intl.DateTimeFormat('fr-FR', {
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
