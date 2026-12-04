# dsh-browser-firefox

[English](README.md) | [中文](README.zh.md)

The Firefox browser-control bridge for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (dsh). It works with the [dsh Browser Assistant](https://addons.mozilla.org/en-GB/firefox/addon/dsh-browser-firefox/) Firefox extension to let the model read and operate the tabs you are already using — logins preserved, tabs opened silently in the background, one tab group per conversation.

Full documentation and source: <https://github.com/tuojc/dsh-browser-firefox>

## Install

Requires dsh **≥ 0.2.3-alpha.2**. The companion Firefox extension must share this plugin's first three version segments, or the sidebar shows a version banner.

```sh
dsh plugin --profile web add dsh-browser-firefox@latest
```

Restart `dsh web` after installing. The first start generates a bearer token at `~/.dsh/ext-bridge-token` (mode `0600`).

## The extension and the token

1. Install the Firefox extension from AMO: [dsh Browser Assistant](https://addons.mozilla.org/en-GB/firefox/addon/dsh-browser-firefox/) (or search for "dsh Browser Assistant").
2. Open the extension sidebar → settings → paste the contents of `~/.dsh/ext-bridge-token` into the **Token** field → save and connect. Leave the bridge address empty; it discovers ports 3080/3081/3090 and the beacon range 43189–43198 automatically.

> A Firefox `moz-extension://` origin is a per-install random UUID, so it is not an identity boundary. Since 0.3.1 every Firefox client must therefore present the token (a security tightening matched to upstream [Lum1104/dsh-browser](https://github.com/Lum1104/dsh-browser)).

## Tools

`browser_snapshot` (structured text snapshot, with `delta` / `region` / iframe aggregation), `browser_click`, `browser_type`, `browser_press`, `browser_scroll`, `browser_navigate` (background tab), `browser_back` / `browser_forward` / `browser_reload`, `browser_get_text`, `browser_wait`, `browser_evaluate` (a fixed set of precompiled DOM operations, not arbitrary JS), `browser_screenshot` (visual fallback; the image reaches the model as a native image block), `browser_list_tabs`, `browser_open_tab`, `browser_follow_tab`, `browser_close_tab`.

Seventeen tools in total. Pages are rendered as text with a numbered inventory of interactive elements; screenshots go into the host's attachment store and come back to the model as **native image blocks**, with no local temporary file.

## Interaction cards

When the host asks a question (`ask_user_question`) or needs a permission decision, the card is pushed to the sidebar — but **only when the sidebar is the UI you drove last**. The plugin decides by which path the conversation's latest message came through: sidebar messages cross the bridge and are seen directly, while dsh web messages stay in the host log and are identified by the message's `rpcId`. When the sidebar is closed the card always goes to dsh web.

`answerTimeoutMs` (10 minutes by default) is the backstop: an unanswered card is settled instead of holding the turn forever.

## Security

The bridge reaches the gateway as the host's owner principal, so non-loopback clients are confined to a namespace allowlist (`session` / `workspace` / `userQuestions`); endpoints that can run commands or code — `terminal/*`, `dynamicCordisRunner/*`, `pluginManager/*` — are refused by default. Page-derived text is wrapped in a boundary tagged with a random nonce before it reaches the model.

## License

MIT. This project is a Firefox port of [Lum1104/dsh-browser](https://github.com/Lum1104/dsh-browser), retaining the original author's copyright.
