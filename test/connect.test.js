'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { setTimeout: sleep } = require('node:timers/promises')
const { Connect, validate, tools } = require('../connect')
const { link, invite } = require('../link')
const { client } = require('./client.cjs')

const source = 'Author'
const recipient = 'Producer'
const note = { text: 'Keep the speaker’s original accent.\nAdd subtitles in Portuguese.' }
const prepare = hub => hub.invoke(source, 'claquet_handoff', note)
const receive = (hub, signal) => hub.invoke(recipient, 'claquet_context', {}, signal)
const approved = { prepare: async () => true, choose: () => 'handoff', release: async () => true }

test('both adapters share an allowlist and reject paths, unsafe text, extraneous fields and unbounded input', () => {
  for (const [name, input] of [
    ['file.read', {}], ['claquet_context', { path: '/private' }], ['claquet_context', []],
    ['claquet_handoff', { ...note, recipient }], ['claquet_handoff', { text: 'x'.repeat(6001) }],
    ['claquet_handoff', { text: 'secret\u0000hidden' }], ['claquet_brief', { brief: '\u202e' }],
    ['claquet_brief', { brief: 'a'.repeat(801) }], ['claquet_brief', {}]
  ]) assert.throws(() => validate(name, input))
})

test('declining a transfer, replacing a handoff, expiration and an account reset never release stale text', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const ui = { ...approved }
  const hub = new Connect(ui)
  ui.prepare = () => false
  assert.equal(await prepare(hub), undefined)
  assert.equal(hub.note, undefined)
  ui.prepare = approved.prepare
  await prepare(hub)
  ui.release = () => false
  assert.equal(await receive(hub), undefined)
  assert.equal(hub.note.text, note.text)
  await hub.invoke(source, 'claquet_handoff', { text: 'Revised' })
  assert.equal(hub.note.text, 'Revised')
  ui.release = () => { t.mock.timers.tick(600001); return true }
  assert.equal(await receive(hub), undefined)
  assert.equal(hub.note, undefined)
  await prepare(hub)
  ui.release = () => { hub.reset(); return true }
  assert.equal(await receive(hub), undefined)
  assert.equal(hub.note, undefined)
})

test('cancellation and overlapping requests cannot redirect a pending approval', async () => {
  const controller = new AbortController()
  const hub = new Connect({ ...approved, release: async (text, peer) => {
    assert.equal(peer, recipient)
    assert.equal(text, note.text)
    await assert.rejects(hub.invoke('Other', 'claquet_context', {}), /Finish/)
    controller.abort()
    return true
  } })
  await prepare(hub)
  assert.equal(await receive(hub, controller.signal), undefined)
  hub.reset()
})

test('only the exact approved content can be returned from a reader', async () => {
  const ui = { ...approved, choose: () => 'account', read: () => 'unapproved' }
  const hub = new Connect(ui)
  assert.equal(await receive(hub), undefined)
  ui.read = async (_, confirm) => { await confirm('original'); return 'changed' }
  assert.equal(await receive(hub), undefined)
  ui.read = async (_, confirm) => { await confirm('original'); return 'original' }
  assert.equal(await receive(hub), 'original')
})

test('expired or malformed invitation codes cannot open a link', async () => {
  const offer = await invite(assert.fail, 10)
  await sleep(50)
  await assert.rejects(link(offer.code, assert.fail, assert.fail))
  await assert.rejects(link('../invalid', assert.fail, assert.fail), /Invalid/)
})

if (process.platform === 'win32') test('a Windows invitation requires the matching local profile key and removes it on expiry', async t => {
  const fs = require('node:fs')
  const { createHash } = require('node:crypto')
  const offer = await invite(assert.fail)
  t.after(() => offer.dispose())
  const id = createHash('sha256').update(offer.code).digest('hex').slice(0, 32)
  const file = path.join(require('node:os').userInfo().homedir, 'AppData', 'Local', 'claquet-' + id + '.invite')
  assert.equal(fs.statSync(file).size, 32)
  fs.writeFileSync(file, Buffer.alloc(32))
  await assert.rejects(link(offer.code, assert.fail, assert.fail))
  offer.dispose()
  assert.equal(fs.existsSync(file), false)
})

