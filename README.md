# dsh-browser-firefox

[English](README.md) | [中文](README.zh.md)

Use [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) to read and operate pages in your regular Firefox profile, where you are already signed in. The DSH plugin provides the browser tools; the Firefox extension connects those tools to your tabs and adds a chat sidebar.

## Quick start

Current version: **0.5.9**. Requires Firefox **140 or later** and **DSH 0.2.3-alpha.2 or later**. DSH 0.3.x requires host plugin **0.5.8 or later**; the bridge compatibility range does not override DSH's peer checks.

1. **Install the bridge in DSH.** In the DSH sidebar, open **Plugins → Add plugin**, enter [`dsh-browser-firefox`](https://www.npmjs.com/package/dsh-browser-firefox), and install and enable the published package.
   Or from a terminal:

   ```sh
   dsh plugin --profile web add dsh-browser-firefox
   ```

2. **Install the Firefox companion.** Add [dsh Browser Assistant](https://addons.mozilla.org/en-GB/firefox/addon/dsh-browser-firefox/) from Mozilla Add-ons.
3. **Connect the sidebar.** Open the extension sidebar and its **Settings** (gear icon). Copy the contents of `~/.dsh/ext-bridge-token` from the computer running DSH into the **Token** field, leave **Bridge address** blank for local discovery, and choose **Save and connect**. The sidebar should say **Connected**. Keep the token private; don't paste it into chat.

## Use it

Open an ordinary web page and ask in DSH or in the extension sidebar, for example: “Read this tab and summarize the article.” The bridge can operate without the extension sidebar open. If the assistant should use a different tab, tell it which tab to follow, or give it a URL and say whether it belongs to the current task or a separate one.

### Permissions and interaction cards

Use the **shield** beside the sidebar composer to choose **Locked** (no browser tools), **Read-only** (the default: observe without acting), or **Read-write** (allow browser actions, still subject to DSH approvals). Use Read-only when you only want a summary, and return to it when you no longer need actions.

Question and approval cards normally follow the last place you **sent a message in that conversation**, not the window you last focused. Keep the Firefox sidebar open and send a message there to receive cards in it. If you last sent from DSH Web or the extension sidebar is closed, check DSH Web. When an approval appears in the sidebar, it offers **Allow once** and **Reject**. Unanswered sidebar cards time out after 10 minutes by default.

The session switcher can filter the titles already loaded in the sidebar without fetching message bodies. If a new assistant reply arrives while you are reading older messages, the **jump to latest** button shows a notice without moving your reading position; jumping or scrolling back to the bottom clears it.

### Working tabs and task groups

The conversation has a **working tab**, which may be in the background. Deliberately opening a page does not replace the page you're viewing, and `browser_follow_tab` switches the tool target without moving the tab to a different group. `browser_list_tabs` shows available tabs and their actual groups; `*` marks the working tab. The assistant cannot use `browser_close_tab` to close your own tabs outside the conversation's ownership.

`browser_navigate` and `browser_open_tab` require an HTTP(S) `url` and a task `group`. Use `current` for the same task, `new` for a separate group, or a name to reuse or create a group by name. `browser_navigate` can reuse a matching page only in the selected group; `browser_open_tab` opens a fresh tab. A click-opened tab inherits its source tab's task group when the opener is verified and both tabs are in the same window. Groups track tasks, not domains.

### Attachments

Add images or other files with the **paperclip** in the sidebar composer, or paste them. Images use DSH's multimodal channel and its image limits. Other files are staged unchanged in local DSH storage (up to **20 MiB per file**); DSH tools or skills handle reading and rendering when supported. The extension does not parse documents or paste their text into the conversation.

## Browser tools

These tool options describe the current repository. Published versions may offer a different set of options.

| Task | Tools and behavior |
|---|---|
| Read a page | `browser_snapshot` shows text, numbered controls, form fields, and iframe sections. Use `delta: true` for changes, `region` for one matching area, and `frame` to read only that frame. `browser_get_text` also accepts `frame` and an optional CSS `selector`. |
| See a page | `browser_screenshot` returns a native image block through DSH's attachment store. Use it with an image-capable model for charts, canvas, icon-only controls, and visual confirmation. `region` crops the intersection of the first main-frame match and the current viewport inside the extension; it does not scroll, remove occlusion, or provide a click ID. Full-page capture is not implemented. |
| Click | `browser_click` takes one target: a snapshot `index`, CSS `selector`, CSS viewport `x`/`y`, or `screenshotPoint`. It checks for obstruction and accepts `expectedTarget`. Optional `waitFor` verifies a condition in the original document after dispatch; it cannot be combined with `expectNewTab`, and a failed verification never replays the click. |
| Hover, drag, type, or press a key | `browser_hover`, `browser_drag`, `browser_type`, `browser_press`. `browser_type` supports the same `waitFor` verification as clicking. Drag gestures cannot create a trusted native file drop. |
| Scroll or wait | `browser_scroll` defaults to `auto` (nearest scrollable container under the pointer); use `page` for document scrolling or `element` with a selector. `browser_wait` reacts to DOM changes immediately and supports `visible`, `present`, `hidden`, `detached`, and `quietMs`; a condition that flickers away restarts the quiet window. |
| Bring an element into view | `browser_scroll_into_view` takes a required `selector`, with `>>>` support. `index` is a zero-based CSS match ordinal (default 0), `block` is `start`, `center`, `end`, or `nearest` (default `center`), and `frame` is optional. Native scrolling handles nested ancestors and returns the resulting geometry. It does not guarantee image decoding or an unobscured target; verify with a screenshot. |
| Open or manage tabs | `browser_navigate`, `browser_open_tab`, `browser_list_tabs`, `browser_follow_tab`, `browser_close_tab`. `browser_back` can return to the previous tracked tab, otherwise uses page history; `browser_forward` and `browser_reload` act on the working page. |
| Inspect or update the DOM | `browser_evaluate` supports `count`, `getText`, `querySelectorAll`, `click`, and `setValue`, not arbitrary JavaScript. Its `index` is a zero-based CSS match ordinal, not a snapshot number. |

### Clicking and verifying an outcome

A click dispatches **synthetic** pointer and mouse events, not trusted Firefox input. A plain left-click on an ordinary HTTP(S) link generally opens it in the background. Screenshot clicks, right-clicks, double-clicks, and clicks with modifiers are dispatched in place. A dispatched click is not proof that an app, dialog, or tab opened. Recheck the actual result with a snapshot, screenshot, or tab list. Set `expectNewTab: true` if the action should open a browser tab or window; the tool briefly watches for a new tab it can attribute to the source. Don't set it for an in-page dialog.

For `screenshotPoint: { screenshotId, x, y }`, use a fresh, readable screenshot that returns an ID. `x` and `y` are fractions of the **original image** width and height in `[0, 1)`, not CSS pixels or preview pixel coordinates. This works only in the main frame and is single-use for that capture. Retake the screenshot after clicking or if the tab, document, or viewport changes.

### Embedded frames and desktop-style pages

Use `frame` on tools that expose it when a target is inside an iframe. Pass the frame ID from its snapshot section or a distinctive substring from the iframe URL. Frame IDs can change after navigation or remounting; use the current frame list if an ID expires. Element numbers belong to their own frame and freed numbers can be recycled. After a UI change, inspect again rather than assuming an old number still names the same control.

For dense desktop-style pages, inspect a screenshot if the model can see it, then use a fresh snapshot for exact element names and repeated cards. Explicitly target a scrolling panel or wait for the desired window to appear. Selectors such as `app-window >>> .toolbar button` can cross open shadow roots; closed shadow roots remain inaccessible.

Full-page and region snapshots keep separate delta baselines, so switching between them cannot make unrelated controls disappear from the next full delta. A scoped scan includes only the selected element and its descendants, including open shadow roots. If the selected region disappears, the tool reports that fact instead of silently returning the whole page.

## Common issues

- **Not connected or “Token required”:** Check that the plugin is enabled in the running DSH profile and that the token in the sidebar matches the local file. Leave the bridge address blank first. If discovery doesn't find your instance and you know its local port, enter `ws://127.0.0.1:<port>` in the sidebar settings.
- **Version banner or an unsupported new option:** Check **Settings → Versions** in the Firefox sidebar. Host 0.5.9 supports extensions `>=0.5.7 <0.6.0`; extension 0.5.9 supports hosts in the same range. Either component can update independently within the range; no lockstep is required, and a fourth segment remains a component-local revision. The banner appears only when the peer is outside the range. Features such as scroll-into-view, scoped reads, post-action verification, and region screenshots are negotiated independently. A new host tells you to update when the connected extension lacks the requested capability; existing tools are unaffected.
- **Reads work but actions are refused:** Check the shield's permission level and any pending DSH approval. Firefox-internal pages such as `about:` and extension pages are not regular web targets; changing the permission level won't make them accessible.
- **The working tab closed, or the target changed:** Choose a live tab with `browser_list_tabs` and `browser_follow_tab`, then take a fresh snapshot. If a target is covered or its name or card context no longer matches, check the new page state rather than retrying blindly.
- **The click didn't visibly open anything:** Check the current page and existing tabs. Try a verified alternate control or open a confirmed equivalent HTTP(S) link in the same task group. If the site needs a trusted browser gesture, perform that step yourself.

## Privacy and security

The extension uses a token-authenticated local bridge. Keep it on loopback: plain `ws://` does not encrypt traffic, and the bridge should not be exposed to untrusted networks. Page data, screenshots, and attachments sent to DSH may be processed by the model provider configured in DSH. Recognized sensitive inputs are masked in text snapshots; that is not a guarantee that visible secrets are removed from screenshots or page text. Treat text from web pages as untrusted, and avoid sharing tabs or attachments that contain information the model does not need. See the [privacy policy](PRIVACY.md).

## License

MIT. This is a Firefox port of [Lum1104/dsh-browser](https://github.com/Lum1104/dsh-browser), retaining Yuxiang Lin's original copyright. Firefox port modifications © 2026 tuojc. See [LICENSE](LICENSE).

## DSH Plugin listing

This project authorizes [DSH Plugin](https://dsh-plugin.org/) to list this repository and display its plugin information.
