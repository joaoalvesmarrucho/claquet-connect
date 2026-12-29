'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { resolveProgram, checkNode, registerCodex, clinePlan, clineSettings } = require('../registration')
const config = { command: '/one path/node', args: ['/second path/mcp.cjs'] }

test('Cline 4 uses the effective user file even if a legacy VS Code file is present', () => {
  const profile = path.resolve('profile')
  const home = path.resolve('home')
  const filename = 'cline_mcp_settings.json'
  const resolve = env => clineSettings('4.1.30', profile, home, env)
  assert.deepEqual(clineSettings('3.34.0', profile, home, {}), {
    root: profile, shared: false, file: path.join(profile, 'saoudrizwan.claude-dev', 'settings', filename)
  })
  assert.deepEqual(resolve({}), { root: home, shared: true, file: path.join(home, '.cline/data/settings', filename) })
  const env = { CLINE_DIR: path.join(home, 'Cline dir') }
  assert.equal(resolve(env).file, path.join(env.CLINE_DIR, 'data/settings', filename))
  env.CLINE_DATA_DIR = path.join(home, 'data')
  assert.equal(resolve(env).file, path.join(env.CLINE_DATA_DIR, 'settings', filename))
  env.CLINE_MCP_SETTINGS_PATH = path.join(home, 'custom', filename)
  assert.equal(resolve(env).file, env.CLINE_MCP_SETTINGS_PATH)
  assert.equal(resolve({ CLINE_MCP_SETTINGS_PATH: 'relative/' + filename }), undefined)
  assert.equal(resolve({ CLINE_MCP_SETTINGS_PATH: path.join(home, 'other.json') }), undefined)
  assert.equal(clineSettings('unknown', profile, home, {}), undefined)
})

test('Cline registration inserts only the new entry, including on Windows', () => {
  const win = { command: 'C:\\Program Files\\nodejs\\node.exe', args: ['C:\\User Name\\private\\mcp.cjs'] }
  for (const text of ['{}', '{ "mcpServers": {} }', '{"other":1}', '{\r\n\t"mcpServers": {\r\n\t}\r\n}',
    '{"mcpServers":{"audio":{"env":{"TOKEN":"unchanged"},"limit":9007199254740993}}}']) {
    const plan = clinePlan(text, win)
    assert.equal(plan.status, 'add')
    const out = text.slice(0, plan.offset) + plan.insert + text.slice(plan.offset)
    const expected = JSON.parse(text)
    expected.mcpServers ||= {}
    expected.mcpServers['claquet-connect'] = win
    assert.deepEqual(JSON.parse(out), expected)
    if (text.includes('limit')) assert.match(out, /9007199254740993/)
    if (text.includes('\r')) assert.doesNotMatch(out, /(?<!\r)\n/)
    assert.deepEqual(clinePlan(out, win), { status: 'ready' })
  }
})

test('Cline never replaces a different or disabled server or rewrites ambiguous settings', () => {
  const inspect = entry => clinePlan(JSON.stringify({ mcpServers: { 'claquet-connect': entry } }), config)
  assert.deepEqual(inspect({ ...config, disabled: true }), { status: 'disabled' })
  assert.deepEqual(inspect({ transport: { type: 'stdio', ...config } }), { status: 'ready' })
  assert.deepEqual(inspect({ transport: { type: 'stdio', ...config }, disabled: true }), { status: 'disabled' })
  assert.deepEqual(inspect({ ...config, transport: { type: 'sse', url: 'https://example.test' } }), { status: 'different' })
  assert.deepEqual(inspect({ ...config, args: ['another launcher'] }), { status: 'different' })
  assert.deepEqual(inspect(null), { status: 'different' })
  for (const text of ['[]', 'null', '{"mcpServers": []}', '{/* comment */}', '{"mcpServers":{},"mcpServers":{}}',
    '{"other":{"mcpServers":{}}}', '{"mcp\\u0053ervers":{}}']) {
    assert.deepEqual(clinePlan(text, config), { status: 'manual' })
  }
})
const current = { name: 'claquet-connect', enabled: true, transport: { type: 'stdio', ...config } }
const missing = () => Object.assign(new Error('missing'), { code: 1, stderr: "Error: No MCP server named 'claquet-connect' found.\n" })

test('VS Code can use a bundled Codex executable and an absolute Node without shell aliases', async () => {
  const root = path.resolve('test client')
  for (const [platform, expected] of [['darwin', 'macos-aarch64/codex'], ['win32', 'windows-x86_64/codex.exe']]) {
    const file = path.join(root, 'bin', expected)
    const result = await resolveProgram('codex', { extensionRoot: root, env: { PATH: '' }, platform,
      arch: platform === 'darwin' ? 'arm64' : 'x64', available: async item => item === file })
    assert.equal(result, file)
  }
  const opts = { env: { PATH: ['.', 'relative', root].join(path.delimiter) }, available: async () => true }
  assert.equal(await resolveProgram('codex', opts), path.join(root, process.platform === 'win32' ? 'codex.exe' : 'codex'))
  assert.equal(await resolveProgram('codex', { ...opts, inWorkspace: () => true }), undefined)
  if (process.platform !== 'win32') {
    assert.equal(await resolveProgram('node', { env: { PATH: '' }, available: async p => p === '/opt/homebrew/bin/node' }), '/opt/homebrew/bin/node')
  }
  await assert.rejects(checkNode(undefined, root), /Node.js 22/)
})

test('Codex registration preserves spaces, verifies the result, and is idempotent', async () => {
  let added = false
  const actions = []
  const run = async args => {
    actions.push(args[1])
    if (args[1] === 'add') {
      assert.deepEqual(args, ['mcp', 'add', current.name, '--', config.command, ...config.args])
      added = true
    } else if (added) return JSON.stringify(current)
    else throw missing()
  }
  assert.equal(await registerCodex(run, config), 'added')
  assert.equal(await registerCodex(run, config), 'ready')
  assert.deepEqual(actions, ['get', 'add', 'get', 'get'])
})

test('existing Codex settings, disabled servers and failed reads are never overwritten', async () => {
  const read = value => async args => {
    assert.equal(args[1], 'get')
    return JSON.stringify(value)
  }
  assert.equal(await registerCodex(read({ ...current, enabled: false }), config), 'disabled')
  assert.equal(await registerCodex(read({ ...current, transport: { type: 'http' } }), config), 'different')
  const seen = []
  for (const reason of [{ code: 'ENOENT' }, { code: 'EACCES' }, { killed: true }, { code: 1, stderr: 'secret' }]) {
    await assert.rejects(registerCodex(async args => { seen.push(args[1]); throw reason }, config),
      error => !/secret/.test(error.message) && /Codex/.test(error.message))
  }
  assert.deepEqual(seen, ['get', 'get', 'get', 'get'])
  await assert.rejects(registerCodex(async args => { if (args[1] === 'get') throw missing() }, config), /did not confirm/)
})
