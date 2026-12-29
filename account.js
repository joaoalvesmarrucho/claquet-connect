'use strict'

const { setTimeout: sleep } = require('node:timers/promises')
const origin = 'https://account.claquet.studio'
const projectId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/

async function request(route, body, token, signal) {
  const proposal = body && route.endsWith('/proposals')
  const timeout = AbortSignal.timeout(proposal || route === 'editor/language-model' ? 120000 : 30000)
  const response = await fetch(origin + '/api/' + route, {
    method: body ? 'POST' : 'GET',
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }),
      ...(proposal && { 'x-claquet-assistant-contract': '3' }) },
    body: body && JSON.stringify(body), redirect: 'error', credentials: 'omit',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout
  })
  if (!response.ok) {
    const error = new Error(response.status === 402 ? 'Check your Claquet balance before sending another message.'
      : route === 'auth/desktop/start' && response.status === 400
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

  get managed() {
    return !!this.label && this.#session.managed
  }

  // The read-only link can never submit a message. The user must separately
  // approve a standard, non-remembered desktop session for the same identity.
  async connect(approve, signal, managed = false) {
    const previous = this.#session
    if (this.#pending || previous && (!managed || previous.managed)) throw new Error('Disconnect the current Claquet session before signing in again.')
    const task = this.#pending = new AbortController()
    signal = AbortSignal.any([signal, task.signal])
    try {
      const start = await this.api('auth/desktop/start', managed ? { remember: false } : { scope: 'context:read' }, undefined, signal)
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
        if (result.status !== 'approved' || !(managed ? /^ccd_[\w-]{43}$/ : /^ccx_[\w-]{43}$/).test(token) ||
            typeof user?.uid !== 'string' || !user.uid || user.emailVerified !== true ||
            !(until > Date.now() && until <= Date.now() + 7 * 3600000)) {
          throw new Error('An approved, verified Claquet account is required.')
        }
        try {
          const status = await this.api('editor/status', undefined, token, signal)
          signal.throwIfAborted()
          if (this.#session !== previous || status.user?.uid !== user.uid || previous && previous.uid !== user.uid) {
            throw new Error('The Claquet account changed during sign-in. Use the same account.')
          }
          if (managed && (!status.canUseAgent || !(status.contextVersion >= 2))) throw new Error(status.reason || 'Claquet AI is unavailable for this account.')
        } catch (error) {
          await this.api('auth/desktop/logout', {}, token).catch(() => {})
          throw error
        }
        clearTimeout(this.expiry)
        this.#session = { uid: user.uid, token, until, managed, label: user.email || user.displayName || user.uid }
        if (previous) this.api('auth/desktop/logout', {}, previous.token).catch(() => {})
        this.expiry = setTimeout(() => this.#clear(), until - Date.now())
        this.expiry.unref()
        return this.label
      }
      throw new Error('Claquet sign-in expired.')
    } finally {
      this.#pending = undefined
    }
  }

  // Only the extension's chat and model controllers use this adapter. No generic HTTP
  // proxy, request URL or token is exposed to webviews or linked MCP clients.
  async assistant(signal) {
    if (!this.managed) throw new Error('Sign in to Claquet AI first.')
    const session = this.#session
    const check = () => {
      signal.throwIfAborted()
      if (!this.managed || this.#session !== session) throw new Error('Claquet AI session ended.')
    }
    const call = async (path, body) => {
      check()
      try {
        const result = await this.api('editor/' + path, body, session.token, signal)
        check()
        return result
      } catch (error) {
        if (session === this.#session && [401, 403].includes(error.status)) this.#clear()
        throw error
      }
    }
    const status = await call('status')
    if (status.user?.uid !== session.uid) {
      this.#clear()
      throw new Error('Claquet account changed.')
    }
    if (!status.canUseAgent || !(status.contextVersion >= 2)) throw new Error(status.reason || 'Claquet AI is unavailable.')
    const wait = this.wait
    async function submit(route, input, id) {
      let reply
      try {
        reply = await call(route, input)
      } catch (error) {
        check()
        if (error.status && error.status < 500) throw error
        // A dropped reply may already have incurred a charge. Never POST twice.
      }
      for (let count = 0; count <= 30; count++) {
        if (reply) {
          if ((id && reply.projectId !== id) || reply.requestId !== input.requestId) throw new Error('Unexpected Claquet reply.')
          if (reply.status === 'ready') return reply
          if (reply.status !== 'pending') throw new Error(reply.error?.message || 'Claquet could not finish this request. Check usage before retrying.')
        }
        if (count === 30) break
        await wait(2000, undefined, { signal })
        reply = await call(route + '/' + input.requestId)
      }
      throw new Error('Still waiting for Claquet. Check usage before retrying.')
    }
    return {
      uid: session.uid, check,
      async project(id, title) {
        if (!projectId.test(id)) throw new Error('Invalid conversation project.')
        const { project } = await call('projects', { requestId: id, title, engineVersion: '0.15.0' })
        if (project?.ownerUid !== session.uid || project.id !== id) throw new Error('Wrong Claquet project or account.')
      },
      async propose(id, input) {
        if (!projectId.test(id) || !projectId.test(input.requestId)) throw new Error('Invalid conversation request.')
        const route = 'projects/' + id + '/proposals'
        return submit(route, input, id)
      },
      languageModelAvailable: status.languageModelVersion === 1,
      async complete(input) {
        if (status.languageModelVersion !== 1) throw new Error('The Claquet model for Cline is unavailable.')
        if (!projectId.test(input.requestId)) throw new Error('Invalid model request.')
        return submit('language-model', input)
      }
    }
  }

  async disconnect() {
    this.#pending?.abort()
    const session = this.#session
    this.#clear()
    if (session) await this.api('auth/desktop/logout', {}, session.token)
  }

  async verifiedUid(signal) {
    const session = this.#session
    if (!this.label || !session) throw new Error('Connect your Claquet account again.')
    try {
      const status = await this.api('editor/status', undefined, session.token, signal)
      if (!this.label || this.#session !== session || status.user?.uid !== session.uid) {
        if (this.#session === session) this.#clear()
        throw new Error('Account changed.')
      }
      return session.uid
    } catch (error) {
      if (session === this.#session && [401, 403].includes(error.status)) this.#clear()
      throw error
    }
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
