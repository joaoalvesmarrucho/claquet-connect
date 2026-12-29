'use strict'

const fs = require('node:fs')
const net = require('node:net')
const { createHash, createHmac, randomBytes } = require('node:crypto')
const os = require('node:os')
const path = require('node:path')
const { once } = require('node:events')

const codePattern = /^[A-F0-9]{4}(?:-[A-F0-9]{4}){3}$/
const ttl = 6 * 3600000
const maxFrame = 64 * 1024

// A named pipe's name is visible to other Windows accounts. Keep a fresh
// invitation key in this user's local profile, never in the name or chat.
// Both sides need the key and the typed code. Only role-specific proofs
// cross the pipe, and the listener deletes the key on acceptance or expiry.
function windowsEndpoint(id, code, create) {
  const profile = os.userInfo().homedir
  if (!/^[a-z]:[\\/]/i.test(profile)) throw new Error('Use a local Windows profile.')
  const file = path.join(profile, 'AppData', 'Local', 'claquet-' + id + '.invite')
  let key
  if (create) {
    key = randomBytes(32)
    fs.writeFileSync(file, key, { flag: 'wx', mode: 0o600 })
  } else {
    const stat = fs.lstatSync(file)
    if (!stat.isFile() || stat.size !== 32) throw new Error('Invalid invitation.')
    key = fs.readFileSync(file)
    if (key.length !== 32) throw new Error('Invalid invitation.')
  }
  const proof = role => createHmac('sha256', key).update(role + ':' + code).digest('hex')
  return {
    path: '\\\\.\\pipe\\claquet-' + proof('pipe'),
    request: proof('editor'),
    response: proof('assistant'),
    clean: () => fs.unlinkSync(file)
  }
}

function address(code, create) {
  if (!codePattern.test(code)) throw new Error('Invalid link code.')
  const id = createHash('sha256').update(code).digest('hex').slice(0, 32)
  if (process.platform === 'win32') return windowsEndpoint(id, code, create)
  const dir = '/private/tmp/claquet-' + id
  const endpoint = dir + '/link.sock'
  if (create) fs.mkdirSync(dir, { mode: 0o700 })
  else {
    const folder = fs.lstatSync(dir)
    const socket = fs.lstatSync(endpoint)
    if (!folder.isDirectory() || folder.uid !== process.getuid() || (folder.mode & 0o077) ||
        !socket.isSocket() || socket.uid !== process.getuid()) throw new Error('Unsafe link endpoint.')
  }
  return { path: endpoint, request: code, response: true, clean: () => fs.rmdirSync(dir) }
}

// One request at a time, short bounded JSON frames, no filesystem operations
// driven by a peer. Terminate on malformed or out-of-order messages.
function channel(socket, receive) {
  let buffer = ''
  socket.setEncoding('utf8')
  socket.setTimeout(5000, () => socket.destroy())
  socket.on('error', () => socket.destroy())
  socket.on('data', chunk => {
    buffer += chunk
    while (!socket.destroyed) {
      const end = buffer.indexOf('\n')
      if (end < 0 && buffer.length <= maxFrame) return
      if (end < 0 || end > maxFrame) return socket.destroy()
      const frame = buffer.slice(0, end)
      buffer = buffer.slice(end + 1)
      try {
        receive(JSON.parse(frame))
      } catch {
        return socket.destroy()
      }
    }
  })
  return value => {
    const frame = JSON.stringify(value)
    if (frame.length > maxFrame) return socket.destroy()
    if (!socket.destroyed) socket.write(frame + '\n')
  }
}

function connected(socket) {
  socket.setTimeout(0)
  const expiry = setTimeout(() => socket.destroy(), ttl)
  expiry.unref()
  socket.once('close', () => clearTimeout(expiry))
}

// The MCP subprocess listens only while its single-use code is outstanding.
// It has no access to the account session or editor.
async function invite(accepted, lifetime = 120000) {
  const code = randomBytes(8).toString('hex').toUpperCase().match(/.{4}/g).join('-')
  const endpoint = address(code, true)
  const sockets = new Set()
  let open = true
  const server = net.createServer(socket => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    const send = channel(socket, message => {
      if (!socket.authorized) {
        if (!open || message.code !== endpoint.request) return socket.destroy()
        socket.authorized = true
        sockets.delete(socket)
        dispose()
        connected(socket)
        send({ linked: endpoint.response })
        reply = accepted(socket, send)
      } else {
        reply(message)
      }
    })
    let reply
  })
  server.maxConnections = 4
  const timer = setTimeout(dispose, lifetime)
  timer.unref()
  function dispose() {
    if (!open) return
    open = false
    clearTimeout(timer)
    for (const socket of sockets) socket.destroy()
    server.close()
    // Remove only this invitation. Node closes the named pipe or Unix socket.
    try { endpoint.clean() } catch { /* A closed listener cannot accept a stale invite. */ }
  }
  try {
    server.listen(endpoint.path)
    await once(server, 'listening')
    server.on('error', dispose)
    return { code, dispose }
  } catch (error) {
    dispose()
    throw error
  }
}

// VS Code dials the local socket only after the user enters the displayed code.
async function link(code, invoke, closed) {
  const endpoint = address(code, false)
  const socket = net.createConnection(endpoint.path)
  const controller = new AbortController()
  let ready = false
  let last = 0
  let busy = false
  return new Promise((resolve, reject) => {
    const dispose = () => {
      controller.abort()
      socket.destroy()
    }
    socket.once('close', () => {
      controller.abort()
      if (ready) closed()
      else reject(new Error('Link expired.'))
    })
    const send = channel(socket, message => {
      if (!ready) {
        if (message.linked !== endpoint.response) return dispose()
        ready = true
        connected(socket)
        return resolve({ dispose })
      }
      const { id, name, input } = message
      if (busy || id !== ++last) return dispose()
      busy = true
      Promise.resolve().then(() => invoke(name, input, controller.signal))
        .then(text => send({ id, text }), error => send({ id, failed: true, reason: error?.publicReason }))
        .finally(() => { busy = false })
    })
    socket.once('connect', () => send({ code: endpoint.request }))
  })
}

module.exports = { codePattern, invite, link }
