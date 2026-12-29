'use strict'

const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')

const execute = promisify(execFile)
const ticksPerSecond = 254016000000

// Only inspect JSON is decoded. Project bytes pass between the text document and
// native serializer unchanged, including 64-bit times and IDs.
async function temporary(parent, task) {
  const folder = await fs.mkdtemp(path.join(parent, '.claquet-'))
  try {
    return await task(folder)
  } finally {
    await fs.rm(folder, { recursive: true, force: true })
  }
}

async function run(binary, cwd, data, args, signal) {
  try {
    const { stdout } = await execute(binary, ['--data-dir', data, '--compact', ...args], {
      cwd, signal, maxBuffer: 64 * 1024 * 1024, windowsHide: true
    })
    return stdout.trim() ? JSON.parse(stdout) : null
  } catch (error) {
    if (error.name === 'AbortError') throw error
    if (error.code === 'ENOENT') throw new Error('Claquet could not find its engine or the project folder.')
    throw new Error(error.stderr?.trim().slice(-1500) || error.message)
  }
}

function itemList(bin) {
  return bin.children.flatMap(entry => entry.children ? itemList(entry) : [entry])
}

function checkFrame(sequence, frame) {
  if (!sequence || !Number.isSafeInteger(frame) || frame < 0 || frame >= sequence.durationFrames) {
    throw new Error('Choose a frame inside the sequence.')
  }
}

function commandFor(state, action) {
  if (action.kind === 'brief') return ['project.setPlaybook', { goals: action.goals }]
  const { items, sequence } = state
  const { kind, frame, id } = action
  if (kind === 'addSequence') return ['file.newSequence', { name: action.name }]
  if (kind === 'import') return ['file.import', { paths: action.paths }]
  if (kind === 'item') {
    const item = items.find(entry => entry.item === id)
    if (!item || !Number.isSafeInteger(id)) throw new Error('Choose a current project item.')
    if (item.type === 'Sequence') return ['sequence.open', { item: id }]
    if (!sequence) return ['file.newSequence', { fromItem: id, name: item.name }]
    return ['timeline.place', { item: id, frame: sequence.durationFrames }]
  }
  checkFrame(sequence, frame)
  if (kind === 'marker') return ['markers.add', { target: 'program', frame, name: action.name }]
  const clip = [...sequence.video, ...sequence.audio].flatMap(track => track.items).find(c => c.clip === id)
  if (!clip || !Number.isSafeInteger(id)) throw new Error('Select a clip on the timeline.')
  if (kind === 'split') {
    if (frame <= clip.startFrame || frame >= clip.endFrame) throw new Error('Move inside the selected clip to split it.')
    return ['timeline.razor', { frame, clip: id, linked: true }]
  }
  if (kind === 'remove') return ['timeline.delete', { clip: id, ripple: true, linked: true }]
  throw new Error('Unknown Claquet action.')
}

class Engine {
  constructor(binary) {
    this.binary = binary
  }

  async create(file, settings) {
    return temporary(path.dirname(file), async folder => {
      const project = path.join(folder, path.basename(file))
      await run(this.binary, path.dirname(file), folder,
        ['--save-as', project, 'exec', 'file.newSequence', JSON.stringify(settings)])
      await publish(project, file)
    })
  }

  async withProject({ file, text }, signal, task) {
    return temporary(os.tmpdir(), async folder => {
      const project = path.join(folder, path.basename(file))
      await fs.writeFile(project, text, { mode: 0o600 })
      const invoke = (...args) => run(this.binary, path.dirname(file), folder, ['--project', project, ...args], signal)
      return task(invoke, project, folder)
    })
  }

  inspect(snapshot, signal) {
    return this.withProject(snapshot, signal, async invoke => {
      const project = await invoke('inspect', 'project')
      const sequence = project.activeSequence == null ? null : await invoke('inspect', 'sequence')
      return { items: itemList(project.root), sequence }
    })
  }

