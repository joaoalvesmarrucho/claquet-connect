# Claquet Connect

Edit a video in a VS Code tab. If you work with several assistants, Claquet Connect can also pass a note from one chat to another. You review the text and choose who receives it.

**Apple Silicon Mac · Desktop VS Code 1.100 or later.** Use a trusted local folder. The preview includes a Developer ID signed editing engine. Apple has not notarized this engine and macOS may block it.

## Get started

1. In VS Code, open **Extensions** (⇧⌘X). Search for [**Claquet Connect**](https://marketplace.visualstudio.com/items?itemName=claquet-studio.claquet), check that the publisher is **Claquet Studio** and choose **Install**. For an exact match, search for `@id:claquet-studio.claquet`.
2. Open a trusted local folder on your Mac. Remote windows and browser sessions are unsupported.
3. Click **Claquet Connect** in the status bar to prepare a handoff. To start editing, open a `.clqt` file or press **⇧⌘P** and run **Claquet Connect: New project**.

Local editing and one-time handoffs work without a Claquet account. Sign in only if you want to read saved Claquet conversations.

**Manual installation.** If you downloaded a [VSIX from Claquet](https://account.claquet.studio/?view=connect), choose **Extensions → … → Install from VSIX…** and select the file. Opening it in a text editor displays a binary file warning. The direct download may be an earlier version.

## Share context

1. Ask the source chat to use `#claquetHandoff` to summarize the relevant decisions. You can also select text in a local editor or enter a note with **Prepare a handoff**.
2. Review the proposed text. Remove any secrets before preparing it. The window holds one note of up to 6,000 characters in memory for ten minutes. A new approved note replaces the previous one.
3. In the receiving chat, request `#claquetContext`. Choose **One-time handoff** in VS Code. Check the recipient and text, then choose **Share with chat**. The first approved transfer consumes the note. Cancelling leaves it available until expiry. **Discard handoff** clears it immediately.

These references work in chats that support VS Code language model tools. A request can also use selected editor text, a local project summary or chosen saved messages. Each transfer needs separate approval. For other chat interfaces you can select and copy text manually. Claquet Connect has no access to an assistant's private chat store. It cannot verify an unrelated provider's login.

## Link another assistant

Local assistants with [MCP over stdio](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) can work from different folders. Link them to the same VS Code window. Node.js 22 or later must be available to each client.

1. Choose **Show assistant setup**. Add the displayed server to the assistant's private MCP settings. The command runs Node with the installed extension's bundled `mcp.cjs`. Use the absolute path to Node if necessary. Check the script path again after an extension update.
2. Ask the assistant to call `claquet_connect`. Enter the code in **Link assistant** within two minutes. Choose a recognizable name. Only use a code that you just requested on this Mac.
3. Ask the sending chat to call `claquet_handoff` with a summary. The other chat can request `claquet_context`. These follow the same review steps as the VS Code tools. For example, “Share our caption decisions with the producer” and “Get the handoff from the writing room.”

The one-use code links that assistant process through a private local socket. The name is your label for the connection. The assistant receives no Claquet credential. Use **Unlink assistant** to remove a client. Restarting its MCP process requires a fresh code. Links expire within six hours. Changing workspace folders or closing the window clears the links and pending handoff.

## Claquet projects and conversations

- To save a chat summary, ask for `#claquetBrief` in VS Code, use `claquet_brief` over MCP, or choose **Add a brief to a local Claquet project**. Review the destination and combined goals. Approval appends the brief to the playbook, which Claquet includes in future agent requests. Goals hold up to 800 characters and 12 lines. Save and reopen the project in Claquet.
- For a project excerpt, request context and choose the playbook and sequence. You can also open a read-only summary with **Share context**. Check any active file attachments before sending a chat.
- **Saved conversations** use your verified Claquet account. Choose **Connect account**, check the email and matching code in the browser, then allow read access. Choose one of your projects and select from up to 16 recent saved steps.

The account session stays in VS Code memory for up to six hours. It can read editor status, the owned project list and recent conversation history. It cannot change cloud projects or spend AI credit. **Disconnect account** clears review tabs, handoffs and links, then requests session revocation. A chat provider may retain text you shared. Saved playbook changes remain in the project.

## Editing

Run **Claquet Connect: New project** or **Claquet Connect: Open project**, or open a local `.clqt` or `.fcproj` file. Choose **Import** and click a media item to append it. Select a sequence to open its timeline. Select a clip and move the playhead inside it to split. Ripple delete closes the gap. Both edits include linked media. The monitor renders individual frames. **Export MP4** writes H.264 video to a new destination.

VS Code handles Undo, Redo, Save and Auto Save. Use one editor at a time for a given file. The bundled native CLI works on temporary copies. Edits require the open document version to match. The project keeps its native format. A schema upgrade preserves a sibling backup. Offline media blocks the affected preview or export.

Use Play and Stop under the monitor for video with the timeline audio mix. Mute affects only the preview. It buffers short sections locally. Stop holds the current frame. The native AI sidebar and cloud timeline sync are unavailable in this preview.

## Support and privacy

For help, email [hello@claquet.studio](mailto:hello@claquet.studio). For a reproducible bug, [open a public issue](https://github.com/joaoalvesmarrucho/claquet-connect/issues). Include your VS Code and extension versions. Leave out pairing codes, project files and private conversations. Report security issues by email.

[Claquet privacy notice](https://claquet.studio/privacy/) · [Terms of service](https://claquet.studio/terms/)

## What's in this repository

The [public repository](https://github.com/joaoalvesmarrucho/claquet-connect) contains the VS Code extension. The native editing engine ships in the VSIX. The repository alone cannot render or export video.

| Component | Purpose |
| --- | --- |
| `extension.js`, `engine.js`, `media/` | The editor, local engine calls and playback controls |
| `context.js`, `connect.js`, `project.js` | Text review, one-time transfers and project briefs |
| `account.js` | Browser pairing and read-only access to saved conversations |
| `link.js`, `mcp.js` | The local connection and MCP client interface |

To check the handoff code on a Mac with Node.js 22 or later, run `npm ci --ignore-scripts` followed by `npm test`. The public tests use two local clients with synthetic text. They require no account or model calls.
