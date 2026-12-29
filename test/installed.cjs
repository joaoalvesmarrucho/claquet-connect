'use strict'
// Run in VS Code's extension test host, using only a new empty fixture folder.
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const vscode = require('vscode')

function tone() {
  const pcm = Buffer.alloc(48000 * 2 + 44)
  pcm.write('RIFF')
  pcm.writeUInt32LE(pcm.length - 8, 4)
  pcm.write('WAVEfmt ', 8)
  pcm.writeUInt32LE(16, 16)
  pcm.writeUInt16LE(1, 20)
  pcm.writeUInt16LE(1, 22)
  pcm.writeUInt32LE(48000, 24)
  pcm.writeUInt32LE(96000, 28)
  pcm.writeUInt16LE(2, 32)
  pcm.writeUInt16LE(16, 34)
  pcm.write('data', 36)
  pcm.writeUInt32LE(pcm.length - 44, 40)
  for (let i = 0; i < 48000; ++i) pcm.writeInt16LE(Math.round(10000 * Math.sin(i * 2 * Math.PI * 440 / 48000)), 44 + i * 2)
  return pcm
}

exports.run = async function run() {
  const dir = vscode.workspace.workspaceFolders[0].uri.fsPath
  assert.equal(path.basename(dir), 'sample')
  assert.deepEqual(await fs.readdir(dir), [])
  try {
    assert.ok(vscode.workspace.isTrusted)
    const ext = vscode.extensions.getExtension('claquet-studio.claquet')
    assert.equal(ext.packageJSON.version, require('../package.json').version)
    await ext.activate()
    assert.ok((await vscode.commands.getCommands()).includes('claquet.new'))
    const { Engine } = require(path.join(ext.extensionPath, 'engine.js'))
    const engine = new Engine(path.join(ext.extensionPath, 'bin', 'filmcraft-cli.exe'))
    const file = path.join(dir, 'João demo.clqt')
    const audio = path.join(dir, 'Test tone.wav')
    await fs.writeFile(audio, tone())
    await engine.create(file, { name: 'Demo', width: 320, height: 180, fps: 25 })
    const doc = { file, text: await fs.readFile(file, 'utf8') }
    let state = await engine.inspect(doc)
    async function edit(action) {
      doc.text = await engine.edit(doc, state, action)
      state = await engine.inspect(doc)
    }
    await edit({ kind: 'import', paths: [audio] })
    await edit({ kind: 'item', id: state.items.find(i => i.name === 'Test tone.wav').item })
    assert.equal(state.sequence.durationFrames, 25)
    const clip = state.sequence.audio.flatMap(t => t.items)[0]
    await edit({ kind: 'split', id: clip.clip, frame: 10 })
    assert.deepEqual(state.sequence.audio.flatMap(t => t.items).map(i => i.durationFrames), [10, 15])
    const result = await engine.playback(doc, state.sequence, 0, new AbortController().signal)
    assert.ok(Buffer.from(result.video, 'base64').includes('ftyp'))
    const pcm = Buffer.from(result.audio, 'base64')
    assert.equal(pcm.toString('ascii', 0, 4), 'RIFF')
    assert.ok(pcm.subarray(4096).some(b => b !== 0))
    const out = path.join(dir, 'Demo.mp4')
    await engine.export(doc, out)
    assert.ok((await fs.readFile(out)).includes('ftyp'))
    await fs.writeFile(file, doc.text)
    await vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(file), 'claquet.timeline')
    assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab.input.viewType, 'claquet.timeline')
    await fs.writeFile(path.join(dir, 'success.json'), JSON.stringify({
      version: ext.packageJSON.version, vscode: vscode.version, platform: process.platform,
      arch: process.arch, frames: state.sequence.durationFrames, split: [10, 15],
      playbackAudio: true, timeline: true, exportBytes: (await fs.stat(out)).size
    }))
  } catch (e) {
    await fs.writeFile(path.join(dir, 'failure.txt'), e.stack)
    throw e
  }
}
