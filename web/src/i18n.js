import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import fr from './locales/fr.json'
import ar from './locales/ar.json'

const STORAGE_KEY = 'balaghcasa_lang'
const SUPPORTED_LANGS = ['fr', 'ar']

function getInitialLanguage() {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY)
    if (saved && SUPPORTED_LANGS.includes(saved)) return saved
  } catch {
    // Ignore storage access errors (private mode, etc.).
  }
  return 'fr'
}

export function applyDocumentLanguage(lang) {
  const normalized = lang === 'ar' ? 'ar' : 'fr'
  if (typeof document !== 'undefined') {
    document.documentElement.lang = normalized
    document.documentElement.dir = normalized === 'ar' ? 'rtl' : 'ltr'
    document.title = normalized === 'ar' ? 'بلاغ كازا' : 'BalaghCasa'
  }
}

const initialLang = getInitialLanguage()

i18n.use(initReactI18next).init({
  resources: {
    fr: { translation: fr },
    ar: { translation: ar },
  },
  lng: initialLang,
  fallbackLng: 'fr',
  interpolation: {
    escapeValue: false,
  },
})

applyDocumentLanguage(initialLang)

i18n.on('languageChanged', (lng) => {
  const normalized = lng === 'ar' ? 'ar' : 'fr'
  applyDocumentLanguage(normalized)
  try {
    window.localStorage.setItem(STORAGE_KEY, normalized)
  } catch {
    // Ignore storage write errors.
  }
})

const EXACT_API_ERROR_KEYS = {
  'Authentification requise.': 'apiErrors.authRequired',
  'Jeton invalide.': 'apiErrors.invalidToken',
  'Session expirée.': 'apiErrors.sessionExpired',
  'Accès refusé.': 'apiErrors.accessDenied',
  'Utilisateur introuvable.': 'apiErrors.userNotFound',
  'Les inscriptions sont actuellement fermées.': 'apiErrors.signupClosed',
  'Données invalides.': 'apiErrors.invalidData',
  'Cette adresse e-mail est déjà utilisée.': 'apiErrors.emailInUse',
  'Identifiants invalides.': 'apiErrors.invalidCredentials',
  'Adresse e-mail invalide.': 'apiErrors.invalidEmail',
  'Le mot de passe doit contenir au moins 8 caractères.': 'apiErrors.passwordTooShort',
  'Le mot de passe est trop long.': 'apiErrors.passwordTooLong',
  'Mot de passe requis.': 'apiErrors.passwordRequired',
  'Trop de tentatives. Veuillez réessayer plus tard.': 'apiErrors.rateLimited',
  'Arrondissement non assigné à ce compte agent.': 'apiErrors.agentArrondissementMissing',
  'Accès refusé pour cet arrondissement.': 'apiErrors.arrondissementAccessDenied',
  'Catégorie invalide.': 'apiErrors.invalidCategory',
  'Identifiant de signalement invalide.': 'apiErrors.invalidReportId',
  'Signalement introuvable.': 'apiErrors.reportNotFound',
  'La date de début doit être antérieure à la date de fin.': 'apiErrors.invalidDateRange',
  'Date de début invalide.': 'apiErrors.invalidDateStart',
  'Date de fin invalide.': 'apiErrors.invalidDateEnd',
  'Une note est obligatoire pour marquer ce signalement comme rejeté ou doublon.':
    'apiErrors.noteRequiredModeration',
  'Une note est obligatoire pour rouvrir ce signalement.': 'apiErrors.noteRequiredReopen',
  'Ce signalement ne contient aucune photo à approuver.': 'apiErrors.noPhotoToApprove',
  'Aucune modification fournie (statut, note ou photo).': 'apiErrors.noChanges',
  'Seul un signalement résolu peut être rouvert.': 'apiErrors.reopenOnlyResolved',
  'Invalid coordinates': 'apiErrors.invalidCoordinates',
  'outside covered area': 'apiErrors.outsideCoveredArea',
  'Position hors de la zone couverte.': 'apiErrors.outsideCoveredArea',
  'URL de photo invalide : seule une image du dossier Cloudinary autorisé est acceptée.':
    'apiErrors.invalidPhotoUrl',
  'Identifiant client déjà utilisé.': 'apiErrors.clientUuidInUse',
  'client_uuid invalide.': 'apiErrors.clientUuidInvalid',
  'La description ne peut pas dépasser 500 caractères.': 'apiErrors.descriptionTooLong',
  'La note ne peut pas dépasser 1000 caractères.': 'apiErrors.noteTooLong',
  'Paramètres invalides.': 'apiErrors.invalidParams',
  'bbox invalide (format attendu : minLng,minLat,maxLng,maxLat).': 'apiErrors.invalidBbox',
  'bbox invalide.': 'apiErrors.invalidBbox',
  'bbox hors limites géographiques.': 'apiErrors.invalidBbox',
  'bbox invalide (bornes inversées).': 'apiErrors.invalidBbox',
}

export function translateApiError(rawMessage, t, fallbackKey = 'common.genericError') {
  if (!rawMessage || typeof rawMessage !== 'string') {
    return t(fallbackKey)
  }
  const msg = rawMessage.trim()
  const exactKey = EXACT_API_ERROR_KEYS[msg]
  if (exactKey) return t(exactKey)

  const transitionMatch = msg.match(/^Transition de statut non autorisée : (\S+) → (\S+)\.$/)
  if (transitionMatch) {
    const [, from, to] = transitionMatch
    return t('apiErrors.invalidStatusTransition', {
      from: t(`statuses.${from}`, { defaultValue: from }),
      to: t(`statuses.${to}`, { defaultValue: to }),
    })
  }

  const statusMatch = msg.match(/^Statut invalide : (.+)\.$/)
  if (statusMatch) {
    return t('apiErrors.invalidStatus', { status: statusMatch[1] })
  }

  const invalidFieldMatch = msg.match(/^(.+) invalide\.$/)
  if (invalidFieldMatch) {
    return t('apiErrors.invalidField', { field: invalidFieldMatch[1] })
  }

  return msg
}

export function translateDefaultHistoryNote(note, t) {
  if (!note) return ''
  if (note === 'Signalement créé') return t('history.defaultCreatedNote')
  if (note === 'Photo approuvée') return t('history.defaultPhotoApproved')
  if (note === 'Photo masquée') return t('history.defaultPhotoHidden')
  return note
}

export function isDefaultHistoryNote(note) {
  return (
    note === 'Signalement créé' || note === 'Photo approuvée' || note === 'Photo masquée'
  )
}

export function getLocalizedField(item, baseKey, lang) {
  if (!item) return ''
  const isAr = lang === 'ar'
  const primary = item[`${baseKey}_${isAr ? 'ar' : 'fr'}`]
  const fallback = item[`${baseKey}_${isAr ? 'fr' : 'ar'}`]
  return primary || fallback || ''
}

export function getLocalizedCategoryName(item, lang, t) {
  if (!item) return ''
  const code = item.category || item.code
  if (lang === 'ar' && item.category_name_ar) return item.category_name_ar
  if (lang === 'fr' && item.category_name_fr) return item.category_name_fr
  if (lang === 'ar' && item.name_ar) return item.name_ar
  if (lang === 'fr' && item.name_fr) return item.name_fr
  if (code && t) return t(`categories.${code}`, { defaultValue: code })
  return item.category_name_fr || item.name_fr || item.category_name_ar || item.name_ar || code || ''
}

export default i18n
