'use strict'
const api = acquireVsCodeApi()
const $ = selector => document.querySelector(selector)
let state = {}
const send = (kind, text) => api.postMessage({ epoch: state.epoch, id: state.id, step: state.step, kind, text })
const input = $('textarea')
const settings = show => {
  $('#preferences').hidden = !show
  $('#assistants').hidden = show || !!state.setup
  $('#chat').hidden = show || !!state.setup
  $('#pairing').hidden = show || !state.setup
  $('#settings').setAttribute('aria-expanded', String(show))
  if (show) $('#back').focus()
  else if (state.project && !state.setup) input.focus()
}
$('#settings').onclick = () => settings($('#preferences').hidden)
$('#back').onclick = () => settings(false)
document.addEventListener('keydown', e => { if (e.key === 'Escape') settings(false) })
function updateSend() { $('#send').disabled = !!state.busy || !input.value.trim() }
function draft(value) {
  input.value = value
  send('draft', value)
  input.focus()
  updateSend()
}
function suggestion(text) {
  const button = document.createElement('button')
  button.className = 'suggestion'
  button.textContent = text
  button.onclick = () => draft(text)
  return button
}
for (const el of document.querySelectorAll('.suggestion')) el.onclick = () => draft(el.textContent)
for (const el of document.querySelectorAll('[data-act]')) el.onclick = () => {
  let action = el.dataset.act
  if (action === 'signIn' && state.managed) return settings(true)
  if (action !== 'revoke') settings(false)
  send(action, action === 'copyPrompt' ? state.setup.prompt : undefined)
}
input.oninput = () => { send('draft', input.value); updateSend() }
input.onkeydown = e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    if (!e.repeat) $('form').requestSubmit()
  }
}
$('form').onsubmit = e => {
  e.preventDefault()
  if (!state.busy && input.value.trim() && !$('#send').disabled) {
    $('#send').disabled = true
    send('send', input.value)
  }
}
function transcript(list) {
  const log = $('#messages')
  log.replaceChildren()
  const last = list.findLastIndex(m => m.role === 'edit' || m.role === 'notice')
  list.forEach(({ role, text, options }, i) => {
    const row = document.createElement('div')
    row.className = role
    if (role === 'assistant') {
      const by = document.createElement('b')
      by.textContent = 'Claquet'
      row.append(by)
    }
    if (role === 'context') {
      const details = document.createElement('details')
      const summary = document.createElement('summary')
      summary.textContent = 'Conversation from Claquet'
      details.append(summary, text)
      row.append(details)
    } else row.append(text)
    if (role === 'edit' && i === last && !state.busy) {
      const undo = document.createElement('button')
      undo.textContent = 'Undo'
      undo.onclick = () => send('undo')
      row.append(undo)
    }
    if (i === list.length - 1 && options) for (const option of options) row.append(suggestion(option))
    log.append(row)
  })
}
function assistants(data) {
  const panel = $('#assistants')
  panel.hidden = !!data.setup || !$('#preferences').hidden
  const approved = data.links.filter(link => link.approved).length
  $('#assistantStatus').textContent = approved ? approved + ' can edit' : data.links.length ? data.links.length + ' linked' : 'Connect a chat'
  const list = $('#linkedChats')
  list.replaceChildren()
  function row(name, status, action, style = '') {
    const button = document.createElement('button')
    button.className = style
    const label = document.createElement('span')
    label.textContent = name
    const next = document.createElement('small')
    next.textContent = status
    button.append(label, next)
    button.disabled = data.busy
    button.onclick = action
    list.append(button)
  }
  row('Claquet AI', !data.project ? 'Choose project' : !data.managed ? 'Sign in' : data.approved ? 'Can edit' : 'Ready',
    () => !data.project ? send('selectProject') : !data.managed ? send('signIn') : input.focus(),
    data.approved ? 'approved' : data.managed ? 'linked' : '')
  const clients = new Set([...data.clients, ...data.links.map(link => link.client)])
  for (const client of clients) {
    const matches = data.links.filter(link => link.client === client)
    if (!matches.length) row(client, 'Connect', () => send('setupClient', client))
    for (const link of matches) {
      const label = matches.length > 1 ? link.label : client
      row(label, link.access + ' ›', () => send('resume', link.label), link.approved ? 'approved' : 'linked')
    }
  }
  row('Other assistant', 'Set up', () => send('setupClient', 'Other MCP client'))
}

