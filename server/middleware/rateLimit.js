import pool from '../db.js'

function getClientIp(req) {
  const raw = req.ip || req.socket?.remoteAddress || 'unknown'
  return String(raw).trim().slice(0, 100)
}

export function rateLimit({ action, windowMs, max }) {
  return async (req, res, next) => {
    try {
      const ip = getClientIp(req)
      const key = `${action}:${ip}`
      const now = Date.now()
      const windowStartMs = Math.floor(now / windowMs) * windowMs
      const windowStart = new Date(windowStartMs)

      const result = await pool.query(
        `INSERT INTO rate_limits (key, window_start, count)
         VALUES ($1, $2, 1)
         ON CONFLICT (key, window_start)
         DO UPDATE SET count = rate_limits.count + 1
         RETURNING count`,
        [key, windowStart]
      )

      const count = result.rows[0]?.count ?? 1
      if (count > max) {
        const retryAfterSec = Math.max(1, Math.ceil((windowStartMs + windowMs - now) / 1000))
        res.set('Retry-After', String(retryAfterSec))
        return res.status(429).json({
          error: 'Trop de tentatives. Veuillez réessayer plus tard.',
        })
      }

      return next()
    } catch (err) {
      return next(err)
    }
  }
}
