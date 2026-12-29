'use strict'
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const net = require('node:net')
const { createHash, randomBytes } = require('node:crypto')
const { reviewable } = require('./connect')

const root = process.platform === 'win32' ? path.join(process.env.APPDATA, 'Anita') :
  path.join(os.homedir(), 'Library', 'Application Support', 'Anita')
const hash = value => createHash('sha256').update(value).digest('hex')
const canonical = async file => path.toNamespacedPath(await fs.realpath(file))
const isAlive = pid => {
  try { process.kill(pid, 0); return true } catch (e) { return e.code !== 'ESRCH' }
}

// Keep the native archive's exact account / canonical path convention, even on
// Windows. Project keys are resolved by the host, never supplied by a chat.
async function conversations(uid, target, base = root) {
  if (target.accountHash && target.accountHash !== hash(uid)) throw new Error('Use the same Claquet account as the desktop project.')
  const key = target.archive || (target.file && 'local:' + await canonical(target.file))
  if (!key || !uid) throw new Error('Save this project in Claquet first.')
  const file = path.join(base, 'conversations', hash(uid), hash(key) + '.json')
  const handle = await fs.open(file, 'r').catch(e => {
    if (e.code !== 'ENOENT') throw e
  })
  if (!handle) return []
  let saved
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > 32 * 1024 * 1024) throw new Error('Invalid archive size.')
    const bytes = Buffer.alloc(stat.size)
    if ((await handle.read(bytes)).bytesRead !== stat.size) throw new Error('Incomplete archive.')
    saved = JSON.parse(bytes.toString())
  } finally { await handle.close() }
  if (![1, 2].includes(saved.version) || !Array.isArray(saved.threads) || saved.threads.length > 20) {
    throw new Error('Unsupported Claquet archive.')
  }
  return [{ title: 'Current conversation', transcript: saved.current }, ...saved.threads].flatMap(({ title, transcript }) => {
    if (!reviewable(title, 512) || !Array.isArray(transcript?.turns)) return []
    const turns = transcript.turns.filter(t => t && !t.interrupted && typeof t.prompt === 'string' && typeof t.message === 'string')
    const text = turns.slice(-8).map(t => ['You', t.prompt, 'Claquet', t.message.split('\n\nEarlier text-file content:\n')[0]].join('\n'))
      .join('\n\n').slice(-6000)
    return reviewable(text) ? [{ label: title, description: turns.at(-1)?.prompt.slice(0, 80), text }] : []
  })
}

function request({ port, secret }, message, signal, timeout = 120000) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port, signal })
    let buffer = ''
    socket.setEncoding('utf8')
    socket.setTimeout(timeout, () => socket.destroy(new Error('Desktop timed out.')))
    socket.on('error', reject)
    socket.on('connect', () => socket.write(JSON.stringify({ ...message, secret }) + '\n'))
    socket.on('data', chunk => {
      buffer += chunk
      if (buffer.length > (message.op === 'export' ? 68000000 : 1000000)) socket.destroy(new Error('Desktop response too large.'))
    })
    socket.on('end', () => {
      try {
        const response = JSON.parse(buffer)
        if (response.error) reject(new Error(response.error))
        else resolve(response.value)
      } catch { reject(new Error('Desktop disconnected.')) }
    })
  })
}

async function desktops(base = root) {
  const dir = path.join(base, 'connect-v1')
  const files = await fs.readdir(dir).catch(e => {
    if (e.code === 'ENOENT') return []
    throw e
  })
  const results = await Promise.all(files.filter(f => /^\d+-[a-f0-9-]{36}\.json$/.test(f) && isAlive(parseInt(f))).map(async file => {
    const location = path.join(dir, file)
    const stat = await fs.lstat(location)
    if (!stat.isFile() || stat.size > 512 || process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077)) {
      throw new Error('Unsafe desktop endpoint.')
    }
    const endpoint = JSON.parse(await fs.readFile(location, 'utf8'))
    if (!Number.isInteger(endpoint.port) || endpoint.port < 1 || endpoint.port > 65535 ||
      !/^[a-f0-9-]{36}$/.test(endpoint.secret)) throw new Error('Invalid desktop endpoint.')
    const info = await request(endpoint, { op: 'status' }, undefined, 3500)
    return { endpoint, info }
  }))
  return results
}

