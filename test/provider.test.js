'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createProvider } = require('../provider')

class Text { constructor(value) { this.value = value } }
class Call { constructor(callId, name, input) { Object.assign(this, { callId, name, input }) } }
class Result { constructor(callId, content) { Object.assign(this, { callId, content }) } }
const options = { requestInitiator: 'saoudrizwan.claude-dev', tools: [{ name: 'read_file', description: 'Read', inputSchema: { type: 'object' } }] }
const messages = [{ role: 2, content: [new Text('Cline instructions')] }, { role: 1, content: [new Text('Find a test.')] }]

function fixture() {
  const sent = [], reported = [], dialogs = []
  const vscode = {
    LanguageModelTextPart: Text, LanguageModelToolCallPart: Call, LanguageModelToolResultPart: Result,
    LanguageModelChatMessageRole: { User: 1, Assistant: 2 }, LanguageModelChatToolMode: { Auto: 1, Required: 2 },
    CancellationError: class extends Error {}, lm: { registerLanguageModelChatProvider() {} },
    window: { async showInformationMessage(title, { detail }, approve) { dialogs.push(detail); return approve } }
  }
  const session = {
    languageModelAvailable: true,
    async complete(input) {
      sent.push(input)
      return { output: { text: 'Looking.', calls: [{ id: 'a', name: 'read_file', arguments: '{"path":"test.js"}' }] } }
    }
  }
  const account = { managed: false, label: 'test@example.invalid', async assistant(signal) {
    return { ...session, check() { signal.throwIfAborted() } }
  } }
  const provider = createProvider(vscode, account, () => { account.managed = true })
  const token = { onCancellationRequested(fn) { this.cancel = fn; return { dispose() {} } } }
  const send = (history = messages, config = options) => provider.provideLanguageModelChatResponse(
    { id: 'claquet' }, history, config, { report: part => reported.push(part) }, token)
  return { account, provider, sent, reported, dialogs, vscode, send, session, token }
}

test('one discoverable model, including silent discovery, with no sign-in, charge or MCP requirement', async () => {
  const f = fixture()
  const { languageModelChatProviders, commands } = require('../package.json').contributes
  assert.equal(languageModelChatProviders.length, 1)
  assert.equal(languageModelChatProviders[0].vendor, 'claquet')
  assert.ok(commands.some(c => c.command === languageModelChatProviders[0].managementCommand))
  const models = await f.provider.provideLanguageModelChatInformation({ silent: true })
  assert.deepEqual(models.map(m => m.id), ['claquet'])
  assert.equal(models[0].capabilities.toolCalling, true)
  assert.ok(await f.provider.provideTokenCount(models[0], messages[0]) > 0)
  for (const requestInitiator of [undefined, 'core', 'another.extension']) {
    await assert.rejects(f.send(messages, { ...options, requestInitiator }), /requires a request from Cline/)
  }
  assert.equal(f.account.managed, false)
  assert.deepEqual(f.sent, [])
  assert.deepEqual(f.dialogs, [])
})

test('Cline gets text and tool calls, and sends the results back in the correct order', async () => {
  const f = fixture()
  await f.send()
  assert.deepEqual(f.reported, [new Text('Looking.'), new Call('a', 'read_file', { path: 'test.js' })])
  assert.match(f.dialogs[0], /credit.*\$0/)
  await f.send([...messages, { role: 2, content: [...f.reported] },
    { role: 1, content: [new Result('a', [new Text('sample')]), new Text('Continue')] }])
  assert.equal(f.dialogs.length, 1)
  assert.notEqual(f.sent[0].requestId, f.sent[1].requestId)
  assert.deepEqual(f.sent[1].messages, [
    { role: 'system', content: 'Cline instructions' }, { role: 'user', content: 'Find a test.' },
    { role: 'assistant', content: 'Looking.', calls: [{ id: 'a', name: 'read_file', arguments: '{"path":"test.js"}' }] },
    { role: 'tool', id: 'a', content: 'sample' }, { role: 'user', content: 'Continue' }
  ])
  assert.deepEqual(f.sent[0].tools, options.tools)
  await f.provider.manage()
  f.vscode.window.showInformationMessage = async () => undefined
  await assert.rejects(f.send(), f.vscode.CancellationError)
  assert.equal(f.sent.length, 2)
})

test('no paid dispatch after cancellation, decline, workspace reset, unsupported media or old service', async () => {
  for (const event of ['cancel', 'decline', 'reset', 'media', 'unsupported']) {
    const f = fixture()
    if (event === 'unsupported') f.session.languageModelAvailable = false
    f.vscode.window.showInformationMessage = async (_, __, approve) => {
      if (event === 'cancel') f.token.cancel()
      if (event === 'reset') f.provider.reset()
      if (event !== 'decline') return approve
    }
    await assert.rejects(f.send(event === 'media' ? [{ role: 1, content: [{ data: 'image' }] }] : messages))
    assert.deepEqual(f.sent, [])
  }
})

test('stop access or cancellation during a request discards its response', async () => {
  for (const event of ['stop', 'cancel']) {
    const f = fixture()
    f.session.complete = async () => {
      if (event === 'cancel') f.token.cancel()
      else await f.provider.manage()
      return { output: { text: 'Late', calls: [] } }
    }
    await assert.rejects(f.send(), f.vscode.CancellationError)
    assert.deepEqual(f.reported, [])
  }
})
