'use strict'

const { randomUUID } = require('node:crypto')
const model = {
  id: 'claquet', name: 'Claquet', family: 'Claquet', version: '1',
  maxInputTokens: 128000, maxOutputTokens: 8192,
  detail: 'For Cline · Uses Claquet credit',
  capabilities: { imageInput: false, toolCalling: true }
}

function requestFor(vscode, messages, options) {
  const history = []
  const text = part => {
    if (!(part instanceof vscode.LanguageModelTextPart)) throw new Error('Claquet for Cline supports text and tool calls only.')
    return part.value
  }
  for (const message of messages) {
    const assistant = message.role === vscode.LanguageModelChatMessageRole.Assistant
    const calls = []
    let content = ''
    for (const part of message.content) {
      if (assistant && part instanceof vscode.LanguageModelToolCallPart) {
        calls.push({ id: part.callId, name: part.name, arguments: JSON.stringify(part.input) })
      } else if (!assistant && part instanceof vscode.LanguageModelToolResultPart) {
        history.push({ role: 'tool', id: part.callId, content: part.content.map(text).join('\n') })
      } else {
        content += text(part)
      }
    }
    // Cline passes its system instructions as the leading assistant message.
    if (content || calls.length) history.push({
      role: !assistant ? 'user' : !history.length && !calls.length ? 'system' : 'assistant',
      content, ...(calls.length && { calls })
    })
  }
  const tools = (options.tools || []).map(({ name, description, inputSchema }) => ({
    name, description: description || '', inputSchema: inputSchema || { type: 'object', properties: {} }
  }))
  const input = { requestId: randomUUID(), messages: history, tools, required: options.toolMode === vscode.LanguageModelChatToolMode.Required }
  if (Buffer.byteLength(JSON.stringify(input)) > 1024 * 1024) throw new Error('The Cline conversation exceeds 1 MiB. Start a shorter task.')
  return input
}

function createProvider(vscode, account, connect) {
  let grant, approving
  let generation = 0
  function reset() {
    generation++
    grant?.abort()
    grant = undefined
  }
  async function enable(signal) {
    if (approving) throw new Error('Finish approving the Claquet model in VS Code first.')
    approving = true
    const current = generation
    try {
      if (!account.managed) await connect(true, signal)
      signal.throwIfAborted()
      if (!account.managed || current !== generation) throw new vscode.CancellationError()
      const session = await account.assistant(signal)
      if (!session.languageModelAvailable) throw new Error('The Claquet model for Cline is not available on this account service yet.')
      const approve = 'Allow Cline for this session'
      const result = await vscode.window.showInformationMessage('Use Claquet credit for Cline?', {
        modal: true,
        detail: 'Cline can send prompts, code, tool definitions and results to Claquet and its model provider. Claquet saves replies for recovery. Each request uses credit from ' + account.label + ', even when Cline shows $0. One task can make many requests. Cline controls its tools. This does not link a video.\n\nApplies to all Cline tasks in this window until you disconnect, change workspace folders or end the session. Use “Manage Claquet model for Cline” to stop access.'
      }, approve)
      session.check()
      if (result !== approve || current !== generation) throw new vscode.CancellationError()
      grant = new AbortController()
    } finally {
      approving = false
    }
  }

  return {
    reset,
    async manage() {
      if (!vscode.lm.registerLanguageModelChatProvider) throw new Error('Update VS Code to use the Claquet model for Cline.')
      if (!account.managed || !grant) return enable(new AbortController().signal)
      const stop = 'Stop access'
      if (await vscode.window.showInformationMessage('Cline can use Claquet credit in this window.', {
        modal: true, detail: 'Stopping access cancels pending responses. Requests already submitted can still be billed.'
      }, stop) === stop) reset()
    },
    provideLanguageModelChatInformation() { return [model] },
    provideTokenCount(_, value) {
      // Local estimate for context management. Billing uses the provider receipt.
      return Math.ceil(Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value.content)) / 3)
    },
    async provideLanguageModelChatResponse(selected, messages, options, progress, token) {
      if (selected.id !== model.id || options.requestInitiator !== 'saoudrizwan.claude-dev') {
        throw new Error('This model requires a request from Cline in a current version of VS Code.')
      }
      const controller = new AbortController()
      const cancel = token.onCancellationRequested(() => controller.abort())
      try {
        if (token.isCancellationRequested) throw new vscode.CancellationError()
        const input = requestFor(vscode, messages, options)
        if (!account.managed || !grant) await enable(controller.signal)
        const signal = AbortSignal.any([controller.signal, grant.signal])
        const session = await account.assistant(signal)
        const { output } = await session.complete(input)
        session.check()
        if (output.text) progress.report(new vscode.LanguageModelTextPart(output.text))
        for (const call of output.calls) {
          signal.throwIfAborted()
          if (!input.tools.some(tool => tool.name === call.name)) throw new Error('Claquet requested an unavailable Cline tool.')
          progress.report(new vscode.LanguageModelToolCallPart(call.id, call.name, JSON.parse(call.arguments)))
        }
      } catch (error) {
        if (error.name === 'AbortError') throw new vscode.CancellationError()
        throw error
      } finally {
        cancel.dispose()
      }
    }
  }
}

module.exports = { createProvider }
