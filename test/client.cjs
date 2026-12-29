'use strict'

const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js')

async function client(script, cwd) {
  const agent = new Client({ name: 'synthetic-assistant', version: '1.0' })
  const entry = typeof script === 'string' ? { command: process.execPath, args: [script] } : script
  await agent.connect(new StdioClientTransport({ ...entry, cwd }))
  const call = (name, args = {}) => agent.callTool({ name, arguments: args })
  return {
    call, list: () => agent.listTools(), close: () => agent.close(),
    async code() {
      const result = await call('claquet_connect')
      const code = result.content[0].text.match(/[A-F0-9]{4}(?:-[A-F0-9]{4}){3}/)?.[0]
      if (!code) throw new Error('No link code returned.')
      return code
    }
  }
}

module.exports = { client }