async function attach({ endpoint, info }, ui) {
  const code = randomBytes(4).toString('hex').toUpperCase()
  const { key, archive, owner: accountHash, info: live } = await ui.pair(code, () =>
    request(endpoint, { op: 'pair', document: info.document, code }))
  let serial = 0, last, closed = false, checking = false, pending = 0
  async function send(input, signal) {
    if (closed) throw new Error('Reconnect the desktop project.')
    pending++
    try {
      return await request(endpoint, { ...input, key, serial: ++serial }, signal)
    } catch (error) {
      if (/reconnect|disconnected|refused/i.test(error.message)) ui.lost(target)
      throw error
    } finally { pending-- }
  }
  const timer = setInterval(async () => {
    if (closed || checking || pending) return
    checking = true
    try { await send({ op: 'check' }) } catch { ui.lost(target) } finally { checking = false }
  }, 4000)
  timer.unref()
  const target = {
    owner: 'Desktop', label: live.file ? path.basename(live.file) : live.name, file: live.file, archive, accountHash,
    read: send,
    canUndo: (peer, stamp) => !!last && peer === last.peer && stamp === last.stamp,
    async write(input, stamp, peer, signal, check) {
      const { op } = input
      check()
      if (op === 'export') {
        return ui.export(live.file, async () => {
          check()
          const { text } = await send({ op, stamp }, signal)
          check()
          return text
        }, signal)
      }
      if (op === 'undo' && !target.canUndo(peer, stamp)) throw new Error('No matching action to undo.')
      const result = await send({ ...input, stamp, undo: op === 'undo' ? last.batch : undefined }, signal)
      if (result.stamp) last = { peer, batch: input.batch, stamp: result.stamp }
      if (op === 'undo') last = undefined
      return result.data || result
    },
    release() {
      if (closed) return
      clearInterval(timer)
      send({ op: 'release' }).catch(() => {})
      closed = true
    }
  }
  return target
}

// One VS Code host can write a given file at a time. Do not silently take over a
// lock with a live PID. The desktop publishes its open document separately.
async function lease(file, base = root) {
  const id = await canonical(file)
  const dir = path.join(base, 'connect-writers')
  await fs.mkdir(dir, { recursive: true, mode: 0o700 })
  const lock = path.join(dir, hash(process.platform === 'win32' ? id.toLowerCase() : id))
  const owner = String(process.pid) + '-' + randomBytes(16).toString('hex')
  try {
    await fs.writeFile(lock, owner, { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    const old = await fs.readFile(lock, 'utf8')
    if (!/^\d+-[a-f0-9]{32}$/.test(old) || isAlive(parseInt(old))) throw new Error('This project is open in another VS Code window.')
    // Keep stale recovery conservative. Reclaim only a dead owner's lock.
    if (await fs.readFile(lock, 'utf8') !== old) throw new Error('Project owner changed.')
    await fs.unlink(lock)
    await fs.writeFile(lock, owner, { flag: 'wx', mode: 0o600 })
  }
  return {
    async check() {
      if (await fs.readFile(lock, 'utf8') !== owner || await canonical(file) !== id) throw new Error('Project owner changed.')
      for (const { info } of await desktops(base)) {
        if (info.file && await canonical(info.file) === id) throw new Error('This project is open in Claquet. Connect to Desktop to edit it.')
      }
    },
    async release() {
      if (await fs.readFile(lock, 'utf8') === owner) await fs.unlink(lock)
    }
  }
}

module.exports = { conversations, desktops, attach, lease, canonical }
