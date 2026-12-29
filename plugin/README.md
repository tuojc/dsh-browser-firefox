# dsh-browser-firefox

[English](README.md) | [中文](README.zh.md)

The Firefox browser bridge for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH). Read and operate pages in your existing Firefox profile and chat with DSH in the extension sidebar.

## Quick start

Current version: **0.5.9**. Requires Firefox **140 or later** and **DSH 0.2.3-alpha.2 or later**. DSH 0.3.x requires host plugin **0.5.8 or later**; the bridge compatibility range does not override DSH's peer checks.

1. In DSH, open **Plugins → Add plugin**, enter `dsh-browser-firefox`, then install and enable the published package.
2. Install the [dsh Browser Assistant](https://addons.mozilla.org/en-GB/firefox/addon/dsh-browser-firefox/) companion from Mozilla Add-ons.
3. In the Firefox extension sidebar, open **Settings**. Paste the contents of `~/.dsh/ext-bridge-token` into **Token**, leave **Bridge address** blank for local discovery, and choose **Save and connect**. Keep the token private.

Host 0.5.9 supports extensions `>=0.5.7 <0.6.0`; extension 0.5.9 supports hosts in the same range. Either component can update independently within the range, without lockstep releases. A fourth segment remains a component-local revision. The version banner appears only when the peer is outside the range, while new features depend on capability negotiation.

`browser_scroll_into_view` requires 0.5.8 or the corresponding capability on both sides. Older hosts do not register it. When a new host is connected to an older extension, calling it asks you to update the extension; existing tools are unaffected.

## Faster, scoped browser work

- Post-action waits react to DOM changes immediately; static actions no longer incur a fixed 250 ms delay. `browser_click` and `browser_type` can verify `waitFor` in the original document without replaying the write.
- `browser_snapshot` can read one `region` and/or `frame`; `browser_get_text` also accepts `frame`. Full and scoped delta baselines stay independent.
- `browser_screenshot({region})` crops the visible intersection locally in Firefox. It never silently substitutes the full viewport and does not return a click ID.
- New arguments use capability negotiation. An older extension receives an update prompt instead of an attempted operation with ignored arguments.

## Documentation

See the [public user guide](https://github.com/tuojc/dsh-browser-firefox) for browser tools, permissions, task groups, attachments, and troubleshooting, and the [privacy policy](https://github.com/tuojc/dsh-browser-firefox/blob/HEAD/PRIVACY.md) for how data is handled.

## License

MIT. Firefox port of [Lum1104/dsh-browser](https://github.com/Lum1104/dsh-browser), retaining the original copyright notice.
