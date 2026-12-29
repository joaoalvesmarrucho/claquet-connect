'use strict'
const vscode = require('vscode')
const { commands, window, workspace, Uri } = vscode
const path = require('node:path')
const { Control } = require('./control')
const desktop = require('./desktop')

function sidebar(context, engine, { account, connect, peers, register, update, setup, linkAssistant }) {
  const editors = new Set()
  let requested
  const control = new Control({
    changed: update,
    uid: signal => account.verifiedUid(signal),
    linked: peer => workspace.isTrusted && !vscode.env.remoteName && peers.get(peer.label) === peer,
    async approve(peer, target) {
      const allow = 'Allow for this session'
      return await window.showWarningMessage('Allow ' + peer.label + ' to read and edit ' + target.label + '?', {
        modal: true, detail: target.owner + ' · ' + (target.file || target.label) +
          '\n\nAll chats using this linked assistant process can read timeline text, clip names, playbook and plan, and make undoable edits. Its provider may retain the data. VS Code Auto Save applies.\n\nPrivate conversations require separate approval. You choose import and export files. Access ends when you switch projects, revoke it, or the link closes.'
      }, allow) === allow
    }
  })
  const pin = target => control.pin(target)
  const lost = target => { if (control.target === target) pin() }
  const chat = require('./chat').registerChat(context, { account, connect, control, peers, linkAssistant, setupAssistant: setup })
  async function exportVideo(file, getText, signal) {
    const output = await window.showSaveDialog({
      defaultUri: file ? Uri.file(file.replace(/\.[^.]+$/, '.mp4')) : undefined,
      filters: { 'H.264 video': ['mp4'] }, saveLabel: 'Export MP4'
    })
    if (!output || output.scheme !== 'file') throw new Error('Export cancelled.')
    const text = await getText()
    await window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Exporting ' + path.basename(output.fsPath), cancellable: true },
      async (_, token) => {
        const task = new AbortController()
        const cancel = token.onCancellationRequested(() => task.abort())
        try {
          await engine.export({ file: file || path.join(context.globalStorageUri.fsPath, 'Desktop.clqt'), text }, output.fsPath,
            AbortSignal.any([signal, task.signal]))
        } finally { cancel.dispose() }
      })
    window.showInformationMessage('Exported ' + output.fsPath)
    return { exported: true }
  }
  async function select() {
    const available = await desktop.desktops()
    const recent = context.globalState.get('claquet.recent', [])
    const picked = await window.showQuickPick([
      ...[...editors].map(t => ({ label: t.label, description: 'VS Code', detail: t.file, target: t })),
      ...available.map(d => ({ label: d.info.name, description: 'Desktop', detail: d.info.file, desktop: d })),
      { label: 'Open project…', command: 'open' }, { label: 'New project…', command: 'new' },
      ...recent.filter(file => ![...editors].some(t => t.file === file))
        .map(file => ({ label: path.basename(file), detail: file, description: 'Recent', file }))
    ], { title: 'Choose project', placeHolder: available.length ? 'Select the timeline your assistant can edit' : 'Open a file or start a Connect-enabled Claquet desktop app' })
    if (!picked) return
    if (picked.command) return commands.executeCommand('claquet.' + picked.command)
    if (picked.file) return open(Uri.file(picked.file))
    if (picked.target && editors.has(picked.target)) return pin(picked.target)
    if (!picked.desktop) return
    const file = picked.desktop.info.file
    if (file) {
      const id = await desktop.canonical(file)
      for (const t of editors) {
        if (await desktop.canonical(t.file) === id && t.document.isDirty) {
          throw new Error('Save or discard the changes in VS Code and reopen the saved version in Claquet first.')
        }
      }
    }
    const previous = control.target
    const t = await desktop.attach(picked.desktop, {
      lost, export: exportVideo,
      pair: (code, run) => window.withProgress({
        location: vscode.ProgressLocation.Notification, title: 'Approve code ' + code + ' in Claquet for ' + picked.label
      }, run)
    })
    if (control.target !== previous) return t.release()
    pin(t)
  }

  async function open(uri) {
    if (uri.scheme !== 'file' || !/\.(clqt|fcproj)$/i.test(uri.fsPath)) throw new Error('Choose a local .clqt or .fcproj file.')
    requested = uri.fsPath
    try {
      await commands.executeCommand('vscode.openWith', uri, 'claquet.timeline')
      const editor = [...editors].find(t => t.file === uri.fsPath)
      if (editor && requested === uri.fsPath) { requested = undefined; pin(editor) }
    } catch (error) {
      if (requested === uri.fsPath) requested = undefined
      throw error
    }
  }

  async function permissions() {
    const options = []
    for (const peer of peers.values()) {
      const grant = control.grants.get(peer)
      const add = (label, run) => options.push({ label, description: peer.label, run })
      if (grant?.excerpt) add('Stop sharing conversation', () => { grant.excerpt = undefined; update() })
      if (grant) add('Revoke project access', () => control.revoke(peer))
      else if (control.target) add('Allow project access', () => control.grant(peer))
      add('Unlink assistant', () => peer.dispose())
    }
    if (!options.length) return window.showInformationMessage('Link an assistant to manage its access.')
    const pick = await window.showQuickPick(options, { title: 'Manage access · ' + (control.target?.label || 'No project') })
    await pick?.run()
  }

  async function share() {
    if (!control.target) await select()
    const target = control.target
    if (!target) return
    if (!peers.size) throw new Error('Choose Link assistant first.')
    if (!account.label) await connect()
    if (!account.label || control.target !== target) return
    const uid = await account.verifiedUid()
    const choices = await desktop.conversations(uid, target)
    if (!choices.length) throw new Error('No saved local conversation for this account and project. For cloud messages choose Share context.')
    const choice = await window.showQuickPick(choices, { title: target.label + ' · ' + account.label, placeHolder: 'Choose a saved conversation to review' })
    if (!choice || control.target !== target) return
    const peer = (await window.showQuickPick([...peers.values()].map(peer => ({ label: peer.label, peer })), { title: 'Choose a recipient' }))?.peer
    if (!peer || control.target !== target) return
    const grant = await control.grant(peer)
    if (!grant?.approved || grant.target !== target) return
    const allow = 'Share this excerpt'
    const result = await window.showWarningMessage('Share with ' + peer.label + ' for ' + target.label + '?', {
      modal: true, detail: account.label + ' · ' + choice.label +
        '\n\nThis exact excerpt will accompany inspections in this linked session. Check for quoted files and secrets. The provider may retain it. New messages stay private.\n\n' + choice.text
    }, allow)
    if (result !== allow || await account.verifiedUid() !== uid || control.grants.get(peer) !== grant || control.target !== target) return
    grant.excerpt = { uid, text: choice.text }
    update()
  }
  register('sidebar', () => commands.executeCommand('claquet.project.focus'))
  register('selectProject', select)
  register('detach', () => pin())
  register('permissions', permissions)
  register('conversation', share)
  register('assistant', setup)
  context.subscriptions.push({ dispose: () => { pin(); chat.reset() } })
  return {
    control, open, exportVideo, refresh: chat.refresh, resetChat: chat.reset, showSetup: chat.showSetup, setupClient: chat.setupClient,
    async openChat(target) {
      const previous = control.target
      if (previous && previous !== target) {
        const accept = 'Switch project'
        const choice = await window.showWarningMessage('Switch Claquet chat to ' + target.label + '?', {
          modal: true, detail: target.file + '\n\nThis ends assistant access to ' + previous.label +
            ' (' + previous.owner + ') and stops any pending edits. A request already sent may still be billed.'
        }, accept)
        if (choice !== accept || previous !== control.target) return
      }
      if (!editors.has(target)) return
      pin(target)
      return chat.showSetup(undefined)
    },
    add(target) {
      editors.add(target)
      if (target.file === requested || !control.target) {
        if (target.file === requested) requested = undefined
        pin(target)
      }
      const recent = context.globalState.get('claquet.recent', [])
      context.globalState.update('claquet.recent', [target.file, ...recent.filter(f => f !== target.file)].slice(0, 8))
      return () => { editors.delete(target); lost(target); target.close() }
    }
  }
}
module.exports = { sidebar }
