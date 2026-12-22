import readline from 'node:readline/promises'
import bcrypt from 'bcryptjs'
import pool from '../server/db.js'
import { createHiddenInputSession } from './hidden-input.js'

async function promptAndConfirmPassword(promptLabel, confirmLabel) {
  const session = createHiddenInputSession(process.stdin, process.stdout)
  try {
    const password = await session.readHiddenPassword(promptLabel)
    if (password.length < 8 || password.length > 128) {
      throw new Error('Password must be between 8 and 128 characters.')
    }
    const confirm = await session.readHiddenPassword(confirmLabel)
    if (password !== confirm) {
      throw new Error('Passwords do not match.')
    }
    return password
  } finally {
    session.close()
  }
}

function getArg(name) {
  const idx = process.argv.indexOf(`--${name}`)
  if (idx !== -1 && process.argv[idx + 1]) {
    return process.argv[idx + 1].trim()
  }
  return ''
}

function hasFlag(name) {
  return process.argv.includes(`--${name}`)
}

const resetPasswordMode = hasFlag('reset-password')

let rl = null

function getReadline() {
  if (!rl) {
    rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    })
  }
  return rl
}

function closeReadline() {
  if (rl) {
    rl.close()
    rl = null
  }
}

try {
  const branchRes = await pool.query("SELECT current_setting('neon.branch_id', true) AS branch_id")
  console.log(`Target Neon branch_id: ${branchRes.rows[0]?.branch_id || 'unknown'}`)

  let email = getArg('email')
  if (!email) {
    email = (await getReadline().question('Email: ')).trim()
  }
  email = email.toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Invalid email address.')
  }

  if (resetPasswordMode) {
    closeReadline()

    const existingRes = await pool.query(
      'SELECT id, email, role, arrondissement_id FROM users WHERE email = $1',
      [email]
    )
    if (existingRes.rows.length === 0) {
      throw new Error(`No user found with email ${email}.`)
    }

    const password = await promptAndConfirmPassword(
      'New password (hidden, min 8 chars): ',
      'Confirm new password (hidden): '
    )

    const passwordHash = await bcrypt.hash(password, 12)
    const updateRes = await pool.query(
      `UPDATE users
       SET password_hash = $1
       WHERE email = $2
       RETURNING id, email, role, arrondissement_id`,
      [passwordHash, email]
    )
    const updated = updateRes.rows[0]

    await pool.query(
      'UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL',
      [updated.id]
    )

    console.log(
      `Reset password for user id=${updated.id} email=${updated.email} role=${updated.role} arrondissement_id=${updated.arrondissement_id}`
    )
  } else {
    let role = getArg('role')
    if (!role) {
      role = (await getReadline().question('Role (admin | agent): ')).trim()
    }
    role = role.toLowerCase()
    if (role !== 'admin' && role !== 'agent') {
      throw new Error('Role must be "admin" or "agent".')
    }

    let arrondissementId = null
    if (role === 'agent') {
      const arrRes = await pool.query(
        'SELECT id, name_fr, osm_id FROM arrondissements ORDER BY id ASC'
      )
      console.log('\nArrondissements:')
      for (const row of arrRes.rows) {
        console.log(`  ${row.id}: ${row.name_fr} (osm_id=${row.osm_id})`)
      }
      let rawId = getArg('arrondissement')
      if (!rawId) {
        rawId = (await getReadline().question('\nArrondissement ID: ')).trim()
      }
      arrondissementId = Number(rawId)
      if (!arrRes.rows.some((r) => r.id === arrondissementId)) {
        throw new Error(`Invalid arrondissement ID: ${rawId}`)
      }
    }

    closeReadline()

    const password = await promptAndConfirmPassword(
      'Password (hidden, min 8 chars): ',
      'Confirm password (hidden): '
    )

    const passwordHash = await bcrypt.hash(password, 12)
    const insertRes = await pool.query(
      `INSERT INTO users (email, password_hash, role, arrondissement_id)
       VALUES ($1, $2, $3, $4)
       RETURNING id, email, role, arrondissement_id`,
      [email, passwordHash, role, arrondissementId]
    )

    const created = insertRes.rows[0]
    console.log(
      `Created user id=${created.id} email=${created.email} role=${created.role} arrondissement_id=${created.arrondissement_id}`
    )
  }
} catch (err) {
  closeReadline()
  if (err?.code === '23505') {
    console.error(
      'Error: A user with that email already exists. Use --reset-password to update its password.'
    )
  } else {
    console.error(`Error: ${err?.message || 'Failed to create user.'}`)
  }
  process.exitCode = 1
} finally {
  await pool.end()
}