function pairing({ setup, project, owner }, changed) {
  const { client, linked, approved, ended, issue, canOpen } = setup
  const chat = client === 'Other MCP client' ? 'your assistant' : client
  const button = action => $('#pairing [data-act="' + action + '"]')
  $('#pairTitle').textContent = ended ? chat + ' disconnected' : approved ? chat + ' is connected'
    : linked ? chat + ' linked' : 'Connect ' + chat
  $('#pairStatus').textContent = ended ? 'Request a fresh code in ' + chat + ' to reconnect this window.'
    : !linked ? setup.description
      : !project ? 'Choose a video to give ' + chat + ' access. You can leave the standalone app closed.'
        : approved ? 'Continue in the same ' + chat + ' chat that gave you the code. Your changes appear on the ' + owner + ' timeline.'
          : 'Review access here. Then type your edits in the same ' + chat + ' chat that gave you the code.'
  for (const action of ['install', 'configure', 'retry']) button(action).hidden = !setup[action]
  button('install').textContent = setup.install || ''
  button('serverList').hidden = !setup.servers
  button('selectProject').hidden = !linked || !!project
  button('reviewAccess').hidden = !linked || !project || approved
  button('openChat').hidden = !canOpen || !linked
  button('openChat').textContent = 'Open ' + chat
  button('openChat').className = approved ? 'primary' : 'secondary'
  button('permissions').hidden = !linked
  $('#access').hidden = !linked || !project
  $('#access').textContent = approved ? setup.label + ' can edit ' + project + '.'
    : 'No access yet. Check that ' + project + ' in ' + owner + ' is the right video before allowing ' + chat + ' to read and edit it. Conversation sharing is optional.'
  $('#pairSteps').hidden = !setup.prompt
  $('#promptTitle').textContent = linked ? 'Check the video in ' + chat : 'Get a code in ' + chat
  $('#firstMessage').textContent = setup.prompt || ''
  button('copyPrompt').textContent = canOpen ? 'Copy and open ' + chat : 'Copy message'
  button('copyPrompt').className = linked ? 'secondary' : 'primary'
  $('#nextStep').textContent = linked
    ? 'Paste this message in ' + chat + ' to confirm the video and editor without making any changes.'
    : 'Paste the message in ' + chat + ' and send it. This asks for a code only. Return here using the striped Claquet icon.'
  $('#example').hidden = !setup.example
  $('#example').textContent = setup.example ? 'Try an edit in ' + chat + ' once you recognise the timeline. “' + setup.example + '”' : ''
  $('#codeStep').hidden = !!linked || !!issue
  button('link').textContent = 'Enter code from ' + chat
  $('#codeHint').textContent = 'The code expires in two minutes. If the chat cannot find Claquet Connect, check its tools and try again. You can skip browser sign-in and the desktop skill.'
  button('manual').hidden = !setup.manual
  if (changed) {
    $('#messagePreview').open = false
    $('#pairing').scrollTop = 0
    $('#pairTitle').focus()
  }
}

window.addEventListener('message', ({ data }) => {
  const changed = state.epoch !== data.epoch || state.id !== data.id
  const completed = state.busy && !data.busy
  const newText = changed || state.messages?.length !== data.messages?.length
  const setupChanged = state.step !== data.step || state.setup?.ended !== data.setup?.ended || state.setup?.approved !== data.setup?.approved
  state = data
  if (changed || setupChanged) settings(false)
  if (data.setup) pairing(data, setupChanged)
  $('#project').textContent = data.project || 'Choose project'
  $('.project').title = data.project ? 'Choose project · ' + data.project : 'Choose project'
  $('#owner').textContent = data.owner || ''
  $('#welcome').hidden = !!data.project
  $('#ideas').hidden = !data.project || !!data.messages?.length
  $('form').hidden = !data.project
  if (changed || data.busy || completed) input.value = data.draft || ''
  input.disabled = !!data.busy
  $('#send').hidden = !!data.busy
  $('#stop').hidden = !data.busy
  $('#progress').textContent = data.progress || ''
  $('#progress').hidden = !data.progress
  for (const el of document.querySelectorAll('.error')) {
    el.textContent = data.error || ''
    el.hidden = !data.error
  }
  $('.mode').textContent = data.managed ? 'Claquet AI' : 'Sign in to Claquet AI'
  $('.mode').title = data.managed ? 'Account and connections' : 'Compare a code in your browser'
  $('#hint').textContent = !data.project ? '' : data.managed ? 'Uses Claquet credit. Edits apply directly.' : 'Sign in to send. Your draft stays here.'
  $('#identity').textContent = data.label ? data.label + (data.managed ? ' · Claquet AI' : ' · Read only') : 'Signed out'
  $('#links').textContent = data.links.map(link => link.label + ' · ' + link.access).join('\n')
  assistants(data)
  if (data.messages?.length && newText) $('#assistants').open = false
  $('#version').textContent = 'Claquet Connect ' + data.version
  const unavailable = { signIn: data.managed, connect: !!data.label, disconnect: !data.label, revoke: !data.approved,
    detach: !data.project, history: !data.project, newChat: !data.project }
  for (const el of document.querySelectorAll('[data-act]')) {
    const action = el.dataset.act
    if (el.closest('.top')) el.hidden = !!data.setup
    if (el.closest('#preferences')) el.hidden = !!unavailable[action]
    el.disabled = (data.busy && !['stop', 'disconnect'].includes(action)) || (!data.project && ['history', 'newChat'].includes(action))
  }
  if (newText || completed) transcript(data.messages || [])
  if (newText || completed || data.progress) $('#scroll').scrollTop = $('#scroll').scrollHeight
  if (completed) input.focus()
  updateSend()
})
send('ready')
