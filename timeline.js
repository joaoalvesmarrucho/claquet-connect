'use strict'
const path = require('node:path')
const { lease } = require('./desktop')

// Each instance belongs to a single custom editor for its entire lifetime.
// The webview never supplies a file, assistant identity or command object.
function timeline(document, engine, ui) {
  const file = document.uri.fsPath
  const stop = new AbortController()
  let cursor = {}, last, lock, writing = false
  const stamp = () => [document.version, cursor.clip, cursor.frame].join('/')
  const live = (revision, signal) => {
    signal?.throwIfAborted()
    if (document.isClosed || stop.signal.aborted || revision !== stamp()) throw new Error('Timeline or selection changed. Inspect again.')
  }
  async function writable() {
    lock ||= lease(file, ui.dataRoot).catch(error => { lock = undefined; throw error })
    await (await lock).check()
  }
  const target = {
    file, document, owner: 'VS Code', label: path.basename(file),
    position(frame, clip) { cursor = { frame, clip } },
    writable,
    async read(request, signal) {
      await ui.ready?.()
      const current = stamp()
      live(current, signal)
      const input = { file, text: document.getText() }
      const { data } = await engine.control(input, { ...request, ...cursor }, signal)
      live(current, signal)
      return { data, stamp: current }
    },
    canUndo(peer) {
      return !!last && peer === last.peer && document.version === last.version && !document.isClosed
    },
    async write(request, revision, peer, signal, check) {
      const guard = () => { check(); live(revision, signal) }
      guard()
      if (writing || ui.busy()) throw new Error('An edit is in progress.')
      writing = true
      try {
        const input = { file, text: document.getText() }
        const { op } = request
        if (op === 'preview') return await ui.preview(request.frame ?? cursor.frame ?? 0)
        if (op === 'export') return await ui.export(file, async () => { guard(); return input.text }, signal)
        await writable()
        guard()
        let text, data
        if (op === 'undo') {
          if (!target.canUndo(peer)) throw new Error('No matching action to undo.')
          text = last.text
          data = { undone: true }
        } else if (op === 'import') {
          const paths = await ui.choose()
          guard()
          if (!paths?.length) throw new Error('Import cancelled.')
          text = await engine.edit(input, {}, { kind: 'import', paths }, signal)
          data = { imported: paths.length }
        } else if (op === 'brief') {
          text = await engine.edit(input, null, { kind: 'brief', goals: request.goals }, signal)
          data = { applied: true }
        } else if (op === 'edit') {
          const result = await engine.control(input, { ...request, ...cursor }, signal)
          text = result.text
          data = result.data
        } else throw new Error('Unknown action.')
        await writable()
        guard()
        if (!text || input.text === text) throw new Error('The engine did not change this project.')
        const version = document.version
        const original = op === 'edit' && request.batch && last?.batch === request.batch && target.canUndo(peer) ? last.text : input.text
        if (!await ui.replace(input.text, text)) throw new Error('Could not apply this edit.')
        last = undefined
        if (document.isClosed || document.version !== version + 1 || document.getText() !== text) {
          throw new Error('Project changed during edit. Check the timeline.')
        }
        if (op !== 'undo') last = { text: original, peer, batch: request.batch, version: document.version }
        return data
      } finally { writing = false }
    },
    close() {
      stop.abort()
      last = undefined
      lock?.then(owner => owner.release()).catch(() => {})
    }
  }
  return target
}
module.exports = { timeline }
