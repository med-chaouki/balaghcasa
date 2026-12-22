import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { applyDocumentLanguage } from '../web/src/documentMetadata.js'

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

  it('updates document title and search/social descriptions for French and Arabic', () => {
    const meta = new Map()
    const previousDocument = globalThis.document
    globalThis.document = {
      documentElement: { lang: '', dir: '' },
      title: '',
      querySelector(selector) {
        if (!meta.has(selector)) {
          meta.set(selector, { content: '', setAttribute(_name, value) { this.content = value } })
        }
        return meta.get(selector)
      },
    }

    try {
      applyDocumentLanguage('fr')
      assert.equal(document.title, 'BalaghCasa – Signalez les problèmes urbains à Casablanca')
      assert.equal(meta.get('meta[name="description"]').content, 'Signalez les problèmes de voirie, d’éclairage ou de propreté à Casablanca et suivez-les sur la carte. Projet indépendant, non officiel.')
      assert.equal(meta.get('meta[name="twitter:description"]').content, meta.get('meta[name="description"]').content)

      applyDocumentLanguage('ar')
      assert.equal(document.documentElement.lang, 'ar')
      assert.equal(document.documentElement.dir, 'rtl')
      assert.equal(document.title, 'بلاغ كازا – أبلغ عن مشاكل حضرية في الدار البيضاء')
      assert.equal(meta.get('meta[name="description"]').content, 'أبلغ عن مشاكل الطرق والإنارة والنظافة في الدار البيضاء وتابعها على الخريطة. مشروع مستقل وغير رسمي.')
      assert.equal(meta.get('meta[property="og:description"]').content, meta.get('meta[name="description"]').content)
    } finally {
      if (previousDocument === undefined) delete globalThis.document
      else globalThis.document = previousDocument
    }
  })
})
