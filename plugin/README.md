# dsh-browser-firefox

[English](README.md) | [中文](README.zh.md)

The Firefox browser bridge for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH). Read and operate pages in your existing Firefox profile and chat with DSH in the extension sidebar.

## Quick start

Requires Firefox **140 or later** and DSH on the **0.2.3-alpha** line (**0.2.3-alpha.2** or later on that line). The plugin and extension should share the first three version segments.

1. In DSH, open **Plugins → Add plugin**, enter `dsh-browser-firefox`, then install and enable the published package.
2. Install the [dsh Browser Assistant](https://addons.mozilla.org/en-GB/firefox/addon/dsh-browser-firefox/) companion from Mozilla Add-ons.
3. In the Firefox extension sidebar, open **Settings**. Paste the contents of `~/.dsh/ext-bridge-token` into **Token**, leave **Bridge address** blank for local discovery, and choose **Save and connect**. Keep the token private.

## Documentation

See the [public user guide](https://github.com/tuojc/dsh-browser-firefox) for browser tools, permissions, task groups, attachments, and troubleshooting, and the [privacy policy](https://github.com/tuojc/dsh-browser-firefox/blob/HEAD/PRIVACY.md) for how data is handled.

## License

MIT. Firefox port of [Lum1104/dsh-browser](https://github.com/Lum1104/dsh-browser), retaining the original copyright notice.
