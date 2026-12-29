'use strict'

const vscode = require('vscode')
const { window, workspace } = vscode

function projectTools(engine, openProject) {
  async function project() {
    const tab = window.tabGroups.activeTabGroup.activeTab?.input
    const current = tab instanceof vscode.TabInputCustom && tab.viewType === 'claquet.timeline'
    const [uri] = current ? [tab.uri] : await window.showOpenDialog({
      title: 'Choose the Claquet project', filters: { Claquet: ['clqt', 'fcproj'] }, canSelectMany: false
    }) || []
    if (!uri) return
    if (!current) await openProject(uri)
    const document = await workspace.openTextDocument(uri)
    const version = document.version
    function check() {
      if (document.isClosed || document.version !== version) throw new Error('The project changed. Review it again.')
    }
    const input = { file: uri.fsPath, text: document.getText() }
    const data = await engine.withProject(input, undefined, invoke => invoke('exec', 'project.agentData'))
    check()
    return { document, check, input, data }
  }

  async function readProject(confirm) {
    const target = await project()
    if (!target) return
    const { sequence } = await engine.inspect(target.input)
    target.check()
    const { playbook, plan } = target.data
    const text = JSON.stringify({
      project: require('node:path').basename(target.input.file), playbook, plan, sequence: sequence && {
        name: sequence.name, frames: sequence.durationFrames, rate: sequence.settings.frame_rate,
        dimensions: [sequence.settings.width, sequence.settings.height], markers: sequence.markers.map(m => m.name)
      }
    }, null, 2)
    if (confirm && !await confirm(text)) return
    target.check()
    return text
  }

  async function brief(initial, peer, active = () => true) {
    const target = await project()
    if (!target || !active()) return
    const { document, input, check, data } = target
    const text = await window.showInputBox({
      title: 'Editing goals from ' + peer, prompt: 'Review the brief. It will be appended to the existing goals.',
      value: initial, ignoreFocusOut: true, validateInput: value => {
        if (!value.trim()) return 'Enter a short brief.'
        if ([...value].length > 800) return 'Shorten this brief to fit the playbook.'
      }
    })
    if (!text || !active()) return
    const goals = [data.playbook.goals, text.trim()].filter(Boolean).join('\n')
    const approve = await window.showWarningMessage('Add these goals to the project playbook?', {
      modal: true, detail: input.file + '\n\n' + goals + '\n\nClaquet includes the playbook in future agent requests. VS Code Auto Save applies.'
    }, 'Add brief')
    if (approve !== 'Add brief' || !active()) return
    check()
    const result = await engine.edit(input, null, { kind: 'brief', goals })
    check()
    if (!active()) return
    const edit = new vscode.WorkspaceEdit()
    edit.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(input.text.length)), result)
    if (!await workspace.applyEdit(edit)) throw new Error('Could not update this project.')
    return 'Brief added. Save and reopen the project in Claquet to use it.'
  }

  return { readProject, brief }
}

module.exports = { projectTools }
