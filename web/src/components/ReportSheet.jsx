import { useEffect, useRef, useState } from 'react'
import { resizeAndStripPhoto } from '../lib/imageUtils.js'
import { formatDateFr, getStatusMeta } from '../lib/reportStatus.js'

function createClientUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  // Fallback UUID v4 generator
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0
    const v = c === 'x' ? r : (r & 0x3) | 0x8
    return v.toString(16)
  })
}

export default function ReportSheet({
  accessToken,
  categories,
  reportPin,
  locateState,
  onUseGps,
  gpsLoading,
  gpsError,
  onClose,
  onSubmitted,
  onRequireLogin,
}) {
  const [step, setStep] = useState('location') // location | details | nearby | submitting | success
  const [category, setCategory] = useState('')
  const [description, setDescription] = useState('')
  const [photo, setPhoto] = useState(null) // { blob, width, height, sizeBytes, previewUrl }
  const [uploadedPhotoUrl, setUploadedPhotoUrl] = useState(null)
  const [photoProcessing, setPhotoProcessing] = useState(false)
  const [nearbyReports, setNearbyReports] = useState([])
  const [error, setError] = useState(null)
  const [progressLabel, setProgressLabel] = useState('')
  const [createdReport, setCreatedReport] = useState(null)

  const clientUuidRef = useRef(createClientUuid())
  const fileInputRef = useRef(null)
  const photoPreviewRef = useRef(null)

  useEffect(() => {
    if (!category && categories.length > 0) {
      setCategory(categories[0].code)
    }
  }, [category, categories])

  useEffect(() => {
    photoPreviewRef.current = photo?.previewUrl || null
  }, [photo])

  useEffect(() => {
    return () => {
      if (photoPreviewRef.current) {
        URL.revokeObjectURL(photoPreviewRef.current)
      }
    }
  }, [])

  async function handlePhotoChange(event) {
    const file = event.target.files?.[0]
    if (!file) return
    setError(null)
    setPhotoProcessing(true)
    try {
      const processed = await resizeAndStripPhoto(file, { maxDimension: 1600, quality: 0.85 })
      if (photo?.previewUrl) {
        URL.revokeObjectURL(photo.previewUrl)
      }
      setPhoto(processed)
      setUploadedPhotoUrl(null)
    } catch (err) {
      setError(err?.message || 'Impossible de préparer la photo.')
    } finally {
      setPhotoProcessing(false)
      if (fileInputRef.current) {
        fileInputRef.current.value = ''
      }
    }
  }

  function handleRemovePhoto() {
    if (photo?.previewUrl) {
      URL.revokeObjectURL(photo.previewUrl)
    }
    setPhoto(null)
    setUploadedPhotoUrl(null)
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }

  async function uploadPhotoIfNeeded() {
    if (!photo) return null
    if (uploadedPhotoUrl) return uploadedPhotoUrl

    setProgressLabel('Envoi de la photo…')
    const sigRes = await fetch('/api/uploads/signature', {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
    })

    if (sigRes.status === 401) {
      onRequireLogin()
      throw new Error('Votre session a expiré. Veuillez vous reconnecter.')
    }

    const sig = await sigRes.json().catch(() => ({}))
    if (!sigRes.ok) {
      throw new Error(sig.error || 'Impossible de préparer le téléversement de la photo.')
    }

    const formData = new FormData()
    formData.append('file', photo.blob, 'report.jpg')
    formData.append('api_key', sig.apiKey)
    formData.append('timestamp', String(sig.timestamp))
    formData.append('signature', sig.signature)
    formData.append('folder', sig.folder)
    formData.append('allowed_formats', sig.allowedFormats.join(','))

    const uploadRes = await fetch(sig.uploadUrl, {
      method: 'POST',
      body: formData,
    })

    const uploadBody = await uploadRes.json().catch(() => ({}))
    if (!uploadRes.ok || !uploadBody.secure_url) {
      throw new Error(uploadBody?.error?.message || 'Échec du téléversement de la photo.')
    }

    setUploadedPhotoUrl(uploadBody.secure_url)
    return uploadBody.secure_url
  }

  async function submitReport() {
    setError(null)
    setStep('submitting')

    try {
      const photoUrl = await uploadPhotoIfNeeded()

      setProgressLabel('Enregistrement du signalement…')
      const res = await fetch('/api/reports', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          category,
          lat: reportPin[0],
          lng: reportPin[1],
          description: description.trim() || null,
          photo_url: photoUrl,
          client_uuid: clientUuidRef.current,
        }),
      })

      if (res.status === 401) {
        onRequireLogin()
        return
      }

      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setStep('details')
        setError(body.error || 'Impossible d’enregistrer le signalement.')
        return
      }

      setCreatedReport(body)
      setStep('success')
      onSubmitted(body)
    } catch (err) {
      setStep('details')
      setError(err?.message || 'Erreur lors de l’envoi du signalement.')
    } finally {
      setProgressLabel('')
    }
  }

  async function handleCheckAndSubmit(event) {
    event.preventDefault()
    setError(null)

    if (!reportPin || locateState.status !== 'found') {
      setStep('location')
      setError('Veuillez choisir un emplacement couvert à Casablanca.')
      return
    }
    if (!category) {
      setError('Veuillez sélectionner une catégorie.')
      return
    }

    setStep('submitting')
    setProgressLabel('Vérification des signalements à proximité…')
    try {
      const params = new URLSearchParams({
        lat: reportPin[0].toFixed(6),
        lng: reportPin[1].toFixed(6),
        category,
      })
      const res = await fetch(`/api/reports/nearby?${params.toString()}`)
      const body = await res.json().catch(() => [])
      if (res.ok && Array.isArray(body) && body.length > 0) {
        setNearbyReports(body)
        setStep('nearby')
        setProgressLabel('')
        return
      }
    } catch {
      // If nearby lookup fails temporarily, proceed to submit.
    }

    await submitReport()
  }

  const canContinueLocation = Boolean(reportPin && locateState.status === 'found')
  const selectedCategory = categories.find((c) => c.code === category)

  return (
    <section
      className="report-sheet"
      role="dialog"
      aria-modal="false"
      aria-labelledby="report-sheet-title"
    >
      <div className="report-sheet-handle" aria-hidden="true" />
      <div className="report-sheet-header">
        <h2 id="report-sheet-title" className="report-sheet-title">
          {step === 'location' && '1. Emplacement'}
          {step === 'details' && '2. Détails du problème'}
          {step === 'nearby' && 'Signalements similaires à proximité'}
          {step === 'submitting' && 'Envoi en cours…'}
          {step === 'success' && 'Signalement envoyé'}
        </h2>
        <button
          type="button"
          className="report-close-btn"
          onClick={onClose}
          aria-label="Fermer"
        >
          ✕
        </button>
      </div>

      {step === 'location' && (
        <div className="report-sheet-body">
          <p className="report-hint">
            Touchez la carte pour placer le problème (ou faites glisser le repère), puis
            validez.
          </p>

          <button
            type="button"
            className="report-gps-btn"
            onClick={onUseGps}
            disabled={gpsLoading}
          >
            {gpsLoading ? 'Localisation GPS…' : '📍 Utiliser ma position GPS'}
          </button>

          {gpsError && (
            <div className="auth-error" role="alert">
              {gpsError}
            </div>
          )}

          {reportPin && (
            <div className="report-location-status">
              {locateState.status === 'loading' && (
                <span className="locate-loading">Vérification de la zone…</span>
              )}
              {locateState.status === 'found' && (
                <div>
                  <strong className="locate-title">{locateState.data.name_fr}</strong>
                  {locateState.data.name_ar && (
                    <span className="report-arr-ar"> — {locateState.data.name_ar}</span>
                  )}
                </div>
              )}
              {locateState.status === 'outside' && (
                <span className="locate-outside">
                  Position hors de la zone couverte (Casablanca).
                </span>
              )}
              {locateState.status === 'error' && (
                <span className="locate-error">{locateState.message}</span>
              )}
              <div className="locate-coords">
                {reportPin[0].toFixed(5)}, {reportPin[1].toFixed(5)}
              </div>
            </div>
          )}

          <div className="report-actions">
            <button type="button" className="report-btn-secondary" onClick={onClose}>
              Annuler
            </button>
            <button
              type="button"
              className="report-btn-primary"
              disabled={!canContinueLocation}
              onClick={() => {
                setError(null)
                setStep('details')
              }}
            >
              Continuer
            </button>
          </div>
        </div>
      )}

      {step === 'details' && (
        <form className="report-sheet-body" onSubmit={handleCheckAndSubmit}>
          <div className="report-location-pill">
            <span>
              <strong>{locateState.data?.name_fr}</strong>
            </span>
            <button
              type="button"
              className="auth-link"
              onClick={() => setStep('location')}
            >
              Modifier
            </button>
          </div>

          <label className="auth-label">
            Catégorie
            <select
              className="auth-input"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              required
            >
              {categories.map((cat) => (
                <option key={cat.code} value={cat.code}>
                  {cat.name_fr}
                </option>
              ))}
            </select>
          </label>

          <div className="auth-label">
            <span>Photo (optionnelle)</span>
            <div className="report-photo-picker">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="report-file-input"
                id="report-photo-input"
                onChange={handlePhotoChange}
                disabled={photoProcessing}
              />
              <label htmlFor="report-photo-input" className="report-photo-btn">
                {photoProcessing
                  ? 'Traitement de la photo…'
                  : photo
                    ? 'Remplacer la photo'
                    : '📷 Ajouter une photo'}
              </label>
              <span className="report-photo-note">
                Redimensionnée (max 1600 px) en JPEG ; données GPS retirées.
              </span>
            </div>

            {photo && (
              <div className="report-photo-preview">
                <img src={photo.previewUrl} alt="Aperçu du signalement" />
                <div className="report-photo-meta">
                  <span>
                    {photo.width}×{photo.height} px · {Math.round(photo.sizeBytes / 1024)} Ko
                  </span>
                  <button
                    type="button"
                    className="auth-link report-remove-photo"
                    onClick={handleRemovePhoto}
                  >
                    Retirer
                  </button>
                </div>
              </div>
            )}
          </div>

          <label className="auth-label">
            <span className="report-desc-label">
              <span>Description</span>
              <span className="report-char-count">{description.length} / 500</span>
            </span>
            <textarea
              className="auth-input report-textarea"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={500}
              rows={3}
              placeholder="Décrivez brièvement le problème constaté…"
            />
          </label>

          {error && (
            <div className="auth-error" role="alert">
              {error}
            </div>
          )}

          <div className="report-actions">
            <button
              type="button"
              className="report-btn-secondary"
              onClick={() => setStep('location')}
            >
              Retour
            </button>
            <button
              type="submit"
              className="report-btn-primary"
              disabled={photoProcessing}
            >
              Envoyer
            </button>
          </div>
        </form>
      )}

      {step === 'nearby' && (
        <div className="report-sheet-body">
          <div className="report-nearby-warning" role="alert">
            {nearbyReports.length === 1
              ? `1 signalement « ${selectedCategory?.name_fr || category} » ouvert existe déjà à moins de 30 m.`
              : `${nearbyReports.length} signalements « ${selectedCategory?.name_fr || category} » ouverts existent déjà à moins de 30 m.`}
            {' '}Voulez-vous quand même envoyer le vôtre ?
          </div>

          <ul className="report-nearby-list">
            {nearbyReports.map((item) => {
              const meta = getStatusMeta(item.status)
              return (
                <li key={item.id} className="report-nearby-item">
                  <div className="report-nearby-top">
                    <span
                      className="report-status-badge"
                      style={{ background: meta.color }}
                    >
                      {meta.label}
                    </span>
                    <span className="report-nearby-dist">{item.distance_m} m</span>
                  </div>
                  {item.description && (
                    <p className="report-nearby-desc">{item.description}</p>
                  )}
                  <div className="report-nearby-date">{formatDateFr(item.created_at)}</div>
                </li>
              )
            })}
          </ul>

          <div className="report-actions">
            <button
              type="button"
              className="report-btn-secondary"
              onClick={() => setStep('details')}
            >
              Annuler
            </button>
            <button
              type="button"
              className="report-btn-primary"
              onClick={submitReport}
            >
              Envoyer quand même
            </button>
          </div>
        </div>
      )}

      {step === 'submitting' && (
        <div className="report-sheet-body report-submitting">
          <div className="report-spinner" aria-hidden="true" />
          <p>{progressLabel || 'Envoi en cours…'}</p>
        </div>
      )}

      {step === 'success' && (
        <div className="report-sheet-body">
          <div className="report-success-box">
            <strong>Merci pour votre signalement !</strong>
            <p>
              Arrondissement : <strong>{createdReport?.arrondissement_name_fr}</strong>
              <br />
              Statut initial :{' '}
              <strong>{getStatusMeta(createdReport?.status || 'new').label}</strong>
              {createdReport?.photo_url && (
                <>
                  <br />
                  Votre photo sera affichée publiquement après validation.
                </>
              )}
            </p>
          </div>
          <div className="report-actions">
            <button type="button" className="report-btn-primary" onClick={onClose}>
              Retour à la carte
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
