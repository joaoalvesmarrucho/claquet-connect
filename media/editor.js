'use strict'

const api = acquireVsCodeApi()
const $ = id => document.getElementById(id)
let version, sequence, frame = 0, selected, busy = false, loading = true, timer

let playing = false, generation = 0, animation, pending
const movie = $('movie')
const mix = $('mix')
$('mute').onclick = () => {
  mix.muted = !mix.muted
  $('mute').textContent = mix.muted ? 'Unmute' : 'Mute'
  $('mute').title = $('mute').textContent + ' preview'
  $('mute').setAttribute('aria-pressed', String(mix.muted))
}

function stop() {
  if (!playing) return
  playing = false
  generation++
  pending = null
  cancelAnimationFrame(animation)
  movie.onended = movie.onerror = null
  movie.onwaiting = movie.onplaying = mix.onerror = null
  mix.pause()
  mix.removeAttribute('src')
  mix.load()
  movie.pause()
  movie.removeAttribute('src')
  movie.load()
  movie.hidden = true
  post('stop')
  controls()
}

function requestPart(start) {
  api.postMessage({ kind: 'play', version, frame: start, id: generation })
}

function play() {
  if ($('play').disabled) return
  clearTimeout(timer)
  if (frame >= sequence.frames - 1) position(0)
  playing = true
  generation++
  controls()
  $('error').hidden = true
  hint('Preparing video preview…')
  requestPart(frame)
}

function showPart(part) {
  const valid = () => playing && part.id === generation
  function fail() {
    if (!valid()) return
    stop()
    hint(part.error || 'Video preview could not play.')
  }
  if (part.error) return fail()
  if (part.missing) {
    $('error').textContent = 'Preview audio unavailable for ' + part.missing + '. Check file access or relink the media.'
    $('error').hidden = false
  }
  movie.onerror = mix.onerror = fail
  mix.src = 'data:audio/wav;base64,' + part.audio
  movie.onwaiting = () => mix.pause()
  movie.onplaying = () => {
    if (!valid()) return
    mix.currentTime = movie.currentTime
    mix.play().catch(error => {
      if (error.name !== 'AbortError') fail()
    })
  }
  movie.onended = () => {
    if (!valid()) return
    cancelAnimationFrame(animation)
    mix.pause()
    if (part.end >= sequence.frames) return seek(sequence.frames - 1)
    if (pending) {
      const next = pending
      pending = null
      showPart(next)
    } else {
      movie.hidden = true
      hint('Preparing video preview…')
    }
  }
  movie.src = 'data:video/mp4;base64,' + part.video
  movie.hidden = false
  $('hint').hidden = $('preview').hidden = true
  function tick() {
    if (!valid()) return
    if (!mix.paused && mix.readyState >= 3 && Math.abs(mix.currentTime - movie.currentTime) > 0.1) {
      mix.currentTime = movie.currentTime
    }
    const index = Math.min(part.end - 1, part.frame + Math.floor(movie.currentTime * sequence.fps))
    if (index !== frame) position(index)
    animation = requestAnimationFrame(tick)
  }
  movie.play().then(() => {
    if (!valid()) return
    tick()
    if (part.end < sequence.frames) requestPart(part.end)
  }).catch(fail)
}

function post(kind, id) {
  if (playing && kind !== 'preview') seek(frame)
  api.postMessage({ kind, id, version, frame })
}

function element(tag, className, label) {
  const node = document.createElement(tag)
  node.className = className
  if (label) node.textContent = label
  return node
}

function time(index) {
  const seconds = Math.floor(index / sequence.fps)
  const pad = n => String(n).padStart(2, '0')
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(pad).join(':')
}

function controls() {
  const locked = busy || loading
  const empty = !sequence?.frames
  $('status').textContent = busy ? 'Working…' : loading ? 'Reading project…' : ''
  for (const id of ['import', 'addSequence']) $(id).disabled = locked
  for (const id of ['export', 'marker', 'seek']) $(id).disabled = locked || empty
  $('play').disabled = locked || empty || playing
  $('stop').disabled = !playing
  $('prev').disabled = locked || empty || frame === 0
  $('next').disabled = locked || empty || frame >= sequence.frames - 1
  $('remove').disabled = locked || !selected
  $('split').disabled = locked || !selected || frame <= selected.startFrame || frame >= selected.endFrame
  for (const node of document.querySelectorAll('.item, .clip, .pin')) {
    node.disabled = locked || node.classList.contains('active') || node.dataset.locked === 'true'
  }
}

function hint(text) {
  $('preview').hidden = true
  $('hint').hidden = false
  $('hint').textContent = text
}

function position(index) {
  const frames = sequence?.frames || 0
  frame = Math.max(0, Math.min(index, frames - 1))
  api.postMessage({ kind: 'position', version, frame, id: selected?.clip })
  $('seek').max = Math.max(0, frames - 1)
  $('seek').value = frame
  $('tracks').style.setProperty('--position', (frames ? frame / frames * 100 : 0) + '%')
  $('frame').textContent = frames ? 'F ' + frame : ''
  $('time').textContent = frames ? time(frame) + ' / ' + time(frames) : '00:00:00'
  controls()
}

