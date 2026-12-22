import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const localesDir = path.resolve(__dirname, '../web/src/locales')

function collectKeys(obj, prefix = '') {
  const keys = []
  for (const [k, v] of Object.entries(obj)) {
    const fullKey = prefix ? `${prefix}.${k}` : k
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      keys.push(...collectKeys(v, fullKey))
    } else {
      keys.push(fullKey)
    }
  }
  return keys.sort()
}

describe('i18n translation files (fr / ar)', () => {
  it('have exactly the same translation keys with non-empty string values', () => {
    const fr = JSON.parse(fs.readFileSync(path.join(localesDir, 'fr.json'), 'utf8'))
    const ar = JSON.parse(fs.readFileSync(path.join(localesDir, 'ar.json'), 'utf8'))

    const frKeys = collectKeys(fr)
    const arKeys = collectKeys(ar)

    const missingInAr = frKeys.filter((k) => !arKeys.includes(k))
    const missingInFr = arKeys.filter((k) => !frKeys.includes(k))

    assert.deepEqual(missingInAr, [], `Keys missing in ar.json: ${missingInAr.join(', ')}`)
    assert.deepEqual(missingInFr, [], `Keys missing in fr.json: ${missingInFr.join(', ')}`)
    assert.deepEqual(arKeys, frKeys)

    const checkNonEmpty = (obj, lang, prefix = '') => {
      for (const [k, v] of Object.entries(obj)) {
        const fullKey = prefix ? `${prefix}.${k}` : k
        if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
          checkNonEmpty(v, lang, fullKey)
        } else {
          assert.equal(typeof v, 'string', `${lang}.${fullKey} must be a string`)
          assert.ok(v.trim().length > 0, `${lang}.${fullKey} must not be empty`)
        }
      }
    }

    checkNonEmpty(fr, 'fr')
    checkNonEmpty(ar, 'ar')
  })
})
