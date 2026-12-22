import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import pool from '../../server/db.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const sql = await fs.readFile(path.join(__dirname, 'categories.sql'), 'utf8')

try {
  await pool.query(sql)
  console.log('Upserted report categories.')
} catch (error) {
  console.error(`Category seed failed: ${error?.message || 'unknown error'}`)
  process.exitCode = 1
} finally {
  await pool.end()
}
