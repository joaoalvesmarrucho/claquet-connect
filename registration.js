'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { execFile } = require('node:child_process')
const execute = require('node:util').promisify(execFile)

const name = 'claquet-connect'

// A GUI extension host can have a much shorter PATH than a login shell.
// Ask VS Code for the installed extension directory. Never scan user profiles
// or launch a CLI from a project setting or relative PATH entry.
function codexDirs(root, platform, arch, paths) {
  if (!root || !paths.isAbsolute(root)) return []
  const cpu = { arm64: 'aarch64', x64: 'x86_64' }[arch]
  const system = { darwin: 'macos', win32: 'windows' }[platform]
  if (!system || !cpu) return []
  return [paths.join(root, 'bin', system + '-' + cpu), paths.join(root, 'bin', platform + '-' + arch)]
}

async function resolveProgram(program, { extensionRoot, inWorkspace, env = process.env, platform = process.platform,
  arch = process.arch, available = executable } = {}) {
  const win = platform === 'win32'
  const paths = win ? path.win32 : path.posix
  const programFiles = env.ProgramFiles || env.PROGRAMFILES
  const extra = program === 'codex' ? codexDirs(extensionRoot, platform, arch, paths)
    : win ? (programFiles ? [paths.join(programFiles, 'nodejs')] : [])
      : ['/opt/homebrew/bin', '/usr/local/bin']
  const dirs = (env.PATH || (win && env.Path) || '').split(paths.delimiter)
  if (program === 'codex') dirs.unshift(...extra)
  else dirs.push(...extra)
  for (const dir of new Set(dirs)) {
    if (!paths.isAbsolute(dir)) continue
    const file = paths.join(dir, program + (win ? '.exe' : ''))
    if (inWorkspace?.(file) || !await available(file)) continue
    return file
  }
}

async function executable(file) {
  try {
    await fs.access(file, fs.constants.X_OK)
    return (await fs.stat(file)).isFile()
  } catch { return false }
}

function runner(binary, cwd, env) {
  return async args => (await execute(binary, args, {
    cwd, windowsHide: true, timeout: 15000, maxBuffer: 256 * 1024, env: env && { ...process.env, ...env }
  })).stdout
}

async function checkNode(command, cwd, env) {
  if (!command) throw new Error('VS Code could not find Node.js. Install Node.js 22 or later, then restart VS Code.')
  let output
  try {
    // Make the desktop host prove it is executing Node code. An Electron
    // version alone does not tell us whether Node mode is enabled.
    output = await runner(command, cwd, env)(env ? ['--print', 'process.version'] : ['--version'])
  } catch {
    throw new Error('VS Code could not run Node.js. Check the installation and restart VS Code.')
  }
  if (!(Number(/^v(\d+)\./.exec(output)?.[1]) >= 22)) {
    throw new Error('This Node.js version is too old for Claquet Connect. Update to Node.js 22 or later and restart VS Code.')
  }
}

// Cline launches the server itself. Persist only the switch it needs, never
// the extension host's environment. Probe the exact executable before setup.
async function bundledCline(args, cwd, { inWorkspace, host = process, probe = checkNode } = {}) {
  const { execPath, versions, platform } = host
  const paths = platform === 'win32' ? path.win32 : path.posix
  if (!versions.electron || !paths.isAbsolute(execPath) || inWorkspace?.(execPath)) return
  const env = { ELECTRON_RUN_AS_NODE: '1' }
  try {
    await probe(execPath, cwd, env)
    return { command: execPath, args, env }
  } catch { return undefined }
}

async function checkedServer(client, config, cwd, options = {}) {
  try {
    await (options.probe || checkNode)(config.command, cwd)
    return config
  } catch (error) {
    if (client !== 'Cline') throw error
  }
  const bundled = await bundledCline(config.args, cwd, options)
  if (bundled) return bundled
  throw Object.assign(new Error('Cline needs Node.js 22 or later to run Claquet tools. Update VS Code or install Node.js LTS, then quit and reopen VS Code.'), { code: 'NO_CLINE_RUNTIME' })
}

