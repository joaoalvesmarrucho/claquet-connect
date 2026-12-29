'use strict'
// Run with --extensionDevelopmentPath pointing to Claquet Connect in an isolated profile.
const assert = require('node:assert/strict')
const vscode = require('vscode')

exports.run = async () => {
  const ext = vscode.extensions.getExtension('claquet-studio.claquet')
  await ext.activate()
  const all = await vscode.lm.selectChatModels({})
  const models = all.filter(item => item.vendor === 'claquet')
  assert.equal(models.length, 1)
  const [{ vendor, family, id, version, name }] = models
  assert.equal(name, 'Claquet')
  const found = await vscode.lm.selectChatModels({ vendor, family, id, version })
  assert.equal(found.length, 1)
  assert.ok(await found[0].countTokens('Hello Cline') > 0)
  console.log('Discovered', { vendor, family, id, version, name })
  await assert.rejects(async () => {
    const reply = await found[0].sendRequest([vscode.LanguageModelChatMessage.User('Synthetic test')])
    for await (const part of reply.stream) assert.fail('Unexpected response from a paid model')
  }, /requires a request from Cline/)
}
