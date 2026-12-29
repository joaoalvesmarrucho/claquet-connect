'use strict'

const fs = require('node:fs')
const net = require('node:net')
const { createHash, randomBytes } = require('node:crypto')
const { once } = require('node:events')

const codePattern = /^[A-F0-9]{4}(?:-[A-F0-9]{4}){3}$/
const ttl = 6 * 3600000
const maxFrame = 64 * 1024

function address(code) {
  if (!codePattern.test(code)) throw new Error('Invalid link code.')
  const id = createHash('sha256').update(code).digest('hex').slice(0, 32)
  const dir = '/private/tmp/claquet-' + id
  return { dir, path: dir + '/link.sock' }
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
  const { dir, path } = address(code)
  fs.mkdirSync(dir, { mode: 0o700 })
  const sockets = new Set()
  let open = true
  const server = net.createServer(socket => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    const send = channel(socket, message => {
      if (!socket.authorized) {
        if (!open || message.code !== code) return socket.destroy()
        socket.authorized = true
        sockets.delete(socket)
        dispose()
        connected(socket)
        send({ linked: true })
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
    // Node unlinks the socket on server.close(). Never recursively remove a path.
    try { fs.rmdirSync(dir) } catch { /* Leave an inaccessible directory on failure. */ }
  }
  try {
    server.listen(path)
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
  const { dir, path } = address(code)
  const folder = fs.lstatSync(dir)
  const endpoint = fs.lstatSync(path)
  if (!folder.isDirectory() || folder.uid !== process.getuid() || (folder.mode & 0o077) ||
      !endpoint.isSocket() || endpoint.uid !== process.getuid()) throw new Error('Unsafe link endpoint.')
  const socket = net.createConnection(path)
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
        if (message.linked !== true) return dispose()
        ready = true
        connected(socket)
        return resolve({ dispose })
      }
      const { id, name, input } = message
      if (busy || id !== ++last) return dispose()
      busy = true
      Promise.resolve().then(() => invoke(name, input, controller.signal))
        .then(text => send({ id, text }), () => send({ id, failed: true }))
        .finally(() => { busy = false })
    })
    socket.once('connect', () => send({ code }))
  })
}

module.exports = { codePattern, invite, link }
