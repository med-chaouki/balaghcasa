import crypto from 'node:crypto'

export const UPLOAD_FOLDER = 'balaghcasa/reports'
export const ALLOWED_FORMATS = ['jpg', 'jpeg', 'png', 'webp']
export const ALLOWED_FORMATS_PARAM = ALLOWED_FORMATS.join(',')

export function getCloudinaryConfig() {
  const cloudName = (process.env.CLOUDINARY_CLOUD_NAME || '').trim()
  const apiKey = (process.env.CLOUDINARY_API_KEY || '').trim()
  const apiSecret = (process.env.CLOUDINARY_API_SECRET || '').trim()

  if (!cloudName || !apiKey || !apiSecret) {
    const err = new Error('Cloudinary configuration is incomplete')
    err.status = 500
    throw err
  }

  return { cloudName, apiKey, apiSecret }
}

export function signUploadParams(params, apiSecret) {
  const canonical = Object.keys(params)
    .filter((key) => params[key] !== undefined && params[key] !== null && params[key] !== '')
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join('&')

  return crypto.createHash('sha1').update(`${canonical}${apiSecret}`).digest('hex')
}

export function createUploadSignature(timestamp = Math.floor(Date.now() / 1000)) {
  const { cloudName, apiKey, apiSecret } = getCloudinaryConfig()
  const paramsToSign = {
    allowed_formats: ALLOWED_FORMATS_PARAM,
    folder: UPLOAD_FOLDER,
    timestamp,
  }
  const signature = signUploadParams(paramsToSign, apiSecret)

  return {
    signature,
    timestamp,
    apiKey,
    cloudName,
    folder: UPLOAD_FOLDER,
    allowedFormats: ALLOWED_FORMATS,
    uploadUrl: `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloudName)}/image/upload`,
  }
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Validates that a photo URL is a clean HTTPS Cloudinary delivery URL
 * residing directly inside our configured cloud name and balaghcasa/reports folder.
 */
export function isAllowedCloudinaryUrl(rawUrl, cloudNameOverride) {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > 500) {
    return false
  }

  const cloudName = (cloudNameOverride ?? process.env.CLOUDINARY_CLOUD_NAME ?? '').trim()
  if (!cloudName) {
    return false
  }

  let parsed
  try {
    parsed = new URL(rawUrl)
  } catch {
    return false
  }

  if (parsed.protocol !== 'https:') return false
  if (parsed.hostname !== 'res.cloudinary.com') return false
  if (parsed.username !== '' || parsed.password !== '' || parsed.port !== '') return false
  if (parsed.search !== '' || parsed.hash !== '') return false

  const pathname = parsed.pathname
  if (pathname.includes('\\') || pathname.includes('..') || /%(?:2e|2f|5c)/i.test(pathname)) {
    return false
  }

  const pattern = new RegExp(
    `^/${escapeRegExp(cloudName)}/image/upload/(?:v\\d+/)?${escapeRegExp(UPLOAD_FOLDER)}/[A-Za-z0-9_-]+(?:\\.[A-Za-z0-9_-]+)*\\.(?:jpe?g|png|webp)$`,
    'i'
  )

  return pattern.test(pathname)
}
