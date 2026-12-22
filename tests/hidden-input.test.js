import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createHiddenInputSession, readHiddenPassword } from '../scripts/hidden-input.js'

function createFakeTty() {
  const emitter = new EventEmitter()
  const rawModeCalls = []
  let paused = false
  let resumed = false
  let encoding = null

  const input = Object.assign(emitter, {
    isTTY: true,
    isRaw: false,
    setRawMode(value) {
      rawModeCalls.push(value)
      input.isRaw = Boolean(value)
    },
    setEncoding(enc) {
      encoding = enc
    },
    resume() {
      resumed = true
      paused = false
    },
    pause() {
      paused = true
    },
    emitChunk(chunk) {
      input.emit('data', chunk)
    },
    getState() {
      return { rawModeCalls, paused, resumed, encoding, listenerCount: input.listenerCount('data') }
    },
  })

  const outputChunks = []
  const output = {
    write(chunk) {
      outputChunks.push(String(chunk))
    },
    getText() {
      return outputChunks.join('')
    },
  }

  return { input, output }
}

describe('Hidden password input (Windows / French AZERTY)', () => {
  it('accepts French AZERTY AltGr characters delivered literally or ESC-prefixed', async () => {
    const { input, output } = createFakeTty()
    const session = createHiddenInputSession(input, output)
    try {
      const p1 = session.readHiddenPassword('Password: ')
      // Literal AltGr characters: @ # { } [ ] | \ ~ ` € and accented é
      input.emitChunk('ab@c#{}[]|\\~`€é\r\n')
      const first = await p1

      const p2 = session.readHiddenPassword('Confirm: ')
      // Same password with AltGr+@/#/{}/€ preceded by ESC and stray NUL control bytes
      input.emitChunk('ab\x1b@c\x1b#\x1b{\x1b}[]|\x00\\\x1b~`')
      input.emitChunk('\x1b€é\r\n')
      const second = await p2

      assert.equal(first, 'ab@c#{}[]|\\~`€é')
      assert.equal(second, first)
      assert.equal(output.getText(), 'Password: \nConfirm: \n')
      assert.ok(!output.getText().includes('@'))
      assert.ok(!output.getText().includes('ab'))
    } finally {
      session.close()
    }
  })

  it('handles split CRLF (\\r then \\n) between consecutive prompts without emptying confirm', async () => {
    const { input, output } = createFakeTty()
    const session = createHiddenInputSession(input, output)
    try {
      const p1 = session.readHiddenPassword('Password: ')
      input.emitChunk('Casa@2026!\r')
      const first = await p1

      // Trailing LF arrives between prompts before the second read starts
      input.emitChunk('\n')

      const p2 = session.readHiddenPassword('Confirm: ')
      let resolvedEarly = false
      p2.then(() => {
        resolvedEarly = true
      })
      await Promise.resolve()
      assert.equal(resolvedEarly, false, 'confirm prompt must not resolve on leftover LF')

      input.emitChunk('Casa@2026!\r\n')
      const second = await p2

      assert.equal(first, 'Casa@2026!')
      assert.equal(second, 'Casa@2026!')
    } finally {
      session.close()
    }
  })

  it('ignores NUL between \\r and \\n across prompts', async () => {
    const { input, output } = createFakeTty()
    const session = createHiddenInputSession(input, output)
    try {
      const p1 = session.readHiddenPassword('Password: ')
      input.emitChunk('Mot@Passe1\r')
      const first = await p1

      const p2 = session.readHiddenPassword('Confirm: ')
      input.emitChunk('\x00\nMot@Passe1\r')
      const second = await p2

      assert.equal(first, 'Mot@Passe1')
      assert.equal(second, 'Mot@Passe1')
    } finally {
      session.close()
    }
  })

  it('handles Backspace (\\b and \\x7f) safely including empty buffer and Unicode code points', async () => {
    const { input, output } = createFakeTty()
    const session = createHiddenInputSession(input, output)
    try {
      const p1 = session.readHiddenPassword('Password: ')
      input.emitChunk('\b\x7fCasaX\b🔑\x7f@éZ\b2026\r\n')
      const first = await p1

      const p2 = session.readHiddenPassword('Confirm: ')
      input.emitChunk('Casa@é2026\n')
      const second = await p2

      assert.equal(first, 'Casa@é2026')
      assert.equal(second, 'Casa@é2026')
    } finally {
      session.close()
    }
  })

  it('ignores ANSI escape sequences (arrows, Delete, Home, F-keys, bracketed paste), even split across chunks', async () => {
    const { input, output } = createFakeTty()
    const session = createHiddenInputSession(input, output)
    try {
      const p1 = session.readHiddenPassword('Password: ')
      input.emitChunk('\x1b[200~Pa\x1b')
      input.emitChunk('[D\x1b[3~ss\x1bOH\x1bOP@2026\x1b[201~\r\n')
      const first = await p1

      const p2 = session.readHiddenPassword('Confirm: ')
      input.emitChunk('Pass@2026\r')
      const second = await p2

      assert.equal(first, 'Pass@2026')
      assert.equal(second, 'Pass@2026')
    } finally {
      session.close()
    }
  })

  it('keeps raw mode active between prompts and restores TTY state cleanly on close', async () => {
    const { input, output } = createFakeTty()
    const session = createHiddenInputSession(input, output)

    const p1 = session.readHiddenPassword('P1: ')
    input.emitChunk('secret@123\r\nsecret@123\r\n')
    const first = await p1

    // Should still be in raw mode between prompt 1 and prompt 2
    assert.deepEqual(input.getState().rawModeCalls, [true])

    const second = await session.readHiddenPassword('P2: ')
    assert.equal(first, 'secret@123')
    assert.equal(second, 'secret@123')

    session.close()
    assert.deepEqual(input.getState().rawModeCalls, [true, false])
    assert.equal(input.getState().paused, true)
    assert.equal(input.getState().listenerCount, 0)
  })

  it('normalizes decomposed French accents (NFD) to NFC so both prompts match', async () => {
    const { input, output } = createFakeTty()
    const session = createHiddenInputSession(input, output)
    try {
      const p1 = session.readHiddenPassword('P1: ')
      input.emitChunk('e\u0301e\u0302@12345\r\n')
      const first = await p1

      const p2 = session.readHiddenPassword('P2: ')
      input.emitChunk('éê@12345\r\n')
      const second = await p2

      assert.equal(first, second)
      assert.equal(first, 'éê@12345')
    } finally {
      session.close()
    }
  })

  it('aborts on Ctrl+C and restores TTY state without echoing input', async () => {
    const { input, output } = createFakeTty()
    const p = readHiddenPassword('Password: ', input, output)
    input.emitChunk('partial@secret\u0003')

    await assert.rejects(p, /Aborted by user\./)
    assert.equal(output.getText(), 'Password: \n')
    assert.equal(input.isRaw, false)
    assert.equal(input.getState().listenerCount, 0)
  })

  it('throws if stdin is not a TTY', () => {
    assert.throws(
      () => createHiddenInputSession({ isTTY: false }, { write() {} }),
      /Interactive terminal \(TTY\) required/
    )
  })
})
