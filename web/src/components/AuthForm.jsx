import { useState } from 'react'

export default function AuthForm({ mode, onSuccess, onSwitchMode, onCancel }) {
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
      setError('Les mots de passe ne correspondent pas.')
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
        setError(body.error || 'Une erreur est survenue.')
        return
      }
      onSuccess(body.accessToken, body.user)
    } catch {
      setError('Impossible de contacter le serveur.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-card" aria-labelledby="auth-title">
        <button type="button" className="auth-back" onClick={onCancel}>
          ← Retour à la carte
        </button>

        <h1 id="auth-title" className="auth-title">
          {isRegister ? 'Créer un compte' : 'Connexion'}
        </h1>
        <p className="auth-subtitle">
          {isRegister
            ? 'Inscrivez-vous en tant que citoyen pour utiliser BalaghCasa.'
            : 'Connectez-vous à votre compte BalaghCasa.'}
        </p>

        <form className="auth-form" onSubmit={handleSubmit}>
          <label className="auth-label">
            Adresse e-mail
            <input
              type="email"
              className="auth-input"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              required
              placeholder="exemple@email.com"
            />
          </label>

          <label className="auth-label">
            Mot de passe
            <input
              type="password"
              className="auth-input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={isRegister ? 'new-password' : 'current-password'}
              required
              minLength={isRegister ? 8 : 1}
              placeholder={isRegister ? '8 caractères minimum' : 'Votre mot de passe'}
            />
          </label>

          {isRegister && (
            <label className="auth-label">
              Confirmer le mot de passe
              <input
                type="password"
                className="auth-input"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                autoComplete="new-password"
                required
                minLength={8}
                placeholder="Répétez le mot de passe"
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
              ? 'Veuillez patienter…'
              : isRegister
                ? "S'inscrire"
                : 'Se connecter'}
          </button>
        </form>

        <div className="auth-switch">
          {isRegister ? (
            <>
              Déjà inscrit ?{' '}
              <button
                type="button"
                className="auth-link"
                onClick={() => {
                  setError(null)
                  onSwitchMode('login')
                }}
              >
                Se connecter
              </button>
            </>
          ) : (
            <>
              Pas encore de compte ?{' '}
              <button
                type="button"
                className="auth-link"
                onClick={() => {
                  setError(null)
                  onSwitchMode('register')
                }}
              >
                Créer un compte
              </button>
            </>
          )}
        </div>
      </section>
    </main>
  )
}
