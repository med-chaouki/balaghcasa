import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getLocalizedCategoryName, getLocalizedField, translateApiError } from '../i18n.js'
import { resizeAndStripPhoto } from '../lib/imageUtils.js'
import { formatDate, getStatusMeta } from '../lib/reportStatus.js'

function createClientUuid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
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
  const { t, i18n } = useTranslation()
  const lang = i18n.language === 'ar' ? 'ar' : 'fr'

  const [step, setStep] = useState('location') // location | details | nearby | submitting | success
  const [category, setCategory] = useState('')
  const [description, setDescription] = useState('')
  const [photo, setPhoto] = useState(null) // { blob, width, height, sizeBytes, previewUrl }
  const [uploadedPhotoUrl, setUploadedPhotoUrl] = useState(null)
  const [photoProcessing, setPhotoProcessing] = useState(false)
  const [nearbyReports, setNearbyReports] = useState([])
  const [error, setError] = useState(null)
  const [progressKey, setProgressKey] = useState('')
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
      setError(
        err?.i18nKey ? t(err.i18nKey) : err?.message || t('report.photoPrepareError')
      )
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

    setProgressKey('report.uploadingPhoto')
    const sigRes = await fetch('/api/uploads/signature', {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
    })

    if (sigRes.status === 401) {
      onRequireLogin()
      throw new Error(t('report.sessionExpired'))
    }

    const sig = await sigRes.json().catch(() => ({}))
    if (!sigRes.ok) {
      throw new Error(translateApiError(sig.error, t, 'report.uploadPrepareError'))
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
      throw new Error(uploadBody?.error?.message || t('report.uploadFailed'))
    }

    setUploadedPhotoUrl(uploadBody.secure_url)
    return uploadBody.secure_url
  }

  async function submitReport() {
    setError(null)
    setStep('submitting')

    try {
      const photoUrl = await uploadPhotoIfNeeded()

      setProgressKey('report.savingReport')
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
        setError(translateApiError(body.error, t, 'report.saveError'))
        return
      }

      setCreatedReport(body)
      setStep('success')
      onSubmitted(body)
    } catch (err) {
      setStep('details')
      setError(err?.message || t('report.submitError'))
    } finally {
      setProgressKey('')
    }
  }

  async function handleCheckAndSubmit(event) {
    event.preventDefault()
    setError(null)

    if (!reportPin || locateState.status !== 'found') {
      setStep('location')
      setError(t('report.chooseCoveredLocation'))
      return
    }
    if (!category) {
      setError(t('report.chooseCategory'))
      return
    }

    setStep('submitting')
    setProgressKey('report.checkingNearby')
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
        setProgressKey('')
        return
      }
    } catch {
      // If nearby lookup fails temporarily, proceed to submit.
    }

    await submitReport()
  }

  const canContinueLocation = Boolean(reportPin && locateState.status === 'found')
  const selectedCategory = categories.find((c) => c.code === category)
  const selectedCategoryLabel = selectedCategory
    ? getLocalizedCategoryName(selectedCategory, lang, t)
    : t(`categories.${category}`, { defaultValue: category })
  const locatedPrimary = locateState.data
    ? getLocalizedField(locateState.data, 'name', lang)
    : ''
  const locatedSecondary =
    lang === 'fr' ? locateState.data?.name_ar : locateState.data?.name_fr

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
          {step === 'location' && t('report.stepLocation')}
          {step === 'details' && t('report.stepDetails')}
          {step === 'nearby' && t('report.stepNearby')}
          {step === 'submitting' && t('report.stepSubmitting')}
          {step === 'success' && t('report.stepSuccess')}
        </h2>
        <button
          type="button"
          className="report-close-btn"
          onClick={onClose}
          aria-label={t('common.close')}
        >
          ✕
        </button>
      </div>

      {step === 'location' && (
        <div className="report-sheet-body">
          <p className="report-hint">{t('report.locationHint')}</p>

          <button
            type="button"
            className="report-gps-btn"
            onClick={onUseGps}
            disabled={gpsLoading}
          >
            {gpsLoading ? t('report.gpsLoading') : `📍 ${t('report.useGps')}`}
          </button>

          {gpsError && (
            <div className="auth-error" role="alert">
              {gpsError}
            </div>
          )}

          {reportPin && (
            <div className="report-location-status">
              {locateState.status === 'loading' && (
                <span className="locate-loading">{t('report.checkingZone')}</span>
              )}
              {locateState.status === 'found' && (
                <div>
                  <strong className="locate-title">{locatedPrimary}</strong>
                  {locatedSecondary && (
                    <span className="report-arr-ar" dir="auto">
                      {' '}— {locatedSecondary}
                    </span>
                  )}
                </div>
              )}
              {locateState.status === 'outside' && (
                <span className="locate-outside">{t('report.outsideCasablanca')}</span>
              )}
              {locateState.status === 'error' && (
                <span className="locate-error">{locateState.message}</span>
              )}
              <div className="locate-coords" dir="ltr">
                {reportPin[0].toFixed(5)}, {reportPin[1].toFixed(5)}
              </div>
            </div>
          )}

          <div className="report-actions">
            <button type="button" className="report-btn-secondary" onClick={onClose}>
              {t('common.cancel')}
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
              {t('common.continue')}
            </button>
          </div>
        </div>
      )}

      {step === 'details' && (
        <form className="report-sheet-body" onSubmit={handleCheckAndSubmit}>
          <div className="report-location-pill">
            <span>
              <strong>{locatedPrimary}</strong>
            </span>
            <button
              type="button"
              className="auth-link"
              onClick={() => setStep('location')}
            >
              {t('report.changeLocation')}
            </button>
          </div>

          <label className="auth-label">
            {t('report.categoryLabel')}
            <select
              className="auth-input"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              required
            >
              {categories.map((cat) => (
                <option key={cat.code} value={cat.code}>
                  {getLocalizedCategoryName(cat, lang, t)}
                </option>
              ))}
            </select>
          </label>

          <div className="auth-label">
            <span>{t('report.photoOptional')}</span>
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
                  ? t('report.photoProcessing')
                  : photo
                    ? t('report.photoReplace')
                    : `📷 ${t('report.photoAdd')}`}
              </label>
              <span className="report-photo-note">{t('report.photoHint')}</span>
            </div>

            {photo && (
              <div className="report-photo-preview">
                <img src={photo.previewUrl} alt={t('report.photoPreviewAlt')} />
                <div className="report-photo-meta">
                  <span>
                    {t('report.photoMeta', {
                      width: photo.width,
                      height: photo.height,
                      sizeKb: Math.round(photo.sizeBytes / 1024),
                    })}
                  </span>
                  <button
                    type="button"
                    className="auth-link report-remove-photo"
                    onClick={handleRemovePhoto}
                  >
                    {t('report.photoRemove')}
                  </button>
                </div>
              </div>
            )}
          </div>

          <label className="auth-label">
            <span className="report-desc-label">
              <span>{t('report.descriptionLabel')}</span>
              <span className="report-char-count" dir="ltr">
                {t('report.charCount', { count: description.length })}
              </span>
            </span>
            <textarea
              className="auth-input report-textarea"
              dir="auto"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={500}
              rows={3}
              placeholder={t('report.descriptionPlaceholder')}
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
              {t('common.back')}
            </button>
            <button
              type="submit"
              className="report-btn-primary"
              disabled={photoProcessing}
            >
              {t('report.submit')}
            </button>
          </div>
        </form>
      )}

      {step === 'nearby' && (
        <div className="report-sheet-body">
          <div className="report-nearby-warning" role="alert">
            {t('report.nearbyWarning', {
              count: nearbyReports.length,
              category: selectedCategoryLabel,
            })}
          </div>

          <ul className="report-nearby-list">
            {nearbyReports.map((item) => {
              const meta = getStatusMeta(item.status, t)
              return (
                <li key={item.id} className="report-nearby-item">
                  <div className="report-nearby-top">
                    <span
                      className="report-status-badge"
                      style={{ background: meta.color }}
                    >
                      {meta.label}
                    </span>
                    <span className="report-nearby-dist">
                      {t('report.distanceMeters', { distance: item.distance_m })}
                    </span>
                  </div>
                  {item.description && (
                    <p className="report-nearby-desc" dir="auto">
                      {item.description}
                    </p>
                  )}
                  <div className="report-nearby-date">{formatDate(item.created_at, lang)}</div>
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
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="report-btn-primary"
              onClick={submitReport}
            >
              {t('report.submitAnyway')}
            </button>
          </div>
        </div>
      )}

      {step === 'submitting' && (
        <div className="report-sheet-body report-submitting">
          <div className="report-spinner" aria-hidden="true" />
          <p>{progressKey ? t(progressKey) : t('report.stepSubmitting')}</p>
        </div>
      )}

      {step === 'success' && (
        <div className="report-sheet-body">
          <div className="report-success-box">
            <strong>{t('report.successTitle')}</strong>
            <p>
              {t('report.successArrondissement')}{' '}
              <strong>{getLocalizedField(createdReport, 'arrondissement_name', lang)}</strong>
              <br />
              {t('report.successStatus')}{' '}
              <strong>{getStatusMeta(createdReport?.status || 'new', t).label}</strong>
              {createdReport?.photo_url && (
                <>
                  <br />
                  {t('report.successPhotoNote')}
                </>
              )}
            </p>
          </div>
          <div className="report-actions">
            <button type="button" className="report-btn-primary" onClick={onClose}>
              {t('common.backToMap')}
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