function seek(index) {
  stop()
  clearTimeout(timer)
  position(index)
  if (!sequence?.frames) return hint(sequence ? 'Import media, then choose a clip to append it.' : 'Choose a project item or create a sequence.')
  hint('Rendering frame…')
  timer = setTimeout(() => post('preview'), 85)
}

function showItems(items) {
  $('items').replaceChildren()
  for (const item of items) {
    const isSequence = item.type === 'Sequence'
    const node = element('button', 'item')
    const info = element('span', '')
    info.append(element('span', 'title', item.name), element('small', '', item.type))
    node.append(info)
    if (isSequence) node.classList.add('sequence')
    if (item.item === sequence?.id) node.classList.add('active')
    node.title = (isSequence ? 'Open ' : sequence ? 'Append ' : 'Create sequence from ') + item.name
    node.onclick = () => post('item', item.item)
    $('items').append(node)
  }
}

function showTimeline() {
  $('tracks').replaceChildren()
  $('markers').replaceChildren()
  if (!sequence) return
  const percentage = n => 100 * n / Math.max(1, sequence.frames) + '%'
  for (const marker of sequence.markers) {
    if (marker.frame > sequence.frames) continue
    const pin = element('button', 'pin')
    pin.style.left = percentage(marker.frame)
    pin.title = marker.name || 'Marker at frame ' + marker.frame
    pin.onclick = () => seek(marker.frame)
    $('markers').append(pin)
  }
  for (const track of sequence.tracks) {
    const row = element('div', 'row')
    const lane = element('div', 'lane')
    row.append(element('small', '', track.name), lane)
    for (const clip of track.clips) {
      const node = element('button', 'clip ' + track.type)
      node.append(element('span', '', clip.name))
      node.dataset.locked = String(track.locked)
      node.style.left = percentage(clip.startFrame)
      node.style.width = percentage(clip.endFrame - clip.startFrame)
      node.title = clip.name + ' · ' + clip.startFrame + '–' + clip.endFrame
      node.onclick = event => {
        document.querySelector('.selected')?.classList.remove('selected')
        node.classList.add('selected')
        selected = clip
        const rect = lane.getBoundingClientRect()
        const target = event.detail ? Math.floor((event.clientX - rect.left) / rect.width * sequence.frames) : clip.startFrame
        seek(Math.max(clip.startFrame, Math.min(clip.endFrame - 1, target)))
      }
      lane.append(node)
    }
    $('tracks').append(row)
  }
}

for (const kind of ['import', 'addSequence', 'marker', 'split', 'remove', 'export']) {
  $(kind).onclick = () => post(kind, selected?.clip)
}
$('play').onclick = play
$('stop').onclick = () => seek(frame)
document.addEventListener('keydown', event => {
  if (event.code !== 'Space' || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return
  if (event.target.closest('button:not(#play):not(#stop), input')) return
  event.preventDefault()
  if (playing) seek(frame)
  else play()
})
document.addEventListener('visibilitychange', () => {
  if (document.hidden && playing) seek(frame)
})
$('context').onclick = () => post('context')
$('prev').onclick = () => seek(frame - 1)
$('next').onclick = () => seek(frame + 1)
$('seek').oninput = event => seek(Number(event.target.value))

window.addEventListener('message', ({ data }) => {
  switch (data.kind) {
    case 'play':
      if (!playing || data.id !== generation || data.version !== version) return
      if (movie.hidden) showPart(data)
      else pending = data
      break
    case 'loading':
      stop()
      loading = true
      clearTimeout(timer)
      $('error').hidden = true
      controls()
      break
    case 'busy':
      busy = data.value
      if (busy) $('error').hidden = true
      controls()
      break
    case 'error':
      $('error').hidden = false
      $('error').textContent = data.text
      if (loading) {
        hint('Cannot read this project')
        $('status').textContent = ''
      }
      break
    case 'state':
      loading = false
      selected = null
      if (sequence?.id !== data.sequence?.id) frame = 0
      sequence = data.sequence
      version = data.version
      $('file').textContent = data.filename
      $('sequence').textContent = sequence?.name || 'No sequence'
      $('settings').textContent = sequence ? sequence.size + ' · ' + Number(sequence.fps.toFixed(3)) + ' fps' : ''
      showItems(data.items)
      showTimeline()
      seek(frame)
      break
    case 'seek':
      if (data.version === version) seek(data.frame)
      break
    case 'preview':
      if (playing || data.version !== version || data.frame !== frame || loading) return
      if (data.error) return hint(data.error)
      $('preview').src = 'data:image/png;base64,' + data.png
      $('preview').hidden = false
      $('hint').hidden = true
      break
  }
})
post('ready')
