import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { translateApiError } from '../i18n.js'

export default function AuthForm({ mode, onSuccess, onSwitchMode, onCancel }) {
  const { t } = useTranslation()
  const isRegister = mode === 'register'
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [error, setError] = useState(null)
  const [submitting, setSubmitting] = useState(false)

  async function handleSubmit(event) {
    event.preventDefault()
    setError(null)

    if (isRegister && password !== confirmPassword) {
      setError(t('auth.passwordMismatch'))
      return
    }

    setSubmitting(true)
    try {
      const endpoint = isRegister ? '/api/auth/register' : '/api/auth/login'
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ email, password }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(translateApiError(body.error, t, 'common.genericError'))
        return
      }
      onSuccess(body.accessToken, body.user)
    } catch {
      setError(t('common.networkError'))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-card" aria-labelledby="auth-title">
        <button type="button" className="auth-back" onClick={onCancel}>
          <span className="dir-arrow" aria-hidden="true">←</span> {t('common.backToMap')}
        </button>

        <h1 id="auth-title" className="auth-title">
          {isRegister ? t('auth.registerTitle') : t('auth.loginTitle')}
        </h1>
        <p className="auth-subtitle">
          {isRegister ? t('auth.registerSubtitle') : t('auth.loginSubtitle')}
        </p>

        <form className="auth-form" onSubmit={handleSubmit}>
          <label className="auth-label">
            {t('auth.emailLabel')}
            <input
              type="email"
              className="auth-input"
              dir="ltr"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              required
              placeholder={t('auth.emailPlaceholder')}
            />
          </label>

          <label className="auth-label">
            {t('auth.passwordLabel')}
            <input
              type="password"
              className="auth-input"
              dir="ltr"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={isRegister ? 'new-password' : 'current-password'}
              required
              minLength={isRegister ? 8 : 1}
              placeholder={
                isRegister
                  ? t('auth.passwordPlaceholderRegister')
                  : t('auth.passwordPlaceholderLogin')
              }
            />
          </label>

          {isRegister && (
            <label className="auth-label">
              {t('auth.confirmPasswordLabel')}
              <input
                type="password"
                className="auth-input"
                dir="ltr"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                autoComplete="new-password"
                required
                minLength={8}
                placeholder={t('auth.confirmPasswordPlaceholder')}
              />
            </label>
          )}

          {error && (
            <div className="auth-error" role="alert">
              {error}
            </div>
          )}

          <button type="submit" className="auth-submit" disabled={submitting}>
            {submitting
              ? t('auth.submitting')
              : isRegister
                ? t('auth.registerSubmit')
                : t('auth.loginSubmit')}
          </button>
        </form>

        <div className="auth-switch">
          {isRegister ? (
            <>
              {t('auth.alreadyRegistered')}{' '}
              <button
                type="button"
                className="auth-link"
                onClick={() => {
                  setError(null)
                  onSwitchMode('login')
                }}
              >
                {t('auth.loginSubmit')}
              </button>
            </>
          ) : (
            <>
              {t('auth.noAccount')}{' '}
              <button
                type="button"
                className="auth-link"
                onClick={() => {
                  setError(null)
                  onSwitchMode('register')
                }}
              >
                {t('auth.registerTitle')}
              </button>
            </>
          )}
        </div>
      </section>
    </main>
  )
}
