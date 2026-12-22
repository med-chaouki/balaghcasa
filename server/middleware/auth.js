import jwt from 'jsonwebtoken'

export const ACCESS_TOKEN_TTL = '15m'

export function getJwtSecret() {
  const secret = process.env.JWT_SECRET
  if (!secret || secret.length < 32) {
    throw new Error('JWT_SECRET is missing or too short')
  }
  return secret
}

export function signAccessToken(user) {
  return jwt.sign(
    {
      role: user.role,
      arrondissement_id: user.arrondissement_id ?? null,
    },
    getJwtSecret(),
    {
      algorithm: 'HS256',
      subject: String(user.id),
      expiresIn: ACCESS_TOKEN_TTL,
    }
  )
}

export function requireAuth(req, res, next) {
  const header = req.headers.authorization
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentification requise.' })
  }

  const token = header.slice('Bearer '.length).trim()
  if (!token) {
    return res.status(401).json({ error: 'Authentification requise.' })
  }

  try {
    const payload = jwt.verify(token, getJwtSecret(), { algorithms: ['HS256'] })
    const userId = Number(payload.sub)
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(401).json({ error: 'Jeton invalide.' })
    }
    req.user = {
      id: userId,
      role: payload.role,
      arrondissement_id: payload.arrondissement_id ?? null,
    }
    return next()
  } catch (err) {
    if (err?.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Session expirée.' })
    }
    return res.status(401).json({ error: 'Jeton invalide.' })
  }
}

export function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentification requise.' })
    }
    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Accès refusé.' })
    }
    return next()
  }
}
