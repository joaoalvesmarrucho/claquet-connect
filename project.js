'use strict'

const { window, commands } = require('vscode')
const { randomUUID } = require('node:crypto')

// Legacy handoffs still require per-transfer approval. Use the same pinned
// project and stale-edit checks as the live assistant tools.
function projectTools(control) {
  async function project() {
    if (!control.target) await commands.executeCommand('claquet.selectProject')
    const target = control.target
    if (!target) return
    const { data, stamp } = await target.read({ op: 'inspect' })
    const check = () => {
      if (control.target !== target) throw new Error('Choose the project again.')
    }
    check()
    return { data, stamp, target, check }
  }

  async function readProject(confirm) {
    const current = await project()
    if (!current) return
    const { data, target, stamp, check } = current
    const { playbook, plan, sequence, sequenceName, markers } = data
    const text = JSON.stringify({ project: target.label, playbook, plan, sequence: sequence && {
      name: sequenceName, frames: Math.round(sequence.durationTicks * sequence.fps / data.ticksPerSecond),
      fps: sequence.fps, dimensions: [sequence.widthPx, sequence.heightPx], markers: markers?.map(m => m.name)
    } }, null, 2)
    if (confirm && !await confirm(text)) return
    if ((await target.read({ op: 'inspect' })).stamp !== stamp) throw new Error('Project changed. Review it again.')
    check()
    return text
  }

  async function brief(initial, peer, active = () => true) {
    const current = await project()
    if (!current || !active()) return
    const { data, target, stamp, check } = current
    const text = await window.showInputBox({
      title: 'Editing goals from ' + peer, prompt: 'Review the brief. It will be appended to the existing goals.',
      value: initial, ignoreFocusOut: true, validateInput: value => {
        if (!value.trim()) return 'Enter a short brief.'
        if ([...value].length > 800) return 'Shorten this brief to fit the playbook.'
      }
    })
    if (!text || !active()) return
    const goals = [data.playbook?.goals, text.trim()].filter(Boolean).join('\n')
    const approve = await window.showWarningMessage('Add these goals to the project playbook?', {
      modal: true, detail: target.owner + ' · ' + (target.file || target.label) + '\n\n' + goals +
        '\n\nClaquet includes the playbook in future agent requests. VS Code Auto Save applies.'
    }, 'Add brief')
    if (approve !== 'Add brief' || !active()) return
    await target.write({ op: 'brief', goals, batch: randomUUID() }, stamp, null, undefined, () => {
      check()
      if (!active()) throw new Error('Disconnected.')
    })
    return 'Brief added. Save the project to keep it.'
  }
  return { readProject, brief }
}

module.exports = { projectTools }