if (process.env.CLAQUET_TEST_ELECTRON) test('Cline settings can launch the server and link through VS Code without standalone Node', async t => {
  const { checkedServer, clinePlan } = require('../registration')
  const script = process.env.CLAQUET_MCP || path.resolve(__dirname, '../mcp.js')
  const host = { platform: process.platform, execPath: process.env.CLAQUET_TEST_ELECTRON, versions: { electron: true } }
  const before = process.env.ELECTRON_RUN_AS_NODE
  const config = await checkedServer('Cline', { args: [script] }, __dirname, { host })
  const { insert } = clinePlan('{}', config)
  const entry = JSON.parse('{' + insert + '}').mcpServers['claquet-connect']
  assert.equal(entry.command, host.execPath)
  assert.deepEqual(entry.env, { ELECTRON_RUN_AS_NODE: '1' })
  assert.equal(process.env.ELECTRON_RUN_AS_NODE, before)
  const agent = await client(entry, __dirname)
  t.after(() => agent.close())
  assert.ok((await agent.list()).tools.some(tool => tool.name === 'claquet_connect'))
  const code = await agent.code()
  assert.equal((await agent.call('claquet_project')).isError, true)
  const channel = await link(code, () => 'fixture', () => {})
  t.after(() => channel.dispose())
  assert.match((await agent.call('claquet_connect')).content[0].text, /already linked/i)
})

test('pairing and retries disclose no video and never prompt for project access', async t => {
  const agent = await client(process.env.CLAQUET_MCP || path.resolve(__dirname, '../mcp.js'), __dirname)
  t.after(() => agent.close())
  let calls = 0
  const code = await agent.code()
  assert.equal((await agent.call('claquet_project')).isError, true)
  const channel = await link(code, () => { calls++; return 'private timeline' }, () => {})
  t.after(() => channel.dispose())
  const status = await agent.call('claquet_connect')
  assert.match(status.content[0].text, /already linked/i)
  assert.doesNotMatch(status.content[0].text, /private timeline|claquet_project/)
  assert.equal(calls, 0)
})

test('two real MCP clients in separate working directories exchange one reviewed note, with no project', async t => {
  const script = process.env.CLAQUET_MCP || path.resolve(__dirname, '../mcp.js')
  const writer = await client(script, __dirname)
  t.after(() => writer.close())
  const reader = await client(script, path.dirname(__dirname))
  t.after(() => reader.close())
  assert.deepEqual((await writer.list()).tools.map(t => t.name), ['claquet_connect', ...[...tools, ...require('../control').controls].map(t => t.name)])
  assert.equal((await writer.call('claquet_context')).isError, true)
  assert.equal((await reader.call('claquet_connect', { uid: 'x' })).isError, true)
  const ui = { ...approved, release: () => false }
  const hub = new Connect(ui)
  async function pair(agent, label) {
    const code = await agent.code()
    const peer = await link(code, (name, args, signal) => hub.invoke(label, name, args, signal), () => {})
    t.after(() => peer.dispose())
    await assert.rejects(link(code, assert.fail, assert.fail))
    return peer
  }
  await pair(writer, source)
  const target = await pair(reader, recipient)
  assert.equal((await writer.call('claquet_handoff', note)).isError, false)
  assert.equal(hub.note.peer, source)
  const denied = await reader.call('claquet_context')
  assert.equal(denied.isError, true)
  assert.doesNotMatch(denied.content[0].text, /accent/)
  ui.release = (_, peer) => peer === recipient
  assert.ok((await reader.call('claquet_context')).content[0].text.endsWith(note.text))
  assert.equal((await reader.call('claquet_context')).isError, true)
  ui.choose = () => { throw new Error('sensitive local data') }
  assert.doesNotMatch((await reader.call('claquet_context')).content[0].text, /sensitive/)
  target.dispose()
  await sleep(40)
  assert.match((await reader.call('claquet_context')).content[0].text, /claquet_connect/)
})
