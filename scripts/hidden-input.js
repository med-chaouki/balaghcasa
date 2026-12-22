/**
 * Hidden password reader for interactive TTY streams.
 *
 * Keeps raw mode active across consecutive prompts in a session to avoid
 * Windows console mode-toggle glitches, strips ANSI escape sequences and
 * control characters, handles Windows CRLF (\r\n) split across chunks and
 * between prompts, accepts AltGr characters whether delivered literally or
 * ESC-prefixed, and deletes full Unicode code points on Backspace.
 *
 * Never prints or logs typed input.
 */

function isControlCode(codePoint) {
  return (codePoint >= 0x00 && codePoint <= 0x1f) || (codePoint >= 0x7f && codePoint <= 0x9f)
}

function handleEscapeChar(state, char, codePoint) {
  if (state.escState === 'esc') {
    if (char === '[') {
      state.escState = 'csi'
      return 'consumed'
    }
    if (char === 'O') {
      state.escState = 'ss3'
      return 'consumed'
    }
    if (char === ']') {
      state.escState = 'osc'
      return 'consumed'
    }
    if (char === '\u001b') {
      return 'consumed'
    }
    // Control keys after Esc (Enter, Backspace, Ctrl+C, etc.) should behave normally.
    state.escState = 'normal'
    if (isControlCode(codePoint)) {
      return 'reprocess'
    }
    // Printable character after bare Esc (e.g. AltGr+@ delivered as "\x1b@"): keep it.
    return 'reprocess'
  }

  if (state.escState === 'csi') {
    if (char === '\u0003') {
      state.escState = 'normal'
      return 'reprocess'
    }
    if (codePoint >= 0x40 && codePoint <= 0x7e) {
      state.escState = 'normal'
      return 'consumed'
    }
    if (codePoint < 0x20) {
      state.escState = 'normal'
      return 'reprocess'
    }
    return 'consumed'
  }

  if (state.escState === 'ss3') {
    if (char === '\u0003') {
      state.escState = 'normal'
      return 'reprocess'
    }
    if (codePoint >= 0x40 && codePoint <= 0x7e) {
      state.escState = 'normal'
      return 'consumed'
    }
    state.escState = 'normal'
    return codePoint < 0x20 ? 'reprocess' : 'consumed'
  }

  if (state.escState === 'osc') {
    if (char === '\u0003') {
      state.escState = 'normal'
      return 'reprocess'
    }
    if (char === '\u0007') {
      state.escState = 'normal'
      return 'consumed'
    }
    if (char === '\u001b') {
      state.escState = 'osc_esc'
      return 'consumed'
    }
    return 'consumed'
  }

  if (state.escState === 'osc_esc') {
    state.escState = 'normal'
    if (char === '\\') {
      return 'consumed'
    }
    return 'reprocess'
  }

  return 'reprocess'
}

export function createHiddenInputSession(input = process.stdin, output = process.stdout) {
  if (!input?.isTTY) {
    throw new Error('Interactive terminal (TTY) required for hidden password input.')
  }

  const state = {
    escState: 'normal',
    swallowLeadingLf: false,
    pending: '',
    active: null, // { chars, resolve, reject }
    rawEnabled: false,
    closed: false,
    hadRawMode: Boolean(input.isRaw),
    hadEncoding: input.readableEncoding || null,
  }

  function finishActive(outcome) {
    const active = state.active
    if (!active) return
    state.active = null
    output.write('\n')
    if (outcome.type === 'resolve') {
      active.resolve(outcome.value)
    } else {
      active.reject(outcome.error)
    }
  }

  function processText(text) {
    const codePoints = Array.from(text)
    for (let i = 0; i < codePoints.length; i += 1) {
      const active = state.active
      if (!active) {
        // Save remaining characters for the next prompt in this session.
        if (i < codePoints.length) {
          state.pending += codePoints.slice(i).join('')
        }
        return
      }

      const char = codePoints[i]
      const codePoint = char.codePointAt(0)

      if (state.escState !== 'normal') {
        const result = handleEscapeChar(state, char, codePoint)
        if (result === 'consumed') {
          continue
        }
      }

      if (char === '\u001b') {
        state.swallowLeadingLf = false
        state.escState = 'esc'
        continue
      }

      if (char === '\u0003') {
        state.swallowLeadingLf = false
        state.escState = 'normal'
        state.pending = ''
        finishActive({ type: 'reject', error: new Error('Aborted by user.') })
        return
      }

      if (char === '\r') {
        // Swallow a paired '\n' whether it arrives in this chunk or the next.
        if (i + 1 < codePoints.length && codePoints[i + 1] === '\n') {
          i += 1
          state.swallowLeadingLf = false
        } else {
          state.swallowLeadingLf = true
        }
        state.escState = 'normal'
        const value = active.chars.join('').normalize('NFC')
        if (i + 1 < codePoints.length) {
          state.pending += codePoints.slice(i + 1).join('')
        }
        finishActive({ type: 'resolve', value })
        return
      }

      if (char === '\n') {
        if (state.swallowLeadingLf) {
          state.swallowLeadingLf = false
          continue
        }
        state.escState = 'normal'
        const value = active.chars.join('').normalize('NFC')
        if (i + 1 < codePoints.length) {
          state.pending += codePoints.slice(i + 1).join('')
        }
        finishActive({ type: 'resolve', value })
        return
      }

      if (char === '\u007f' || char === '\b') {
        state.swallowLeadingLf = false
        active.chars.pop()
        continue
      }

      // Ignore NUL and other C0/C1 control characters emitted by AltGr / dead keys / modifiers.
      if (isControlCode(codePoint)) {
        continue
      }

      state.swallowLeadingLf = false
      active.chars.push(char)
    }
  }

  function onData(chunk) {
    if (state.closed) return
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    if (state.active) {
      processText(text)
    } else {
      // Buffer while between prompts so split CRLF or fast typing isn't dropped.
      state.pending += text
    }
  }

  function ensureStarted() {
    if (state.closed || state.rawEnabled) return
    if (typeof input.setEncoding === 'function') {
      input.setEncoding('utf8')
    }
    if (typeof input.setRawMode === 'function') {
      input.setRawMode(true)
    }
    if (typeof input.resume === 'function') {
      input.resume()
    }
    input.on('data', onData)
    state.rawEnabled = true
  }

  function readHiddenPassword(promptText) {
    if (state.closed) {
      return Promise.reject(new Error('Hidden input session is closed.'))
    }
    if (state.active) {
      return Promise.reject(new Error('Another hidden password prompt is already active.'))
    }

    ensureStarted()

    return new Promise((resolve, reject) => {
      state.escState = 'normal'
      state.active = { chars: [], resolve, reject }
      output.write(promptText)

      if (state.pending.length > 0) {
        const queued = state.pending
        state.pending = ''
        processText(queued)
      }
    })
  }

  function close() {
    if (state.closed) return
    state.closed = true
    state.active = null
    state.pending = ''
    state.escState = 'normal'
    state.swallowLeadingLf = false

    if (state.rawEnabled) {
      input.removeListener('data', onData)
      if (typeof input.setRawMode === 'function') {
        input.setRawMode(state.hadRawMode)
      }
      if (typeof input.pause === 'function') {
        input.pause()
      }
      state.rawEnabled = false
    }
  }

  return { readHiddenPassword, close }
}

export async function readHiddenPassword(promptText, input = process.stdin, output = process.stdout) {
  const session = createHiddenInputSession(input, output)
  try {
    return await session.readHiddenPassword(promptText)
  } finally {
    session.close()
  }
}
