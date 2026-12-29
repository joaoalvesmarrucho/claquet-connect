'use strict'

const vscode = require('vscode')
const path = require('node:path')
const fs = require('node:fs/promises')
const { randomBytes } = require('node:crypto')
const { Engine, ticksPerSecond } = require('./engine')
const { registerContext } = require('./context')
const { window, workspace, commands, Uri } = vscode

function localFile(uri) {
  if (!workspace.isTrusted || uri.scheme !== 'file') throw new Error('Open a trusted local folder to use Claquet.')
  return uri.fsPath
}

function openProject(uri) {
  if (!/\.(clqt|fcproj)$/i.test(localFile(uri))) throw new Error('Choose a .clqt or .fcproj file.')
  return commands.executeCommand('vscode.openWith', uri, 'claquet.timeline')
}

async function createProject(engine) {
  const format = await window.showQuickPick([
    { label: 'Landscape', description: '1920 × 1080', width: 1920, height: 1080 },
    { label: 'Portrait', description: '1080 × 1920', width: 1080, height: 1920 },
    { label: 'Square', description: '1080 × 1080', width: 1080, height: 1080 }
  ], { title: 'New Claquet project' })
  if (!format) return
  const rate = await window.showQuickPick(['24', '25', '30', '50', '60'], { title: 'Frames per second' })
  if (!rate) return
  const uri = await window.showSaveDialog({ filters: { Claquet: ['clqt'] }, saveLabel: 'Create project' })
  if (!uri) return
  if (!/\.clqt$/i.test(localFile(uri))) throw new Error('Use the .clqt extension.')
  await engine.create(uri.fsPath, {
    name: 'Sequence 1', width: format.width, height: format.height, fps: Number(rate)
  })
  return openProject(uri)
}

function activate(context) {
  if (!workspace.isTrusted || vscode.env.remoteName) return
  const engine = new Engine(context.asAbsolutePath(process.platform === 'win32' ? 'bin/filmcraft-cli.exe' : 'bin/filmcraft-cli'))
  const { projectTools } = require('./project')
  registerContext(context, projectTools(engine, openProject))
  registerEditor(context, engine)
}

function registerEditor(context, engine) {
  const provider = {
    resolveCustomTextEditor(document, panel) {
      return resolveEditor(context, engine, document, panel)
    }
  }
  context.subscriptions.push(
    window.registerCustomEditorProvider('claquet.timeline', provider, {
      webviewOptions: { retainContextWhenHidden: true }
    }),
    commands.registerCommand('claquet.new', () => createProject(engine)),
    commands.registerCommand('claquet.open', async () => {
      const files = await window.showOpenDialog({ filters: { Claquet: ['clqt', 'fcproj'] }, canSelectMany: false })
      if (files?.length) return openProject(files[0])
    })
  )
}

