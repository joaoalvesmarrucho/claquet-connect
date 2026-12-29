'use strict'
const vscode = require('vscode')
const { window, workspace, commands, Uri } = vscode
const fs = require('node:fs/promises')
const { randomUUID } = require('node:crypto')
const { bookFor, thread, runTurn, ensureOwner } = require('./turn')
const { conversations } = require('./desktop')
const { chatCommands, openChat, firstMessage, checkMessage, editMessage } = require('./assistants')

const actions = new Set(['selectProject', 'open', 'new', 'detach', 'assistant', 'link',
  'permissions', 'conversation', 'context', 'connect', 'disconnect'])

function registerChat(context, { account, connect, control, peers, linkAssistant, setupAssistant }) {
  // Drafts, transcript and undo ownership live in the extension host, only for
  // the lifetime of the open document and signed-in VS Code window.
  let books = new WeakMap()
  let view, target, book, running, progress, error, epoch = 0
  let setup, step = 0

  async function showSetup(info) {
    setup = info
    error = undefined
    step++
    await commands.executeCommand('claquet.project.focus')
    refresh()
  }

  function pairing() {
    if (!setup) return
    const { client, peer, description, issue, servers } = setup
    const canOpen = chatCommands.has(client)
    if (!peer) return { client, canOpen, description, issue, servers, prompt: issue ? undefined : firstMessage, manual: !!setup.manual,
      retry: !!setup.retry, install: setup.installLabel, configure: !!setup.configure }
    if (peers.get(peer.label) !== peer) return { client, ended: true, prompt: firstMessage, canOpen }
    const grant = control.grants.get(peer)
    const approved = !!grant?.approved && grant.target === target
    return { client, canOpen, linked: true, approved, label: peer.label,
      prompt: target && checkMessage, example: approved ? editMessage : undefined }
  }

  function refresh() {
    const label = account.label
    if (target !== control.target) {
      running?.abort()
      running = progress = error = undefined
      epoch++
      if (book) book.approved = false
      target = control.target
      book = target && (books.get(target) || bookFor(target))
      if (target) books.set(target, book)
    }
    const active = book?.threads[0]
    view?.webview.postMessage({
      epoch, id: active?.id, project: target?.label, owner: target?.owner, progress, error,
      label, managed: account.managed, draft: active?.draft, messages: active?.messages,
      setup: pairing(), step, clients: [...chatCommands.keys()],
      approved: book?.approved, busy: !!running, version: context.extension.packageJSON.version,
      links: [...peers.values()].map(peer => {
        const grant = control.grants.get(peer)
        const approved = !!grant?.approved && grant.target === target
        return { label: peer.label, client: peer.client, approved,
          access: approved ? (grant.excerpt ? 'Edits + conversation' : 'Can edit') : 'Linked' }
      })
    })
  }
  function reset() {
    running?.abort()
    setup = undefined
    books = new WeakMap()
    running = book = progress = target = error = undefined
    epoch++
    refresh()
  }
  function select(chat) {
    book.threads = [chat, ...book.threads.filter(t => t !== chat && (t.messages.length || t.draft))].slice(0, 20)
    epoch++
    error = undefined
    refresh()
  }
  async function history() {
    const generation = epoch
    const pick = await window.showQuickPick([
      ...book.threads.map((chat, i) => ({
        label: (chat.messages.find(m => m.role === 'user')?.text || chat.draft || (chat.excerpt ? 'Desktop conversation' : 'New conversation')).slice(0, 90),
        description: i ? 'This window' : 'Current', chat
      })),
      { label: 'Continue a Claquet desktop conversation…', description: 'Review saved messages' }
    ], { title: target.label + ' · Conversations' })
    if (!pick || generation !== epoch || running) return
    if (pick.chat) return select(pick.chat)
    if (!account.label) await connect()
    if (!account.label || generation !== epoch) return
    const uid = await account.verifiedUid()
    if (generation !== epoch) return
    const list = await conversations(uid, target)
    if (generation !== epoch) return
    if (!list.length) throw new Error('No local Claquet conversations for this project and account.')
    const entry = await window.showQuickPick(list, { title: 'Choose a conversation to review' })
    if (!entry || generation !== epoch || running) return
    const allow = 'Use in new chat'
    const answer = await window.showInformationMessage('Use this excerpt in a new Claquet chat?', {
      modal: true, detail: 'These messages will be included with your next message to Claquet AI. Check for private details.\n\n' + entry.text
    }, allow)
    if (answer !== allow || await account.verifiedUid() !== uid || generation !== epoch || running) return
    select(thread(entry.text))
  }
  async function execute(kind, text) {
    const owner = target, active = book, chat = book.threads[0]
    const task = running = new AbortController()
    const { signal } = task
    const guard = () => {
      signal.throwIfAborted()
      if (task !== running || owner !== control.target || book !== active || !workspace.isTrusted || vscode.env.remoteName) {
        throw new Error('The active project changed.')
      }
    }
    const show = (role, text, options) => {
      guard()
      progress = role === 'progress' ? text : undefined
      if (!progress) {
        chat.messages.push({ role, text, options })
        if (chat.messages.length > 120) chat.messages.shift()
      }
      refresh()
    }
    error = undefined
    try {
      if (kind === 'undo') {
        show('progress', 'Checking the latest edit…')
        const { stamp } = await owner.read({ op: 'inspect' }, signal)
        guard()
        if (!owner.canUndo(chat, stamp) || control.writing) throw new Error('That edit is no longer the latest. Check the timeline.')
        control.writing = true
        try {
          await owner.write({ op: 'undo', batch: randomUUID() }, stamp, chat, signal, guard)
          show('notice', 'Edit undone.')
        } finally { control.writing = false }
        return
      }
      if (!text.trim()) return
      chat.draft = text
      if (!account.managed) {
        show('progress', 'Waiting for sign-in…')
        await connect(true, signal)
        guard()
        // Sign-in never submits a saved or anonymous draft.
        return
      }
      if (!book.approved) {
        show('progress', 'Waiting for project approval…')
        const uid = await account.verifiedUid(signal)
        guard()
        ensureOwner(owner, uid)
        const allow = 'Send and allow edits'
        const choice = await window.showWarningMessage('Use Claquet AI on ' + owner.label + '?', {
          modal: true, detail: account.label + ' · ' + owner.owner + '\n' + (owner.file || owner.label) +
            '\n\nMessages, timeline details (including clip names, titles, subtitles and project guidance) and edit results go to Claquet and its model provider. Claquet saves conversation records and charges your balance. Each send can use up to six assistant steps. No source media is uploaded.\n\nSupported edits apply directly. VS Code Auto Save applies. Permission ends when you disconnect or switch projects.'
        }, allow)
        guard()
        if (choice !== allow) return
        book.approved = true
      }
      chat.draft = ''
      show('user', text)
      await runTurn({ target: owner, control, account, book: active, text, signal, guard, show })
    } catch (e) {
      if (task === running) error = signal.aborted ? 'Stopped. Completed edits remain. A submitted request may still be billed.' : e.message
    } finally {
      if (running === task) {
        running = progress = undefined
        refresh()
      }
    }
  }

  async function receive(message) {
    if (!message || typeof message.kind !== 'string') return
    const { kind, text } = message
    if (kind === 'ready') return refresh()
    if (message.epoch !== epoch || message.id !== book?.threads[0].id) return
    if (kind === 'stop') return running?.abort()
    if (kind === 'disconnect') return commands.executeCommand('claquet.disconnect')
    if (running) return
    if (message.step !== step) return
    if (kind === 'backToChat') return showSetup(undefined)
    if (kind === 'setupClient' && !setup && (chatCommands.has(text) || text === 'Other MCP client')) {
      return setupAssistant(text)
    }
    if (kind === 'resume') {
      const peer = peers.get(text)
      if (peer) return showSetup({ client: peer.client, peer })
      return
    }
    if (setup) {
      const state = pairing()
      if (kind === 'reviewAccess' && state.linked && !state.approved && target) {
        return control.grant(setup.peer)
      }
      if (kind === 'manual') return setup.manual?.()
      if (kind === 'retry') return setup.retry?.()
      if (kind === 'install') return setup.install?.()
      if (kind === 'configure') return setup.configure?.()
      if (kind === 'openChat' && state.canOpen) return openChat(state.client)
      if (kind === 'copyPrompt' && state.prompt && state.prompt === text) {
        await vscode.env.clipboard.writeText(state.prompt)
        if (state.canOpen && step === message.step) return openChat(state.client)
        return
      }
      if (kind === 'serverList' && setup.servers) {
        const command = 'workbench.mcp.listServer'
        if ((await commands.getCommands()).includes(command)) return commands.executeCommand(command)
        return window.showInformationMessage('Open the Command Palette and run MCP: List Servers. Choose Claquet Connect.')
      }
      if (kind === 'link') {
        if (!state.linked && !state.issue) return linkAssistant(state.client)
        return
      }
      if (kind === 'send' || kind === 'undo') return
    }
    if (kind === 'draft' || kind === 'send') {
      if (!book || typeof text !== 'string' || text.length > 12000 || !text.isWellFormed()) return
      if (kind === 'draft') { book.threads[0].draft = text; return }
    }
    if (kind === 'signIn') return connect(true)
    if (actions.has(kind)) return commands.executeCommand('claquet.' + kind)
    if (!target) return
    if (kind === 'newChat') return select(thread())
    if (kind === 'history') return history()
    if (kind === 'revoke') {
      book.approved = false
      refresh()
    }
    if (kind === 'send' || kind === 'undo') return execute(kind, text)
  }

  const media = Uri.joinPath(context.extensionUri, 'media')
  const provider = {
    async resolveWebviewView(current) {
      const webview = current.webview
      webview.options = { enableScripts: true, localResourceRoots: [media] }
      view = current
      const events = webview.onDidReceiveMessage(message => {
        if (current !== view || !current.visible) return
        const generation = epoch
        receive(message).catch(e => {
          if (epoch === generation) { error = e.message; refresh() }
        })
      })
      const visibility = current.onDidChangeVisibility(() => { if (current.visible) refresh() })
      current.onDidDispose(() => {
        events.dispose()
        visibility.dispose()
        if (view === current) view = undefined
      })
      const html = await fs.readFile(Uri.joinPath(media, 'chat.html').fsPath, 'utf8')
      webview.html = html.replaceAll('{nonce}', randomUUID()).replaceAll('{source}', webview.cspSource)
        .replaceAll('{media}', webview.asWebviewUri(media).toString())
    }
  }
  context.subscriptions.push(window.registerWebviewViewProvider('claquet.project', provider))
  return { refresh, reset, showSetup, setupClient: () => setup?.peer ? undefined : setup?.client }
}

module.exports = { registerChat }
