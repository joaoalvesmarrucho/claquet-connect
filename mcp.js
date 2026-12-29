'use strict'

const { Server } = require('@modelcontextprotocol/sdk/server/index.js')
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js')
const { ListToolsRequestSchema, CallToolRequestSchema } = require('@modelcontextprotocol/sdk/types.js')
const { tools, toolResult, validate } = require('./connect')
const { invite } = require('./link')

const server = new Server({ name: 'claquet-connect', version: require('./package.json').version }, {
  capabilities: { tools: {} }
})
const connect = {
  name: 'claquet_connect',
  description: 'On user request, show a one-time code to link this assistant process to a local VS Code window. No content is shared at this step. Show the code to the user verbatim. Never enter it yourself.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false }
}
server.setRequestHandler(ListToolsRequestSchema, () => ({
  tools: [connect, ...tools.map(({ name, modelDescription: description, inputSchema }) => ({ name, description, inputSchema }))]
}))

const result = (text, isError = false) => ({ content: [{ type: 'text', text }], isError })
let offer, peer, pending, starting
function accept(socket, send) {
  offer = undefined
  peer = { socket, send, sequence: 0 }
  socket.once('close', () => {
    peer = undefined
    pending?.finish(result('Disconnected. Ask to link again with claquet_connect.', true))
  })
  return message => {
    if (!pending || message.id !== pending.id) return socket.destroy()
    if (message.failed) return pending.finish(result('Request failed. Check Claquet Connect in VS Code.', true))
    const text = typeof message.text === 'string' ? message.text : undefined
    pending.finish(result(toolResult(pending.name, text), !text))
  }
}

server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
  const { name, arguments: input = {} } = params
  if (starting || pending) return result('Finish the current request first.', true)
  if (name === connect.name) {
    if (Object.keys(input).length) return result('No arguments expected.', true)
    if (peer) return result('Already linked to VS Code. Each transfer needs review.')
    starting = true
    try {
      offer?.dispose()
      offer = await invite(accept)
      if (signal.aborted || process.stdin.readableEnded) {
        offer.dispose()
        return result('Cancelled.', true)
      }
      return result('In VS Code, run “Claquet Connect: Link assistant” and enter ' + offer.code +
        ' within two minutes. Use only a code you just requested on this computer.')
    } catch {
      return result('Could not start a local link on this computer.', true)
    } finally {
      starting = false
    }
  }
  try { validate(name, input) } catch { return result('Invalid tool or arguments.', true) }
  if (!peer || peer.socket.destroyed) return result('Use claquet_connect to link this assistant first.', true)
  if (signal.aborted) return result('Cancelled.', true)
  return new Promise(resolve => {
    const id = ++peer.sequence
    const cancel = () => peer.socket.destroy()
    signal.addEventListener('abort', cancel, { once: true })
    pending = { id, name, finish: response => {
      signal.removeEventListener('abort', cancel)
      pending = undefined
      resolve(response)
    } }
    peer.send({ id, name, input })
  })
})

function close() {
  offer?.dispose()
  peer?.socket.destroy()
}
process.stdin.once('end', close)
process.once('exit', close)
server.onclose = close
server.connect(new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: 128 * 1024 }))
  .catch(() => { close(); process.exitCode = 1 })
