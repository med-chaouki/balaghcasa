import { Router } from 'express'
import { requireAuth } from '../middleware/auth.js'
import { rateLimit } from '../middleware/rateLimit.js'
import { createUploadSignature } from '../cloudinary.js'

const router = Router()

const signatureLimiter = rateLimit({
  action: 'upload_signature',
  windowMs: 15 * 60 * 1000,
  max: 30,
})

router.post('/uploads/signature', requireAuth, signatureLimiter, (_req, res, next) => {
  try {
    const payload = createUploadSignature()
    return res.json(payload)
  } catch (err) {
    return next(err)
  }
})

export default router
