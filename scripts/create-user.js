import readline from 'node:readline/promises'
import bcrypt from 'bcryptjs'
import pool from '../server/db.js'

function readHiddenPassword(promptText) {
  if (!process.stdin.isTTY) {
    throw new Error('Interactive terminal (TTY) required for hidden password input.')
  }

  return new Promise((resolve, reject) => {
    let password = ''
    process.stdout.write(promptText)
    process.stdin.setRawMode(true)
    process.stdin.resume()
    process.stdin.setEncoding('utf8')

    const onData = (chunk) => {
      for (const char of chunk) {
        if (char === '\r' || char === '\n') {
          process.stdin.setRawMode(false)
          process.stdin.pause()
          process.stdin.removeListener('data', onData)
          process.stdout.write('\n')
          resolve(password)
          return
        }
        if (char === '\u0003') {
          process.stdin.setRawMode(false)
          process.stdin.pause()
          process.stdin.removeListener('data', onData)
          process.stdout.write('\n')
          reject(new Error('Aborted by user.'))
          return
        }
        if (char === '\u007f' || char === '\b') {
          password = password.slice(0, -1)
          continue
        }
        password += char
      }
    }

    process.stdin.on('data', onData)
  })
}

function getArg(name) {
  const idx = process.argv.indexOf(`--${name}`)
  if (idx !== -1 && process.argv[idx + 1]) {
    return process.argv[idx + 1].trim()
  }
  return ''
}

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
})

try {
  let email = getArg('email') || (await rl.question('Email: ')).trim().toLowerCase()
  email = email.toLowerCase()
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Invalid email address.')
  }

  let role = getArg('role') || (await rl.question('Role (admin | agent): ')).trim().toLowerCase()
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
    const rawId = getArg('arrondissement') || (await rl.question('\nArrondissement ID: ')).trim()
    arrondissementId = Number(rawId)
    if (!arrRes.rows.some((r) => r.id === arrondissementId)) {
      throw new Error(`Invalid arrondissement ID: ${rawId}`)
    }
  }

  rl.close()

  const password = await readHiddenPassword('Password (hidden, min 8 chars): ')
  if (password.length < 8 || password.length > 128) {
    throw new Error('Password must be between 8 and 128 characters.')
  }
  const confirm = await readHiddenPassword('Confirm password (hidden): ')
  if (password !== confirm) {
    throw new Error('Passwords do not match.')
  }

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
} catch (err) {
  rl.close()
  if (err?.code === '23505') {
    console.error('Error: A user with that email already exists.')
  } else {
    console.error(`Error: ${err?.message || 'Failed to create user.'}`)
  }
  process.exitCode = 1
} finally {
  await pool.end()
}