// Never echo CLI streams. They can contain private config values. Only a
// definite missing entry permits a write. Re-read the result before success.
async function registerCodex(run, config) {
  const read = async () => {
    let output
    try { output = await run(['mcp', 'get', name, '--json']) } catch (error) {
      if (error.code === 1 && /^(?:Error: )?No MCP server named ['"]claquet-connect['"] found\.?$/m.test(error.stderr || '')) return
      throw error
    }
    const current = JSON.parse(output)
    if (current.name !== name || !current.transport) throw new Error('Unexpected config')
    const { type, command, args } = current.transport
    if (current.enabled === false) return 'disabled'
    return type === 'stdio' && command === config.command && Array.isArray(args) &&
      args.length === 1 && args[0] === config.args[0] ? 'ready' : 'different'
  }
  let stage = 'read'
  try {
    const status = await read()
    if (status) return status
    stage = 'add'
    await run(['mcp', 'add', name, '--', config.command, ...config.args])
    stage = 'verify'
    if (await read() === 'ready') return 'added'
  } catch (error) {
    if (error.killed || error.code === 'ETIMEDOUT') throw new Error('Codex timed out. Check its MCP settings before retrying.')
    if (error.code === 'EACCES' || error.code === 'EPERM') throw new Error('VS Code lacks permission to run the Codex CLI. Check the Codex installation.')
    if (error.code === 'ENOENT') throw new Error('The Codex CLI could not start. Reopen VS Code after installing Codex.')
    if (stage === 'read') throw new Error('Could not read the Claquet entry in Codex. Check Codex settings or update Codex. No settings were changed.')
    if (stage === 'add') throw new Error('Codex could not add Claquet. Check that Codex can write its user settings.')
  }
  throw new Error('Codex did not confirm the new entry. Check its MCP settings before retrying.')
}

// Cline 4 imports the old profile settings once. Writing there afterwards
// leaves the live chat without the server even though a readback succeeds.
function clineSettings(version, profile, home, env = process.env) {
  const filename = 'cline_mcp_settings.json'
  if (/^[0-3]\./.test(version)) {
    return { root: profile, file: path.join(profile, 'saoudrizwan.claude-dev', 'settings', filename), shared: false }
  }
  if (!/^4\./.test(version)) return
  const override = env.CLINE_MCP_SETTINGS_PATH?.trim()
  const base = env.CLINE_DIR?.trim() || path.join(home, '.cline')
  const data = env.CLINE_DATA_DIR?.trim() || path.join(base, 'data')
  const file = override || path.join(data, 'settings', filename)
  if (!path.isAbsolute(file) || path.basename(file) !== filename || file !== path.normalize(file)) return
  const root = override ? path.dirname(file) : env.CLINE_DATA_DIR?.trim() || env.CLINE_DIR?.trim() || home
  return { root, file, shared: true }
}

// Only insert a missing entry. Preserve the bytes of other entries, including
// credentials and numeric values. Ambiguous formats go to manual setup.
function clinePlan(text, config) {
  const object = value => value && typeof value === 'object' && !Array.isArray(value)
  let settings
  try { settings = JSON.parse(text) } catch { return { status: 'manual' } }
  if (!object(settings) || ('mcpServers' in settings && !object(settings.mcpServers))) return { status: 'manual' }
  const servers = settings.mcpServers
  if (servers && Object.hasOwn(servers, name)) {
    const entry = servers[name]
    if (entry?.disabled === true) return { status: 'disabled' }
    const transport = object(entry) && 'transport' in entry ? entry.transport : entry
    const ready = transport?.command === config.command && Array.isArray(transport.args) &&
      transport.args.length === 1 && transport.args[0] === config.args[0] &&
      (!transport.type || transport.type === 'stdio') && !transport.url && !entry.url &&
      (!config.env || transport.env?.ELECTRON_RUN_AS_NODE === config.env.ELECTRON_RUN_AS_NODE)
    return { status: ready ? 'ready' : 'different' }
  }
  // An escaped or repeated server key could make the insertion ambiguous.
  const keys = text.match(/"(?:[^"\\]|\\.)*"(?=\s*:)/g) || []
  if (keys.some(key => key.includes('\\')) ||
      keys.filter(key => key === '"mcpServers"').length !== Number(!!servers)) return { status: 'manual' }
  const start = servers ? /"mcpServers"\s*:\s*\{/.exec(text) : /\{/.exec(text)
  if (!start) return { status: 'manual' }
  const offset = start.index + start[0].length
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const unit = text.match(/\n([ \t]+)"/)?.[1] || '  '
  const pad = servers ? unit.repeat(2) : unit
  const value = servers ? { [name]: config } : { mcpServers: { [name]: config } }
  const entry = JSON.stringify(value, null, unit).split('\n').slice(1, -1)
    .map(line => (servers ? unit : '') + line).join(eol)
  const insert = eol + entry + (Object.keys(servers || settings).length ? ',' : '') +
    (text.slice(offset).trimStart().startsWith('}') && !/^\s*\n/.test(text.slice(offset)) ? eol + pad.slice(unit.length) : '')
  return { status: 'add', offset, insert }
}

module.exports = { resolveProgram, runner, checkNode, checkedServer, bundledCline, registerCodex, clinePlan, clineSettings }
