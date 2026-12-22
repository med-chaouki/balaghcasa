import Dexie from 'dexie'

export const offlineDb = new Dexie('balaghcasa-offline')
offlineDb.version(1).stores({
  outbox: 'clientUuid, ownerId, status, createdAt',
  identity: 'key',
})

const inFlight = new Set()

export async function saveOfflineIdentity(user) {
  if (!user?.id || !user?.email) return
  await offlineDb.identity.put({
    key: 'last-account',
    id: user.id,
    email: user.email,
    savedAt: Date.now(),
  })
}

export async function getOfflineIdentity() {
  const identity = await offlineDb.identity.get('last-account')
  if (!identity?.id || !identity?.email) return null
  return { id: identity.id, email: identity.email, offlineOnly: true }
}

export async function clearOfflineIdentity() {
  await offlineDb.identity.delete('last-account')
}

export async function queueReport(report) {
  await offlineDb.outbox.put({
    ...report,
    status: 'queued',
    error: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  })
}

export async function listQueuedReports(ownerId) {
  if (!ownerId) return []
  return offlineDb.outbox.where('ownerId').equals(ownerId).sortBy('createdAt')
}

export async function deleteQueuedReport(clientUuid, ownerId) {
  const report = await offlineDb.outbox.get(clientUuid)
  if (report?.ownerId === ownerId) await offlineDb.outbox.delete(clientUuid)
}

async function readJson(response) {
  return response.json().catch(() => ({}))
}

async function uploadQueuedPhoto(report, accessToken, onUpdate) {
  const signatureResponse = await fetch('/api/uploads/signature', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
  })

  if (signatureResponse.status === 401) return { status: 'needsLogin' }
  const signature = await readJson(signatureResponse)
  if (!signatureResponse.ok) {
    return {
      status: signatureResponse.status >= 500 || signatureResponse.status === 429 ? 'queued' : 'rejected',
      error: signature.error || `HTTP ${signatureResponse.status}`,
      httpStatus: signatureResponse.status,
    }
  }

  const formData = new FormData()
  formData.append('file', report.photoBlob, 'report.jpg')
  formData.append('api_key', signature.apiKey)
  formData.append('timestamp', String(signature.timestamp))
  formData.append('signature', signature.signature)
  formData.append('folder', signature.folder)
  formData.append('allowed_formats', signature.allowedFormats.join(','))

  const uploadResponse = await fetch(signature.uploadUrl, { method: 'POST', body: formData })
  const uploadBody = await readJson(uploadResponse)
  if (!uploadResponse.ok || !uploadBody.secure_url) {
    const status = uploadResponse.status || 0
    return {
      status: status >= 500 || status === 429 || status === 0 ? 'queued' : 'rejected',
      error: uploadBody?.error?.message || `HTTP ${status}`,
      httpStatus: status,
    }
  }

  const photoUrl = uploadBody.secure_url
  await offlineDb.outbox.update(report.clientUuid, { photoUrl, updatedAt: Date.now() })
  onUpdate?.({ ...report, photoUrl })
  return { status: 'uploaded', photoUrl }
}

export async function sendQueuedReport(report, accessToken, onUpdate) {
  if (!navigator.onLine) return { status: 'queued' }
  if (!accessToken) return { status: 'needsLogin' }
  if (inFlight.has(report.clientUuid)) return { status: 'queued' }
  inFlight.add(report.clientUuid)

  try {
    let photoUrl = report.photoUrl || null
    if (report.photoBlob && !photoUrl) {
      const uploadResult = await uploadQueuedPhoto(report, accessToken, onUpdate)
      if (uploadResult.status !== 'uploaded') {
        await offlineDb.outbox.update(report.clientUuid, {
          status: uploadResult.status,
          error: uploadResult.error || null,
          httpStatus: uploadResult.httpStatus || null,
          updatedAt: Date.now(),
        })
        return uploadResult
      }
      photoUrl = uploadResult.photoUrl
    }

    const response = await fetch('/api/reports', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        category: report.category,
        lat: report.lat,
        lng: report.lng,
        description: report.description,
        photo_url: photoUrl,
        client_uuid: report.clientUuid,
      }),
    })

    if (response.status === 401) {
      await offlineDb.outbox.update(report.clientUuid, {
        status: 'needsLogin',
        error: null,
        updatedAt: Date.now(),
      })
      return { status: 'needsLogin' }
    }

    const body = await readJson(response)
    if (!response.ok) {
      const temporary = response.status >= 500 || response.status === 429
      const result = {
        status: temporary ? 'queued' : 'rejected',
        error: body.error || `HTTP ${response.status}`,
        httpStatus: response.status,
      }
      await offlineDb.outbox.update(report.clientUuid, { ...result, updatedAt: Date.now() })
      return result
    }

    await offlineDb.outbox.delete(report.clientUuid)
    return { status: 'sent', report: body }
  } catch (error) {
    await offlineDb.outbox.update(report.clientUuid, {
      status: 'queued',
      error: error?.message || null,
      httpStatus: null,
      updatedAt: Date.now(),
    })
    return { status: 'queued', error: error?.message || null }
  } finally {
    inFlight.delete(report.clientUuid)
  }
}
