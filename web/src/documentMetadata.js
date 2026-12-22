const DOCUMENT_METADATA = {
  fr: {
    title: 'BalaghCasa – Signalez les problèmes urbains à Casablanca',
    description: 'Signalez les problèmes de voirie, d’éclairage ou de propreté à Casablanca et suivez-les sur la carte. Projet indépendant, non officiel.',
    locale: 'fr_MA',
  },
  ar: {
    title: 'بلاغ كازا – أبلغ عن مشاكل حضرية في الدار البيضاء',
    description: 'أبلغ عن مشاكل الطرق والإنارة والنظافة في الدار البيضاء وتابعها على الخريطة. مشروع مستقل وغير رسمي.',
    locale: 'ar_MA',
  },
}

export function applyDocumentLanguage(lang) {
  const normalized = lang === 'ar' ? 'ar' : 'fr'
  if (typeof document !== 'undefined') {
    const metadata = DOCUMENT_METADATA[normalized]
    document.documentElement.lang = normalized
    document.documentElement.dir = normalized === 'ar' ? 'rtl' : 'ltr'
    document.title = metadata.title
    document.querySelector('meta[name="description"]')?.setAttribute('content', metadata.description)
    document.querySelector('meta[property="og:title"]')?.setAttribute('content', metadata.title)
    document.querySelector('meta[property="og:description"]')?.setAttribute('content', metadata.description)
    document.querySelector('meta[property="og:locale"]')?.setAttribute('content', metadata.locale)
    document.querySelector('meta[name="twitter:title"]')?.setAttribute('content', metadata.title)
    document.querySelector('meta[name="twitter:description"]')?.setAttribute('content', metadata.description)
  }
}
