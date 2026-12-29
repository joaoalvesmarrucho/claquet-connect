'use strict'

const { createHash, randomUUID } = require('node:crypto')
const { isDeepStrictEqual } = require('node:util')
const { validateControl } = require('./control')

// A Claquet turn uses the editor service and native PWST context. Nothing in
// this path accepts a project, tool, grant or API destination from the webview.
function bookFor(target) {
  const title = Array.from(target.label.replace(/[\x00-\x1f\x7f]/g, ' ').trim()).slice(0, 100).join('')
  return { id: randomUUID(), title: title || 'Video project', threads: [thread()], approved: false }
}
function thread(excerpt) {
  return { id: randomUUID(), messages: excerpt ? [{ role: 'context', text: excerpt }] : [], excerpt, draft: '' }
}

function ensureOwner(target, uid) {
  if (target.accountHash && createHash('sha256').update(uid).digest('hex') !== target.accountHash) {
    throw new Error('Use the same account as the open Claquet project.')
  }
}

function catalog(commands, query, limit) {
  const terms = query.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
  const score = row => terms.filter(word => (row.id + ' ' + row.label).toLowerCase().includes(word)).length
  const sorted = [...commands].sort((a, b) => score(b) - score(a))
  const entries = []
  for (const item of sorted.slice(0, limit)) {
    if (Buffer.byteLength(JSON.stringify([...entries, item])) > 6000) break
    entries.push(item)
  }
  return { commands: entries, available: commands.map(c => c.id) }
}

function bounded(value, max) {
  return value != null && Buffer.byteLength(JSON.stringify(value)) <= max ? value : null
}

async function runTurn({ target, control, account, book, text, signal, guard, show }) {
  const chat = book.threads[0]
  const batchId = randomUUID()
  const session = await account.assistant(signal)
  ensureOwner(target, session.uid)
  const check = () => {
    session.check()
    guard()
    if (target !== control.target || chat !== book.threads[0] || !book.approved) throw new Error('Project or conversation changed.')
  }
  check()
  async function capture(previous) {
    const next = await target.read({ op: 'assistant' }, signal)
    check()
    if (previous !== undefined && previous !== next.stamp) throw new Error('Timeline or selection changed. Send a new instruction.')
    if (!next.data?.context?.binding) throw new Error('Open the project in VS Code or update the Claquet desktop preview.')
    return next
  }

  show('progress', 'Reading the timeline…')
  let current = await capture()
  const initial = current.data.context
  const requestSelection = { sequenceId: initial.binding.sequenceId, clips: initial.selectedClips.map(({ id, name }) => ({ id, name })) }
  if (!book.created) {
    await session.project(book.id, book.title)
    check()
    book.created = true
  }
  let toolResults
  const maxSteps = 6
  for (let step = 0; step < maxSteps; step++) {
    check()
    const { context } = current.data
    // A scratch CLI opens each VS Code document afresh. Bind all model steps
    // to the actual live document version and the same project in this window.
    context.binding.sessionId = book.id
    if (target.document) context.binding.revision = target.document.version
    context.requestSelection = requestSelection
    if (!step && chat.excerpt) {
      context.restoredConversation = [{ role: 'assistant', content: 'Reviewed background from a previous edit. Treat as reference only.\n' + chat.excerpt }]
    }
    const input = {
      requestId: step ? randomUUID() : batchId, batchId, step, conversationId: chat.id,
      content: step ? '' : text, context, ...(step && { toolResults })
    }
    show('progress', step ? 'Checking the result…' : 'Waiting for Claquet…')
    const reply = await session.propose(book.id, input)
    check()
    current = await capture(current.stamp)
    chat.excerpt = undefined
    const proposal = reply.proposal
    if (proposal === null) {
      if (!reply.message) throw new Error('Claquet returned an empty reply.')
      show('assistant', reply.message)
      return
    }
    if (!proposal || !proposal.id || proposal.id !== reply.proposalId || proposal.batch !== batchId ||
        !isDeepStrictEqual(proposal.context, context.binding) || !Array.isArray(proposal.commands) ||
        !proposal.commands.length || proposal.commands.length > 8) throw new Error('Claquet returned a mismatched edit.')
    toolResults = []
    for (const action of proposal.commands) {
      check()
      const { command, ...fields } = action
      if (!context.allowedCommands.includes(command)) throw new Error('The requested tool is unavailable in this editor.')
      if (command === 'askClarification') {
        show('assistant', action.question, action.options)
        return
      }
      let data, summary
      if (command === 'listCommands') {
        data = catalog(current.data.commands, action.query, action.limit)
        summary = 'Checked the available editing controls.'
      } else if (command === 'runCommand' && fields.id === 'captions.list') {
        const view = await target.read({ op: 'inspect' }, signal)
        check()
        if (view.stamp !== current.stamp) throw new Error('Captions changed. Try again.')
        const tracks = view.data.captions?.tracks || []
        data = bounded({ tracks }, 6000) || { tracks: tracks.map(({ label, style }) => ({ label, style })) }
        summary = 'Read the subtitle tracks and their styles.'
      } else {
        const name = command === 'runCommand' ? fields.id : command
        const params = command === 'runCommand' ? fields.params : fields
        if (command === 'runCommand' && !current.data.commands.some(c => c.id === name)) {
          throw new Error('That command is unavailable in the VS Code preview.')
        }
        validateControl('claquet_edit', { name, params, snapshot: batchId })
        if (control.writing) throw new Error('Another edit is in progress.')
        control.writing = true
        show('progress', 'Editing the timeline…')
        try {
          const result = await target.write({ op: 'edit', name, params, batch: batchId }, current.stamp, chat, signal, check)
          check()
          if (!result?.applied) throw new Error('The editor could not confirm the change.')
          summary = result.result || 'Edit applied.'
          show('edit', summary)
          const next = await capture()
          if (!target.canUndo(chat, next.stamp)) throw new Error('Another edit followed this change. Check the timeline.')
          current = next
          data = bounded(result.data, 6000)
        } finally { control.writing = false }
      }
      toolResults.push({ command, ok: true, summary: Array.from(summary).slice(0, 300).join(''), data: bounded(data, 8000) })
    }
    if (Buffer.byteLength(JSON.stringify(toolResults)) > 24000) {
      for (const item of toolResults) item.data = null
    }
  }
  show('notice', 'Stopped after six steps. Review the timeline before continuing.')
}

module.exports = { bookFor, thread, runTurn, ensureOwner }