async function resolveEditor(context, engine, document, panel) {
  const file = localFile(document.uri)
  const media = Uri.joinPath(context.extensionUri, 'media')
  const view = panel.webview
  view.options = { enableScripts: true, localResourceRoots: [media] }
  const template = await fs.readFile(path.join(media.fsPath, 'index.html'), 'utf8')
  let disposed = false
  let active, preview, state, snapshot
  let busy = false
  const send = message => !disposed && view.postMessage(message)
  const current = version => !disposed && !document.isClosed && document.version === version

  async function refresh() {
    active?.abort()
    preview?.abort()
    const controller = active = new AbortController()
    const version = document.version
    state = null
    send({ kind: 'loading' })
    try {
      const input = { file, text: document.getText() }
      const next = await engine.inspect(input, controller.signal)
      if (!current(version) || controller.signal.aborted) return
      snapshot = input
      state = next
      const seq = state.sequence
      const rate = seq?.settings.frame_rate
      const tracks = (rows, type) => rows.map(({ name, locked, items }) => ({
        name, type, locked, clips: items.map(({ clip, name, startFrame, endFrame }) => ({ clip, name, startFrame, endFrame }))
      }))
      send({
        kind: 'state', version, filename: path.basename(file), items: state.items,
        sequence: seq && {
          id: seq.id, name: seq.name, frames: seq.durationFrames, fps: rate.num / rate.den,
          size: seq.settings.width + ' × ' + seq.settings.height,
          tracks: [...tracks(seq.video, 'video').reverse(), ...tracks(seq.audio, 'audio')],
          markers: seq.markers.map(m => ({ name: m.name, frame: Math.round(m.start / ticksPerSecond * rate.num / rate.den) }))
        }
      })
    } catch (error) {
      if (!controller.signal.aborted) send({ kind: 'error', text: error.message })
    }
  }

  async function render({ frame, version }) {
    preview?.abort()
    const controller = preview = new AbortController()
    try {
      const png = await engine.preview(snapshot, state.sequence, frame, controller.signal)
      if (current(version) && !controller.signal.aborted) send({ kind: 'preview', frame, version, png })
    } catch (error) {
      if (!controller.signal.aborted) send({ kind: 'preview', frame, version, error: error.message })
    }
  }

  async function exportVideo(input, version) {
    const destination = await window.showSaveDialog({
      defaultUri: Uri.file(file.replace(/\.[^.]+$/, '.mp4')),
      filters: { 'H.264 video': ['mp4'] }, saveLabel: 'Export video'
    })
    if (!destination || !current(version)) return
    const output = localFile(destination)
    const controller = active
    await window.withProgress({
      location: vscode.ProgressLocation.Notification, title: 'Exporting ' + path.basename(output), cancellable: true
    }, async (_, token) => {
      const task = new AbortController()
      const cancel = token.onCancellationRequested(() => task.abort())
      const stop = () => task.abort()
      controller.signal.addEventListener('abort', stop)
      try {
        await engine.export(input, output, task.signal)
        window.showInformationMessage('Exported ' + output)
      } finally {
        controller.signal.removeEventListener('abort', stop)
        cancel.dispose()
      }
    })
  }

  async function handle(message) {
    if (message.kind === 'ready') return refresh()
    if (message.kind === 'context') return commands.executeCommand('claquet.context')
    const { version, kind, frame, id } = message
    if (!state || !current(version)) return
    if (kind === 'preview') return render(message)
    if (kind === 'stop') return preview?.abort()
    if (kind === 'play') {
      preview?.abort()
      const controller = preview = new AbortController()
      const reply = { kind, version, frame, id }
      try {
        const part = await engine.playback(snapshot, state.sequence, frame, controller.signal)
        if (current(version) && !controller.signal.aborted) send({ ...reply, ...part })
      } catch (error) {
        if (!controller.signal.aborted) send({ ...reply, error: error.message })
      }
      return
    }
    if (busy) return
    busy = true
    send({ kind: 'busy', value: true })
    try {
      if (kind === 'export') return await exportVideo(snapshot, version)
      const action = { kind, frame, id }
      if (kind === 'import') {
        const files = await window.showOpenDialog({ canSelectMany: true, openLabel: 'Import media' })
        if (!files?.length) return
        action.paths = files.map(localFile)
      } else if (kind === 'marker' || kind === 'addSequence') {
        action.name = (await window.showInputBox({
          title: kind === 'marker' ? 'Marker name' : 'Sequence name', ignoreFocusOut: true
        }))?.trim()
        if (!action.name) return
      }
      if (!current(version)) return
      const result = await engine.edit(snapshot, state, action, active.signal)
      if (!current(version)) return
      const edit = new vscode.WorkspaceEdit()
      edit.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(snapshot.text.length)), result)
      if (!await workspace.applyEdit(edit)) throw new Error('The project changed. Review it before editing again.')
    } catch (error) {
      if (!disposed && error.name !== 'AbortError') send({ kind: 'error', text: error.message })
    } finally {
      busy = false
      send({ kind: 'busy', value: false })
    }
  }

  const messages = view.onDidReceiveMessage(handle)
  const changes = workspace.onDidChangeTextDocument(event => {
    if (event.document === document && event.contentChanges.length) refresh()
  })
  panel.onDidDispose(() => {
    disposed = true
    active?.abort()
    preview?.abort()
    messages.dispose()
    changes.dispose()
  })
  view.html = template.replaceAll('{media}', view.asWebviewUri(media).toString())
    .replaceAll('{source}', view.cspSource).replaceAll('{nonce}', randomBytes(18).toString('hex'))
}

module.exports = { activate }
