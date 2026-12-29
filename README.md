# Claquet Connect

[Claquet](https://claquet.studio/) is a video editor. **Open your video in VS Code and edit it from the chat you already use.** Claquet Connect brings the timeline, preview and Claquet AI into VS Code. You can also give Codex, GitHub Copilot or Cline access to that same timeline.

> Make the subtitles red. Keep the timing and wording.

Your assistant can change the subtitle track in the project you choose. Play the scene with sound to check the result. You can refine the cut by hand on the same timeline before exporting an MP4.

## Get started

**Already have a timeline open? Click Chat with Claquet at the top, beside Export MP4.** The striped Claquet icon opens the same sidebar. Look for it in the Activity Bar or at the top of the right sidebar if you moved it there.

From an empty window, press **⇧⌘P** on Mac or **Ctrl+Shift+P** on Windows and run **Claquet Connect: Open sidebar**. Choose **Open project** for a `.clqt` or `.fcproj` file. To start from a recording, choose **New project**, then **Import** and click the clip to add it to the timeline.

**Check the video name and editor at the top of the sidebar.** Click the name to switch videos. Your assistant stays on this timeline when you change editor tabs. Under **Assistants**, choose where you want to chat.

### Where do I type?

| Assistant | Where to send your edit |
| --- | --- |
| Claquet AI | Type in the Claquet sidebar. Sign in through your browser, compare the codes and return to your draft. Sending uses Claquet credit. |
| Codex, GitHub Copilot, Cline or another compatible assistant | [Link your chat](#link-another-assistant), then return to **the same chat that gave you the code**. Your usual provider handles the request. |

Linking gives your assistant a way to work on the selected video. Its messages stay in its own chat. Sharing a saved Claquet conversation is [a separate choice](#claquet-projects-and-conversations).

Use desktop VS Code 1.100 or later in a trusted, local window on **Windows x64** or **Apple Silicon Mac**. Manual editing works without an account. The extension includes the video engine. You can leave the standalone app closed and skip the desktop skill download.

**Missing these controls?** Check **Extensions → Installed → Claquet Connect** for version 0.3.5 or later. After updating, save your work and run **Developer: Reload Window** from the Command Palette. Reloading clears temporary chats, drafts and links. Request a fresh code if needed.

## Use Claquet in Cline

**Want Cline to edit your video using your usual model?** [Link Cline to your timeline](#link-another-assistant) and send edits in Cline. Keep your current provider.

You can also choose Claquet as the model that answers Cline tasks. This optional setting uses your Claquet credit.

1. Open **Cline → Settings → API Configuration** in a trusted local VS Code window.
2. Under **API Provider**, choose **GitHub Copilot (VS Code LM)**. In **Language Model**, select **claquet - Claquet** and choose **Done**. [Cline uses this menu for models from VS Code extensions](https://github.com/cline/cline/blob/main/apps/vscode/src/sdk/vscode-lm/README.md).
3. Start a Cline task. Sign in to Claquet if prompted. Review **Use Claquet credit for Cline?** before allowing requests for this session.

If the list is empty, choose **Refresh the model list**. Use a current version of desktop VS Code that identifies which extension requested the model.

One task can make many paid requests, even if Cline shows $0. Check usage in your Claquet account. The permission covers Cline tasks in this window. Run **Claquet Connect: Manage Claquet model for Cline** to stop access. Disconnecting, changing workspace folders or ending the session also clears permission. Submitted requests may still be billed.

The model accepts text and tool calls. Cline decides what context to send and controls tool execution. Claquet and its model provider receive the messages, code, tool definitions and results that Cline includes. Claquet saves replies for recovery. To let Cline edit a video, [link your chat](#link-another-assistant) and review video access separately.

## Edit subtitles with an assistant

Try the request above on a video with an editable subtitle track. Text already rendered into the picture cannot be restyled as a subtitle.

**Claquet AI** reads the selected project's timeline, including unsaved edits. Supported changes apply directly. Play a section with dialogue, then choose **Undo** in the conversation to revert the latest chat edit or save to keep it. **Stop** ends further steps. Completed edits stay on the timeline and a submitted model call can still be billed.

Use the clock to reopen a conversation from this window or review an excerpt from Claquet on this computer. The pencil starts a new conversation for this video. The sidebar keeps drafts and threads in memory while the project stays open. Use the gear for account and sharing controls.

Signing in to Claquet AI approves a six-hour desktop session with access to private projects and paid requests. Sending uses your Claquet credit. A message can run up to six assistant steps. Claquet and its model provider receive the prompt, timeline details, project guidance, approved context and edit results. Claquet saves conversation records. This chat does not upload source media. The separate read-only connection cannot spend credit.

## Editing

To remove a pause, select a clip, move the playhead to the start of the pause and choose **Split**. Split again at the end, select the pause and choose **Ripple delete**. Both operations include linked media.

**Play** previews the timeline mix. **Stop** holds the current frame. **Mute** affects only the preview. Choose **Export MP4** and pick a new destination for the H.264 video.

VS Code handles Undo, Redo, Save and Auto Save. Use one editor at a time for each file. The native engine works on temporary copies. Offline media blocks the affected preview or export. To edit a timeline in a running Connect-enabled desktop preview, click the project picker and choose its **Desktop** entry. Match the approval code in the project window. The desktop app owns that edit and its Undo history.

## Link another assistant

**Already have a code?** Click the striped Claquet icon. Choose **Enter code from Codex** (or the chat you picked) and paste the code within two minutes. If you closed setup, use the gear → **Link assistant**. Then go back to the chat that gave you the code.

In the Claquet sidebar, expand **Assistants** below the project name and click **Connect** beside your chat.

**Cline can use the Node.js runtime included with desktop VS Code.** If a separate Node.js 22 or later is unavailable, Claquet checks whether VS Code can run the connection. In that case, **Add to Cline** shows the VS Code executable, such as `Code.exe` on Windows.

**If setup asks for Node.js**, update VS Code and try again with Cline, or install [Node.js LTS](https://nodejs.org/en/download) (22 or later). Quit VS Code completely and reopen it. In a new VS Code terminal, `node --version` should show v22 or later after a separate installation. Choose **Connect** again.

- **Codex** · **Register with Codex** checks your [Codex user settings](https://learn.chatgpt.com/docs/extend/mcp?surface=ide) and adds Claquet if missing. If the tools are missing from your chat, start a new one. Save your work and reload the window if necessary.
- **GitHub Copilot** · Choose **Open MCP servers**, select **Claquet Connect** and choose **Start**. Review the trust prompt. In Copilot Chat, enable Claquet tools in Agent mode. If [automatic discovery](https://code.visualstudio.com/api/extension-guides/ai/mcp) is unavailable, choose **Manual setup**.
- **Cline** · Review the settings location and choose **Add to Cline**. Cline 4 shares its server settings across profiles. In Cline, check that **claquet-connect** is enabled under **MCP Servers**. If Cline needs to create its settings first, open [MCP Servers → Configure → Configure MCP Servers](https://docs.cline.bot/mcp/mcp-overview) and return to Claquet to **Try again**.
- **Other assistant** · Choose **Set up → Manual setup** and copy the server entry into your MCP client’s private settings.

Choose **Copy and open** for your assistant, or **Copy message** for another client. Paste the message in that chat and send it. This requests a code only. Bring it back to the Claquet sidebar.

**Linked** means the chat has reached this window. Choose **Review video access**. Check the video, editor and chat before choosing **Allow for this session**. **Can edit** means that assistant can now read and change this video. Selecting a different video ends that permission.

Choose **Open** for your assistant and return to the same chat. Check the video before your first edit.

> Use only Claquet Connect. Which video and editor are selected? Describe the timeline without editing it. If you can't reach it, stop.

If you skipped the review, VS Code will ask for permission when the assistant first tries to read the project. Once you recognise the timeline, describe the change you want in that chat.

**No code?** If the chat says it is already linked, check **Assistants** in this window. If the tool is missing, check that Claquet Connect is enabled in that chat and retry in a fresh chat. If asked to open the desktop app, search for files or sign in through a browser to get a link code, stop and check setup. The standalone desktop skill controls a separate app. It cannot see unsaved changes in VS Code.

This links the assistant process to this window. All chats using that process share its permissions. A label does not verify a provider login. The assistant receives no Claquet credential. Use **Manage access** to revoke permissions. Restarting its MCP process requires a fresh code. Links expire within six hours. Changing workspace folders or closing the window clears the links.

## Share context

Under the gear, choose **Share context** to prepare a handoff, review selected text or save editing instructions to a project. A handoff works without a project. It stays in memory for ten minutes and can be shared once. Check the recipient and text before sharing. A provider may retain the information you send.

## Claquet projects and conversations

**Share project conversation** lets you review an excerpt from a saved desktop chat and give it to a linked assistant. Sign in with the same account, choose the conversation and check the recipient and text. New messages stay private until you share again. Use **Manage access** to revoke the grant.

To carry instructions into the desktop app, choose **Share context → Add a brief to a local Claquet project**. Review the project and the combined goals. Approval appends your note to the project's playbook. Save and reopen the project in Claquet.

**Connect account for read-only access** lets you read saved conversations without enabling paid requests. **Disconnect account** clears session chats, review tabs, handoffs and links, then requests session revocation. Saved playbook changes remain.

## Support and privacy

Apple has notarized the Developer ID–signed Mac engine. The Windows engine is unsigned and Windows may block it. Use a local VS Code window on an Apple Silicon Mac or a Windows x64 PC.

For help, email [hello@claquet.studio](mailto:hello@claquet.studio). To [report a bug](https://github.com/joaoalvesmarrucho/claquet-connect/issues), include your VS Code and extension versions. Leave out pairing codes, project files and private conversations.

[Claquet privacy notice](https://claquet.studio/privacy/) · [Terms of service](https://claquet.studio/terms/)

## What's in this repository

The [public repository](https://github.com/joaoalvesmarrucho/claquet-connect) contains the VS Code extension. The native editing engine ships in the VSIX. The repository alone cannot render or export video.

| Component | Purpose |
| --- | --- |
| `extension.js`, `engine.js`, `media/` | The editor, local engine calls and playback controls |
| `context.js`, `connect.js`, `project.js` | Text review, one-time transfers and project briefs |
| `sidebar.js`, `assistants.js`, `registration.js` | Project selection, assistant setup, local runtime checks and permissions |
| `control.js`, `timeline.js`, `desktop.js` | Editing grants, target checks, local archive and desktop connection |
| `chat.js`, `turn.js`, `account.js` | Sidebar conversation, permission checks, matching-code sign-in and managed assistant requests |
| `provider.js` | Single VS Code language model, Cline consent and tool-call translation |
| `link.js`, `mcp.js` | The local connection and MCP client interface |

To check the handoff code on either supported platform with Node.js 22 or later, run `npm ci --ignore-scripts` followed by `npm test`. The public tests use two local clients with synthetic text. They require no account or model calls.
