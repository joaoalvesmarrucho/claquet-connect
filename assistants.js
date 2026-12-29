'use strict'

const vscode = require('vscode')
const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { resolveProgram, runner, checkedServer, bundledCline, registerCodex, clinePlan, clineSettings } = require('./registration')
const firstMessage = 'For Claquet Connect in VS Code, call only the claquet_connect tool on the claquet-connect MCP server. Show me the one-time code and stop. If already linked or unavailable, tell me and stop. Do not inspect a video or use the desktop skill, terminal, browser or files. Wait for my next message.'
const checkMessage = 'Use only Claquet Connect MCP in this chat. Call claquet_project to tell me which video and editor are selected, then claquet_inspect to describe the timeline. Leave it unchanged. If unavailable, denied or no video is selected, tell me and stop. Never use the desktop skill, shell or files.'
const editMessage = 'Using only Claquet Connect, add a marker named “Opening” at the start of the selected timeline. Verify the marker. If unavailable, stop.'
const clineId = 'saoudrizwan.claude-dev'
const chatCommands = new Map([
  ['Codex', 'chatgpt.openSidebar'],
  ['GitHub Copilot', 'workbench.action.chat.open'],
  ['Cline', 'claude-dev.SidebarProvider.focus']
])
async function openChat(client) {
  const command = chatCommands.get(client)
  if (!command) return
  try {
    await vscode.commands.executeCommand(command)
  } catch {
    vscode.window.showInformationMessage('Open ' + client + ' from its icon in VS Code, then return to the same chat.')
  }
}

async function launcher(context) {
  const dir = context.globalStorageUri.fsPath
  const bundle = context.asAbsolutePath('mcp.cjs')
  const file = path.join(dir, 'mcp.cjs')
  await fs.mkdir(dir, { recursive: true, mode: 0o700 })
  const tmp = file + '.' + randomUUID()
  try {
    await fs.copyFile(bundle, tmp, fs.constants.COPYFILE_EXCL)
    await fs.rename(tmp, file)
  } finally { await fs.unlink(tmp).catch(() => {}) }
  return file
}

// Only touch the active, installed Cline version's own settings. Never show
// the contents of other server entries or browse the video folder.
async function registerCline(location, config, inWorkspace) {
  if (!location || inWorkspace(location.file)) return 'manual'
  const { root, file, shared } = location
  const uri = vscode.Uri.file(file)
  const opened = () => vscode.workspace.textDocuments.find(doc => doc.uri.fsPath === file)
  const safeParent = async () => {
    const parent = await fs.realpath(path.dirname(file))
    return parent === path.join(await fs.realpath(root), path.relative(root, path.dirname(file))) &&
      !inWorkspace(path.join(parent, path.basename(file)))
  }
  const safe = async () => {
    const stat = await fs.lstat(file)
    return stat.isFile() && stat.nlink === 1 && stat.size <= 1024 * 1024 && await safeParent()
  }
  const confirm = async () => {
    const allow = 'Add to Cline'
    const scope = shared ? 'Cline’s shared user settings' : 'this VS Code profile'
    return allow === await vscode.window.showInformationMessage('Add Claquet tools to Cline?', {
      modal: true, detail: 'Save one new entry in ' + scope + '. You will approve video access separately.\n\n' +
        file + '\n\n' + JSON.stringify({ 'claquet-connect': config }, null, 2)
    }, allow)
  }
  try {
    // A fresh Cline install can have a settings directory but no MCP file.
    // Never create a legacy file or replace a file Cline created during review.
    const exists = await fs.lstat(file).catch(error => {
      if (error.code !== 'ENOENT' || !shared) throw error
    })
    if (!exists) {
      if (!await safeParent()) return 'manual'
      if (!await confirm()) return 'cancelled'
      if (!await safeParent() || opened()) return 'changed'
      const initial = JSON.stringify({ mcpServers: { 'claquet-connect': config } }, null, 2) + '\n'
      await fs.writeFile(file, initial, { flag: 'wx', mode: 0o600 })
      return await safe() && await fs.readFile(file, 'utf8') === initial ? 'added' : 'changed'
    }
    if (!await safe()) return 'manual'
    // Cline can rewrite the file while a VS Code document is still cached.
    // Read the saved settings on every retry before deciding what to offer.
    if (opened()?.isDirty) return 'changed'
    const text = await fs.readFile(file, 'utf8')
    const { status, offset, insert } = clinePlan(text, config)
    // Installing standalone Node later must not invalidate a working VS Code
    // entry. Only probe our own executable, never a command from settings.
    if (status === 'different' && !config.env) {
      const bundled = await bundledCline(config.args, path.dirname(config.args[0]), { inWorkspace })
      if (bundled && clinePlan(text, bundled).status === 'ready') return 'ready'
    }
    if (status !== 'add') return status
    if (!await confirm()) return 'cancelled'
    if (!await safe() || await fs.readFile(file, 'utf8') !== text) return 'changed'
    const doc = await vscode.workspace.openTextDocument(uri)
    if (doc.isClosed || doc.isDirty || doc.getText() !== text) return 'changed'
    const edit = new vscode.WorkspaceEdit()
    edit.insert(uri, doc.positionAt(offset), insert)
    const expected = text.slice(0, offset) + insert + text.slice(offset)
    if (!await vscode.workspace.applyEdit(edit) || doc.getText() !== expected ||
        (doc.isDirty && !await doc.save())) return 'changed'
    return clinePlan(await fs.readFile(file, 'utf8'), config).status === 'ready' ? 'added' : 'changed'
  } catch (error) {
    if (error.code === 'EEXIST') return 'changed'
    return error.code === 'ENOENT' ? 'missing' : 'manual'
  }
}

