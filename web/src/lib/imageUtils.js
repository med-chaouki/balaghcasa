const DEFAULT_MAX_DIMENSION = 1600
const DEFAULT_QUALITY = 0.85

function createImageError(i18nKey, fallback) {
  const err = new Error(fallback)
  err.i18nKey = i18nKey
  return err
}

async function decodeImage(file) {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close(),
      }
    } catch {
      // Fall back to HTMLImageElement if imageOrientation option or format fails.
    }
  }

  const objectUrl = URL.createObjectURL(file)
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = () =>
        reject(createImageError('image.readError', 'Impossible de lire cette image.'))
      el.src = objectUrl
    })
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      cleanup: () => URL.revokeObjectURL(objectUrl),
    }
  } catch (err) {
    URL.revokeObjectURL(objectUrl)
    throw err
  }
}

/**
 * Resizes an image so its longest side is at most maxDimension pixels and
 * re-encodes it as JPEG via canvas, which strips EXIF/GPS metadata.
 */
export async function resizeAndStripPhoto(
  file,
  { maxDimension = DEFAULT_MAX_DIMENSION, quality = DEFAULT_QUALITY } = {}
) {
  if (!file || !file.type.startsWith('image/')) {
    throw createImageError('image.invalidType', 'Veuillez sélectionner un fichier image.')
  }

  const decoded = await decodeImage(file)
  try {
    const { source, width: srcW, height: srcH } = decoded
    if (!srcW || !srcH) {
      throw createImageError('image.invalidDimensions', 'Dimensions de l’image invalides.')
    }

    const scale = Math.min(1, maxDimension / Math.max(srcW, srcH))
    const targetW = Math.max(1, Math.round(srcW * scale))
    const targetH = Math.max(1, Math.round(srcH * scale))

    const canvas = document.createElement('canvas')
    canvas.width = targetW
    canvas.height = targetH

    const ctx = canvas.getContext('2d')
    if (!ctx) {
      throw createImageError(
        'image.processUnsupported',
        'Impossible de traiter l’image sur cet appareil.'
      )
    }

    // White background so transparent PNG/WebP images convert cleanly to JPEG.
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, targetW, targetH)
    ctx.drawImage(source, 0, 0, targetW, targetH)

    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob(
        (result) => {
          if (!result) {
            reject(createImageError('image.compressError', 'Échec de la compression JPEG.'))
            return
          }
          resolve(result)
        },
        'image/jpeg',
        quality
      )
    })

    const previewUrl = URL.createObjectURL(blob)
    return {
      blob,
      width: targetW,
      height: targetH,
      sizeBytes: blob.size,
      previewUrl,
    }
  } finally {
    decoded.cleanup()
  }
}
