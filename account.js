'use strict'

const { setTimeout: sleep } = require('node:timers/promises')
const origin = 'https://account.claquet.studio'
const projectId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/

async function request(route, body, token, signal) {
  const timeout = AbortSignal.timeout(30000)
  const response = await fetch(origin + '/api/' + route, {
    method: body ? 'POST' : 'GET',
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
    body: body && JSON.stringify(body), redirect: 'error', credentials: 'omit',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout
  })
  if (!response.ok) {
    const error = new Error(route === 'auth/desktop/start' && response.status === 400
      ? 'The account service does not support read-only context pairing yet.'
      : 'Claquet returned ' + response.status + '. Check your account and try again.')
    error.status = response.status
    throw error
  }
  return response.json()
}

function validateStart(result) {
  const { verificationUri, userCode, deviceCode, intervalSeconds } = result
  const expiry = Date.parse(result.expiresAt)
  if (!/^[A-Z0-9]{5}-[A-Z0-9]{5}$/.test(userCode) || !/^[\w-]{43}$/.test(deviceCode) ||
      verificationUri !== origin + '/?desktop_code=' + userCode || intervalSeconds !== 5 ||
      !(expiry > Date.now() && expiry <= Date.now() + 11 * 60000)) {
    throw new Error('Invalid Claquet sign-in request.')
  }
  return expiry
}

// One browser-approved session per extension host. Nothing in the workspace,
// webview or model tool inputs can choose the origin, credentials or account ID.
class Account {
  #session
  #pending
  constructor(api = request, wait = sleep, onDisconnect = () => {}) {
    this.api = api
    this.wait = wait
    this.onDisconnect = onDisconnect
  }

  get label() {
    if (Date.now() >= this.#session?.until) this.#clear()
    return this.#session?.label
  }

  #clear() {
    clearTimeout(this.expiry)
    this.#session = undefined
    this.onDisconnect()
  }

  async connect(approve, signal) {
    if (this.#pending || this.#session) throw new Error('Disconnect the current Claquet session before signing in again.')
    const task = this.#pending = new AbortController()
    signal = AbortSignal.any([signal, task.signal])
    try {
      const start = await this.api('auth/desktop/start', { scope: 'context:read' }, undefined, signal)
      const expires = validateStart(start)
      signal.throwIfAborted()
      if (!await approve(start.verificationUri, start.userCode)) return
      while (Date.now() < expires) {
        await this.wait(5000, undefined, { signal })
        const result = await this.api('auth/desktop/poll', { deviceCode: start.deviceCode }, undefined, signal)
        signal.throwIfAborted()
        if (result.status === 'pending') continue
        const { user, token } = result
        const until = Date.parse(result.expiresAt)
        if (result.status !== 'approved' || !/^ccx_[\w-]{43}$/.test(token) ||
            typeof user?.uid !== 'string' || !user.uid || user.emailVerified !== true ||
            !(until > Date.now() && until <= Date.now() + 7 * 3600000)) {
          throw new Error('An approved, verified Claquet account is required.')
        }
        const status = await this.api('editor/status', undefined, token, signal)
        signal.throwIfAborted()
        if (status.user?.uid !== user.uid) throw new Error('The Claquet account changed during sign-in.')
        this.#session = { uid: user.uid, token, until, label: user.email || user.displayName || user.uid }
        this.expiry = setTimeout(() => this.#clear(), until - Date.now())
        this.expiry.unref()
        return this.label
      }
      throw new Error('Claquet sign-in expired.')
    } finally {
      this.#pending = undefined
    }
  }

  async disconnect() {
    this.#pending?.abort()
    const session = this.#session
    this.#clear()
    if (session) await this.api('auth/desktop/logout', {}, session.token)
  }

  async choose(chooseProject, chooseTurns, confirm) {
    const session = this.#session
    const check = () => {
      if (!session || session !== this.#session || Date.now() >= session.until) {
        if (session === this.#session) this.#clear()
        throw new Error('Connect your Claquet account again.')
      }
    }
    const read = async route => {
      check()
      try {
        const result = await this.api('editor/' + route, undefined, session.token)
        check()
        return result
      } catch (error) {
        if (session === this.#session && [401, 403].includes(error.status)) this.#clear()
        throw error
      }
    }
    const { projects } = await read('projects')
    if (!Array.isArray(projects) || projects.length > 100 ||
        projects.some(p => p.ownerUid !== session.uid || !projectId.test(p.id))) throw new Error('Unexpected project list.')
    const project = await chooseProject(projects)
    check()
    if (!project) return
    if (!projects.includes(project)) throw new Error('Choose an owned Claquet project.')
    const history = await read('projects/' + project.id + '/history?maxBatchSteps=50')
    if (history.projectId !== project.id || !Array.isArray(history.turns) || history.turns.length > 16) {
      throw new Error('Unexpected project history.')
    }
    const turns = history.turns.filter(t => t.prompt || t.message)
    const selected = await chooseTurns(turns, history.hasMore)
    check()
    if (!selected?.length) return
    const result = turns.filter(t => selected.includes(t)).map(t =>
      [t.prompt && 'You\n' + t.prompt, t.message && 'Claquet\n' + t.message].filter(Boolean).join('\n\n'))
    const text = [project.title, ...result].join('\n\n')
    if (confirm && !await confirm(text)) return
    // The picker or review can remain open through logout or server revocation.
    if ((await read('status')).user?.uid !== session.uid) {
      this.#clear()
      throw new Error('The Claquet account changed.')
    }
    return text
  }
}

module.exports = { Account }