function assistants(context, review, showSetup, peers) {
  const inWorkspace = file => !!vscode.workspace.getWorkspaceFolder(vscode.Uri.file(file))
  const provider = vscode.lm?.registerMcpServerDefinitionProvider && vscode.McpStdioServerDefinition
  // Refresh the stable launcher on activation, including after an upgrade.
  const ready = launcher(context).then(file => ({ file }), error => ({ error }))
  const server = async () => {
    const { file, error } = await ready
    if (error) throw new Error('Install the packaged Claquet extension to set up a local assistant.')
    return { command: await resolveProgram('node', { inWorkspace }), args: [file] }
  }
  if (provider) context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider('claquet.connect', {
    async provideMcpServerDefinitions() {
      const { command, args } = await server()
      if (!command) return []
      return [new vscode.McpStdioServerDefinition('Claquet Connect', command, args, {}, context.extension.packageJSON.version)]
    }
  }))
  const clients = [...chatCommands.keys(), 'Other MCP client']
  return async function setup(selected) {
    const client = selected ?? await vscode.window.showQuickPick(clients, {
      title: 'Set up assistant', placeHolder: 'Choose the chat you already use'
    })
    if (!clients.includes(client)) return
    const linked = [...peers.values()].find(peer => peer.client === client)
    if (linked) return showSetup({ client, peer: linked })
    const cwd = context.globalStorageUri.fsPath
    let config
    try {
      config = await checkedServer(client, await server(), cwd, { inWorkspace })
    } catch (error) {
      if (error.code === 'NO_CLINE_RUNTIME') return showSetup({
        client, issue: true, description: error.message, retry: () => setup(client),
        installLabel: 'Get Node.js LTS',
        install: () => vscode.env.openExternal(vscode.Uri.parse('https://nodejs.org/en/download'))
      })
      return showSetup({ client, issue: true, description: error.message, retry: () => setup(client) })
    }
    const copilot = client === 'GitHub Copilot'
    const codex = client === 'Codex'
    const fragment = codex
      ? '[mcp_servers.claquet-connect]\ncommand = ' + JSON.stringify(config.command) + '\nargs = ' + JSON.stringify(config.args)
      : JSON.stringify({ [copilot ? 'servers' : 'mcpServers']: { 'claquet-connect': config } }, null, 2)
    const instructions = {
      Codex: 'In Codex settings open config.toml. Add this section once, or review your existing claquet-connect section. Restart Codex.',
      'GitHub Copilot': 'Run MCP: Open User Configuration. Merge the server below into servers, then start Claquet Connect.',
      Cline: 'In Cline open MCP Servers, then Configure MCP Servers. Merge the claquet-connect entry into mcpServers and save.',
      'Other MCP client': 'Add this local stdio server in your assistant’s private settings. Preserve your other servers.'
    }
    const manual = () => review([client + ' · Claquet Connect', instructions[client], fragment,
      'Send this in your assistant chat', firstMessage,
      'Return to the Claquet sidebar and enter the code within two minutes. Then send this in the same assistant chat', checkMessage,
      'Check the project before allowing edits. Keep typing in that chat. For example, “' + editMessage + '”'].join('\n\n'), 'Assistant setup.txt')
    if (copilot && provider) {
      return showSetup({ client, manual, servers: true,
        description: 'Open the server list, select Claquet Connect and choose Start. Review the trust prompt. In Copilot Chat, enable Claquet tools in Agent mode.' })
    }
    if (codex) {
      const ext = vscode.extensions.getExtension('openai.chatgpt')
      const binary = await resolveProgram('codex', { extensionRoot: ext?.extensionPath, inWorkspace })
      if (!binary) return showSetup({ client, manual, issue: true,
        description: 'VS Code could not find Codex. Install or update the OpenAI Codex extension, then reload VS Code. You can also add Claquet manually.' })
      const add = 'Register with Codex'
      const custom = 'Manual setup'
      const choice = await vscode.window.showInformationMessage('Use Claquet in Codex?', {
        modal: true, detail: 'Check your Codex user settings and add Claquet if missing. This makes the tools available across Codex. You choose when to link a window and approve access to a video. Existing entries stay intact.\n\n' + binary + '\n' + config.command + '\n' + config.args[0]
      }, add, custom)
      if (choice === custom) return manual()
      if (choice !== add) return
      let status
      try {
        status = await registerCodex(runner(binary, cwd), config)
      } catch (error) {
        return showSetup({ client, manual, issue: true, description: error.message })
      }
      const description = {
        added: 'Claquet is registered. Start a new Codex chat. If the tools are missing, save your work and reload the VS Code window.',
        ready: 'Codex already has the Claquet tools configured. Use a new chat if they are missing from your current chat.',
        disabled: 'The Claquet entry is disabled in Codex. Enable it in Codex MCP settings, then try again.',
        different: 'Codex has a different claquet-connect entry. We left it unchanged. Review it against the manual settings.'
      }[status]
      return showSetup({ client, manual, issue: status === 'disabled' || status === 'different', description })
    }
    if (client === 'Cline') {
      const check = async () => {
        const cline = vscode.extensions.getExtension(clineId)
        if (!cline) return showSetup({ client, manual, issue: true, retry: check,
          installLabel: 'Find Cline in Extensions',
          install: () => vscode.commands.executeCommand('extension.open', clineId),
          description: 'Install or enable Cline in this VS Code profile, then try again.' })
        const location = clineSettings(cline.packageJSON.version, path.dirname(cwd), require('node:os').homedir())
        const status = await registerCline(location, config, inWorkspace)
        const description = {
          added: 'Claquet tools added. Open Cline and allow it to start the server if asked.' +
            (config.env ? ' Cline will use the Node.js included with VS Code.' : ''),
          ready: 'Cline already has the server entry. If the chat cannot return a code, check that claquet-connect is enabled in Cline.',
          disabled: 'Enable claquet-connect in Cline’s MCP Servers, then try again.',
          different: 'Cline has a different claquet-connect entry. We left it unchanged. Compare it with Manual setup.',
          missing: 'In Cline, open MCP Servers → Configure → Configure MCP Servers to initialize your settings. Return here and try again.',
          changed: 'Cline settings changed or could not be saved. Check for unsaved changes in Cline and try again.',
          cancelled: 'Setup cancelled. You can try again when ready.',
          manual: 'Could not safely add the tools. Use Manual setup to review the entry in Cline.'
        }[status]
        const issue = !['ready', 'added'].includes(status)
        return showSetup({ client, manual, description, issue, retry: issue && check,
          configure: async () => {
            await openChat(client)
            await vscode.commands.executeCommand('cline.mcpButtonClicked').catch(() => {
              vscode.window.showInformationMessage('Click MCP Servers at the top of Cline.')
            })
          } })
      }
      return check()
    }
    return showSetup({ client, manual, description: 'Use Manual setup to add the Claquet tools, then request the code in your assistant chat.' })
  }
}

module.exports = { assistants, firstMessage, checkMessage, editMessage, chatCommands, openChat }
