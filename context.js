'use strict'

const vscode = require('vscode')
const { window, workspace, commands, env } = vscode
const { Account } = require('./account')
const { createProvider } = require('./provider')
const { randomUUID } = require('node:crypto')

const { Connect, reviewable, tools, toolResult } = require('./connect')
const { link, codePattern } = require('./link')

function selection() {
  const editor = window.activeTextEditor
  if (!editor || editor.selection.isEmpty || !['file', 'untitled'].includes(editor.document.uri.scheme)) return
  const { document, selection } = editor
  const version = document.version
  return {
    text() {
      if (document.isClosed || document.version !== version) throw new Error('The selection changed. Select it again.')
      if (document.offsetAt(selection.end) - document.offsetAt(selection.start) > 12000) {
        throw new Error('Select up to 6,000 characters.')
      }
      return document.getText(selection)
    }
  }
}

function registerContext(context, engine) {
  const peers = new Map()
  const status = window.createStatusBarItem(vscode.StatusBarAlignment.Left, 5)
  status.command = 'claquet.sidebar'
  status.name = 'Claquet Connect'
  const account = new Account(undefined, undefined, reset)
  const provider = createProvider(vscode, account, connect)
  let epoch = 0

  function update() {
    const t = panel.control.target
    status.text = '$(plug) Claquet' + (t ? ' · ' + t.label.replaceAll('$', '') + ' · ' + t.owner : ' Connect') + (hub.note ? ' $(mail)' : '')
    panel.refresh()
    status.tooltip = 'Open Claquet Connect · ' + peers.size + ' linked assistants'
  }

  function reset() {
    epoch++
    provider.reset()
    panel.resetChat()
    panel.control.clear()
    if (panel.control.target?.owner === 'Desktop') panel.control.pin()
    for (const peer of peers.values()) peer.dispose()
    peers.clear()
    hub.reset()
    clearReviews()
  }

  function register(name, action) {
    context.subscriptions.push(commands.registerCommand('claquet.' + name, async () => {
      try {
        await action()
      } catch (error) {
        if (error.name !== 'AbortError') window.showErrorMessage(error.message)
      }
    }))
  }

  async function connect(managed = false, signal) {
    if (account.label && (!managed || account.managed)) return window.showInformationMessage('Connected as ' + account.label)
    if (managed) {
      const approve = 'Continue in browser'
      const result = await window.showInformationMessage('Sign in to Claquet AI?', {
        modal: true, detail: 'Compare the codes and approve a six-hour Claquet desktop session. This allows paid AI requests and access to your private projects. You will approve sharing a video or using credit for Cline separately. No key is shared with another assistant.'
      }, approve)
      if (result !== approve) return
    }
    signal?.throwIfAborted()
    return window.withProgress({
      location: vscode.ProgressLocation.Notification, title: 'Connect Claquet', cancellable: true
    }, async (progress, token) => {
      const controller = new AbortController()
      const cancel = token.onCancellationRequested(() => controller.abort())
      try {
        const label = await account.connect((address, code) => {
          progress.report({ message: 'Approve the matching code ' + code + ' in your browser.' })
          return env.openExternal(vscode.Uri.parse(address))
        }, signal ? AbortSignal.any([controller.signal, signal]) : controller.signal, managed)
        update()
        if (label) window.showInformationMessage('Connected as ' + label + ' for this VS Code session.')
      } finally {
        cancel.dispose()
      }
    })
  }

  async function history(confirm) {
    if (!account.label) await connect()
    if (!account.label) return
    return account.choose(async projects => {
      if (!projects.length) throw new Error('No saved conversations for this account.')
      const chosen = await window.showQuickPick(projects.map(project => ({
        label: project.title, description: project.updatedAt, project
      })), { title: 'Claquet projects · ' + account.label })
      return chosen?.project
    }, async (turns, more) => {
      if (!turns.length) throw new Error('No saved messages in this project.')
      const picked = await window.showQuickPick(turns.map(turn => ({
        label: (turn.prompt || turn.message).slice(0, 120),
        description: turn.status, detail: turn.message?.slice(0, 220), turn
      })), { canPickMany: true, title: more ? 'Select recent messages · Older messages omitted' : 'Select messages' })
      return picked?.map(item => item.turn)
    }, confirm)
  }

  // Virtual documents avoid workspace files, backups and restore of private excerpts.
  const reviews = new Map()
  const changes = new vscode.EventEmitter()
  context.subscriptions.push(changes, workspace.registerTextDocumentContentProvider('claquet-context', {
    onDidChange: changes.event,
    provideTextDocumentContent: uri => reviews.get(uri.toString()) || 'Context closed.'
  }), workspace.onDidCloseTextDocument(doc => reviews.delete(doc.uri.toString())))

  function clearReviews() {
    const uris = [...reviews.keys()]
    reviews.clear()
    for (const uri of uris) changes.fire(vscode.Uri.parse(uri))
  }

  async function review(text, title = 'Claquet context.txt') {
    if (!text) return
    const uri = vscode.Uri.parse('claquet-context:/' + randomUUID() + '/' + title)
    reviews.set(uri.toString(), text)
    await window.showTextDocument(await workspace.openTextDocument(uri), { preview: false })
  }

  async function linkAssistant(client = panel.setupClient()) {
    const generation = epoch
    const guided = require('./assistants').chatCommands.has(client)
    const input = await window.showInputBox({
      title: guided ? 'Link ' + client + ' to this window' : 'Link assistant to this window',
      prompt: 'Paste the code you just requested in ' + (guided ? client : 'your assistant chat') + ' on this computer. Only use your own code.',
      placeHolder: 'XXXX-XXXX-XXXX-XXXX', ignoreFocusOut: true,
      validateInput: value => codePattern.test(value.trim().toUpperCase()) ? undefined : 'Enter all four groups.'
    })
    if (!input || epoch !== generation) return
    const code = input.trim().toUpperCase()
    const label = guided ? client : await window.showInputBox({
      title: 'Which chat gave you the code?',
      prompt: 'This name will appear when you approve access. Return to that chat to request edits.',
      placeHolder: 'Codex, GitHub Copilot, Cline or another name', ignoreFocusOut: true,
      validateInput: value => /^[\p{L}\d][\p{L}\d _.-]{0,30}$/u.test(value.trim()) ? undefined : 'Use a short name.'
    })
    if (!label || epoch !== generation) return
    const peer = label.trim() + ' · ' + code.slice(-4)
    let session
    try {
      session = await link(code, async (name, args, signal) => {
        if (peers.get(peer) !== session) throw new Error('Disconnected.')
        if (!require('./control').isControl(name)) return invoke(peer, name, args, signal)
        try {
          const result = await panel.control.invoke(session, name, args, signal)
          const text = JSON.stringify(result)
          if (JSON.stringify(text).length > 62000) throw new Error('Project context too large. Narrow the request.')
          return text
        } catch (error) {
          // Native errors may contain local paths. Keep those in VS Code.
          const allowed = /^(Access not granted|Inspect the project|Timeline or selection|Desktop timeline|Project or permissions|No matching action|An edit is in progress|Project context too large|Invalid Claquet tool|Unavailable editing tool)/
          if (!signal.aborted) window.showErrorMessage(error.message)
          throw Object.assign(new Error('Request failed'), { publicReason: allowed.test(error.message) ? error.message.slice(0, 140) : 'Request declined or failed. Review Claquet Connect in VS Code, then inspect again.' })
        }
      }, () => {
        panel.control.revoke(session)
        if (peers.get(peer) === session) {
          peers.delete(peer)
          if (hub.note?.peer === peer) hub.discard()
        }
        update()
      })
    } catch {
      throw new Error('Could not link. Ask for a new code in the same chat and enter it here within two minutes.')
    }
    if (generation !== epoch || peers.has(peer)) return session.dispose()
    session.label = peer
    session.client = label.trim()
    peers.set(peer, session)
    update()
    await panel.showSetup({ client: session.client, peer: session })
  }

  async function unlink() {
    if (!peers.size) return window.showInformationMessage('No assistants linked.')
    const selected = await window.showQuickPick([...peers].map(([label, session]) => ({ label, session })), {
      title: 'Unlink assistant'
    })
    if (!selected || peers.get(selected.label) !== selected.session) return
    panel.control.revoke(selected.session)
    selected.session.dispose()
    peers.delete(selected.label)
    if (hub.note?.peer === selected.label) hub.discard()
    update()
  }

  const setup = require('./assistants').assistants(context, review, info => panel.showSetup(info), peers)
  const panel = require('./sidebar').sidebar(context, engine, { account, connect, peers, register, update, setup, linkAssistant })
  const project = require('./project').projectTools(panel.control)

  const toProject = 'Add a brief to a local Claquet project'
  const fromProject = 'Read a local playbook and sequence'
  const fromAccount = 'Choose messages from a Claquet conversation'
  const hub = new Connect({
    brief: project.brief,
    async prepare(text, peer, replace) {
      const title = (replace ? 'Replace the handoff' : 'Prepare a handoff') + ' from ' + peer + '?'
      return await window.showWarningMessage(title, {
        modal: true, detail: 'Keep for ten minutes in this window. Review again before sharing.\n\n' + text
      }, 'Prepare handoff') === 'Prepare handoff'
    },
    async choose(peer, note) {
      const selected = selection()
      const items = []
      if (note) items.push({ label: 'One-time handoff', description: 'From ' + note.peer, value: 'handoff' })
      if (selected) items.push({ label: 'Selected editor text', value: selected })
      items.push({ label: fromProject, value: 'project' }, { label: fromAccount, value: 'account' })
      const choice = await window.showQuickPick(items, { title: 'Choose context for ' + peer })
      return choice?.value
    },
    async read(source, confirm) {
      if (source === 'account') return history(confirm)
      if (source === 'project') return project.readProject(confirm)
      if (await confirm(source.text())) return source.text()
    },
    async release(text, peer, source) {
      const owner = source === 'account' ? 'From ' + account.label + '\n' : ''
      return await window.showWarningMessage('Share this text with ' + peer + '?', {
        modal: true, detail: owner + 'The receiving chat may send this to its provider and keep a copy.\n\n' + text
      }, 'Share with chat') === 'Share with chat'
    }
  }, update)

  function invoke(peer, name, input, signal) {
    if (!workspace.isTrusted || env.remoteName) throw new Error('Open a trusted local folder to share context.')
    return hub.invoke(peer, name, input, signal).catch(error => {
      if (error.name !== 'AbortError' && !signal?.aborted) window.showErrorMessage(error.message)
      throw new Error('Check Claquet Connect in VS Code.')
    })
  }

  async function prepare(selected = selection()) {
    const text = selected?.text() || await window.showInputBox({
      title: 'Prepare a handoff', prompt: 'Enter a short note for another chat. Leave out secrets.',
      validateInput: value => reviewable(value) ? undefined : 'Use up to 6,000 characters of plain text.'
    })
    if (!text) return
    const result = await invoke('this window', 'claquet_handoff', { text })
    if (result) window.showInformationMessage(result)
  }

  async function disconnect() {
    await account.disconnect()
    window.showInformationMessage('Disconnected from Claquet and unlinked assistants.')
  }

  async function menu() {
    const selected = selection()
    const identity = account.label
    const note = hub.note
    const items = [
      { label: selected ? 'Prepare selected text for another chat' : 'Prepare a handoff', run: () => prepare(selected) },
      ...(note ? [
        { label: 'Review handoff', description: 'From ' + note.peer, run: () => hub.note === note &&
          window.showInformationMessage('Handoff from ' + note.peer, { modal: true, detail: note.text }) },
        { label: 'Discard handoff', run: () => hub.note === note && hub.discard() }
      ] : []),
      { label: 'Video project', kind: vscode.QuickPickItemKind.Separator },
      { label: toProject, run: async () => {
        const generation = epoch
        const result = await project.brief(selected?.text() || '', 'this window', () => generation === epoch)
        if (result) window.showInformationMessage(result)
      } },
      { label: fromProject, run: async () => review(await project.readProject()) },
      { label: 'Connections', kind: vscode.QuickPickItemKind.Separator },
      { label: fromAccount, run: async () => review(await history()) },
      { label: 'Show assistant setup', description: 'MCP', run: setup },
      { label: 'Link assistant', description: 'Enter a one-time code', run: linkAssistant },
      ...(peers.size ? [{ label: 'Unlink assistant', description: [...peers.keys()].join(', '), run: unlink }] : []),
      { label: identity ? 'Disconnect account' : 'Connect account', description: identity || 'For saved conversations',
        run: identity ? disconnect : connect }
    ]
    const choice = await window.showQuickPick(items, { title: 'Claquet Connect', placeHolder: 'Share context or manage connections' })
    if (choice) return choice.run()
  }

  register('connect', () => connect())
  register('clineModel', provider.manage)
  if (vscode.lm.registerLanguageModelChatProvider) {
    context.subscriptions.push(vscode.lm.registerLanguageModelChatProvider('claquet', provider))
  }
  register('disconnect', disconnect)
  register('context', menu)
  register('handoff', prepare)
  register('link', linkAssistant)
  register('unlink', unlink)
  register('setup', setup)

  for (const { name } of tools) {
    context.subscriptions.push(vscode.lm.registerTool(name, {
      async invoke(options, token) {
        const controller = new AbortController()
        const cancel = token.onCancellationRequested(() => controller.abort())
        try {
          if (token.isCancellationRequested) controller.abort()
          const text = await invoke('VS Code chat', name, options.input, controller.signal)
          return new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(toolResult(name, text))])
        } finally {
          cancel.dispose()
        }
      }
    }))
  }
  context.subscriptions.push(status, workspace.onDidChangeWorkspaceFolders(reset), { dispose: reset })
  update()
  status.show()
  return panel
}

module.exports = { registerContext }
