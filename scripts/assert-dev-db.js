import path from 'node:path'
import { fileURLToPath } from 'node:url'
import '../server/env.js'
import pg from 'pg'

export const DEV_BRANCH_NAME = 'dev'
export const DEV_BRANCH_ID = process.env.DEV_NEON_BRANCH_ID || 'br-red-glade-bhoyibxg'

export async function assertDevDatabase(db) {
  if (
    process.env.VERCEL === '1' ||
    process.env.VERCEL_ENV === 'production' ||
    process.env.NODE_ENV === 'production'
  ) {
    throw new Error('Refusing to run tests in a production environment.')
  }

  if (!process.env.DATABASE_URL) {
    throw new Error('Refusing to run tests: DATABASE_URL is not set.')
  }

  if (process.env.NEON_BRANCH && process.env.NEON_BRANCH !== DEV_BRANCH_NAME) {
    throw new Error(
      `Refusing to run tests: NEON_BRANCH is "${process.env.NEON_BRANCH}", expected "${DEV_BRANCH_NAME}".`
    )
  }

  if (process.env.NEON_BRANCH_ID && process.env.NEON_BRANCH_ID !== DEV_BRANCH_ID) {
    throw new Error(
      `Refusing to run tests: NEON_BRANCH_ID is "${process.env.NEON_BRANCH_ID}", expected "${DEV_BRANCH_ID}".`
    )
  }

  const ownsClient = !db
  const client = ownsClient
    ? new pg.Client({
        connectionString: process.env.DATABASE_URL,
        ssl: { rejectUnauthorized: true },
      })
    : db

  try {
    if (ownsClient) {
      await client.connect()
    }
    const res = await client.query("SELECT current_setting('neon.branch_id', true) AS branch_id")
    const branchId = res.rows[0]?.branch_id || null
    if (branchId !== DEV_BRANCH_ID) {
      throw new Error(
        `Refusing to run tests: connected database branch_id is "${branchId ?? 'unknown'}", expected dev branch "${DEV_BRANCH_ID}".`
      )
    }
    return branchId
  } finally {
    if (ownsClient) {
      await client.end().catch(() => {})
    }
  }
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]).toLowerCase() ===
    path.resolve(fileURLToPath(import.meta.url)).toLowerCase()

if (isMain) {
  assertDevDatabase()
    .then((branchId) => {
      console.log(`Dev database guard passed (branch_id=${branchId}).`)
    })
    .catch((err) => {
      console.error(err?.message || 'Refusing to run tests against a non-dev database.')
      process.exitCode = 1
    })
}