  edit(snapshot, state, action, signal) {
    const [command, params] = commandFor(state, action)
    return this.withProject(snapshot, signal, async (invoke, project) => {
      const result = await invoke('--save', 'exec', command, JSON.stringify(params))
      if (result?.errors?.length) throw new Error(result.errors.join('\n'))
      if (result?.cuts === 0) throw new Error('No clips were split. Check the track lock and playhead position.')
      await this.backup(snapshot, project)
      return fs.readFile(project, 'utf8')
    })
  }

  control(snapshot, request, signal) {
    return this.withProject(snapshot, signal, async (invoke, project, folder) => {
      await fs.writeFile(path.join(folder, 'request.json'), JSON.stringify(request), { mode: 0o600 })
      const write = request.op === 'edit'
      const data = await invoke(...(write ? ['--save'] : []), 'connect')
      if (!write) return { data }
      await this.backup(snapshot, project)
      return { data, text: await fs.readFile(project, 'utf8') }
    })
  }

  async backup(snapshot, project) {
    // The native serializer backs up an older schema beside the project on
    // first save. Keep that backup beyond the lifetime of the scratch copy.
    const backup = (await fs.readdir(path.dirname(project))).find(name =>
      name !== path.basename(project) && / \(schema v\d+ backup\)\.(clqt|fcproj)$/i.test(name))
    if (backup) {
      const destination = path.join(path.dirname(snapshot.file), backup)
      try {
        await fs.writeFile(destination, snapshot.text, { flag: 'wx', mode: 0o600 })
      } catch (error) {
        if (error.code !== 'EEXIST' || await fs.readFile(destination, 'utf8') !== snapshot.text) throw error
      }
    }
  }

  preview(snapshot, sequence, frame, signal) {
    checkFrame(sequence, frame)
    const { width, height, frame_rate: rate } = sequence.settings
    return this.withProject(snapshot, signal, async (invoke, project, folder) => {
      const output = path.join(folder, 'preview.png')
      const seconds = frame * rate.den / rate.num
      await invoke('render', '--seconds', String(seconds), '--scale', String(Math.min(1, 960 / Math.max(width, height))), '--out', output)
      return fs.readFile(output, 'base64')
    })
  }

  playback(snapshot, sequence, frame, signal) {
    checkFrame(sequence, frame)
    const { width, height, frame_rate: rate } = sequence.settings
    const fps = rate.num / rate.den
    const end = Math.min(sequence.durationFrames, frame + Math.max(1, Math.round(4 * fps)))
    return this.withProject(snapshot, signal, async (invoke, project, folder) => {
      const file = path.join(folder, 'preview.mp4')
      const range = ['--start', String(frame / fps), '--end', String(end / fps)]
      // Use the sequence mix as PCM so playback does not depend on AAC support.
      const wav = path.join(folder, 'mix.wav')
      const mix = await invoke('export', wav, '--format', 'wav', '--allow-offline', ...range)
      await invoke('export', file, '--format', 'h264', '--no-audio', ...range,
        '--scale', String(Math.min(1, 720 / Math.max(width, height))))
      signal.throwIfAborted()
      return {
        end, video: await fs.readFile(file, 'base64'), audio: await fs.readFile(wav, 'base64'),
        missing: (mix.offlineMedia || []).map(item => item.name).join(', ')
      }
    })
  }

  export(snapshot, destination, signal) {
    if (path.extname(destination).toLowerCase() !== '.mp4') throw new Error('Choose an .mp4 destination.')
    return temporary(path.dirname(destination), async folder => {
      const output = path.join(folder, 'movie.mp4')
      await this.withProject(snapshot, signal, invoke => invoke('export', output, '--format', 'h264', '--range', 'entire'))
      signal?.throwIfAborted()
      await publish(output, destination)
    })
  }
}

// Publish only complete files. An existing file or a concurrent writer wins.
async function publish(source, destination) {
  try {
    await fs.link(source, destination)
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    throw new Error('That file already exists. Choose a new filename.')
  }
}

module.exports = { Engine, commandFor, ticksPerSecond }
