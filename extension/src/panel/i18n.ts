/**
 * 面板与 background 的界面文案本地化。
 *
 * 扩展自带 `browser.i18n`：译文来自 `_locales/<locale>/messages.json`，
 * 按「用户语言 → `default_locale`」回退。`default_locale` 是 `en`，所以任何
 * 没有译文的语言都会看到英文，而不是中文。
 *
 * 两条约束：
 *  1. `MESSAGE_KEYS` 是键名的唯一事实来源，`messages.json` 两侧的键集合由
 *     `tests/i18n.spec.ts` 守卫；写错键名会在类型检查时报错，不会静默显示空串。
 *  2. `t()` 绝不返回空串——`browser.i18n.getMessage` 对缺失键返回 `''`，那会
 *     让界面出现空白标签。缺失时回退到键名本身，让问题在界面上可见。
 *
 * @module
 */

/**
 * 界面文案键名。值与 `_locales` 下各语言包的键完全一致；
 * 这里显式列出是为了让 `t()` 有类型约束（拼错的键名无法通过编译）。
 */
export const MESSAGE_KEYS = [
  'composer.dropFiles',
  'composer.readingAttachments',
  'att.uploadFailed',
  'msg.filesAria',
  'err.unsupportedDrop',
  'extensionName',
  'extensionDescription',
  'actionTitle',
  'sidebarTitle',
  'version.unknown',
  'version.disconnected',
  'approval.fallbackReason',
  'progress.acting',
  'progress.collecting',
  'progress.thinking',
  'permission.locked',
  'permission.read',
  'permission.readwrite',
  'permission.locked.short',
  'permission.read.short',
  'permission.readwrite.short',
  'permission.locked.hint',
  'permission.read.hint',
  'permission.readwrite.hint',
  'question.eyebrow',
  'question.title',
  'question.dismiss',
  'question.submitting',
  'question.answer',
  'question.customWithOptions',
  'question.customOnly',
  'question.customAria',
  'approval.eyebrow',
  'approval.title',
  'approval.allowOnce',
  'approval.reject',
  'model.selectAria',
  'model.currentTitle',
  'model.switching',
  'model.catalogAria',
  'model.loading',
  'model.retry',
  'model.notConfigured',
  'model.effortsAria',
  'model.failures',
  'images.loadFailed',
  'images.open',
  'images.fallbackName',
  'images.loadFailedRetry',
  'images.loading',
  'images.openLarge',
  'images.openAria',
  'images.previewAria',
  'images.closeAria',
  'imgErr.model',
  'imgErr.subagent',
  'imgErr.invalid',
  'imgErr.tooMany',
  'imgErr.tooManyGeneric',
  'imgErr.tooLarge',
  'imgErr.tooLargeGeneric',
  'imgErr.totalTooLarge',
  'imgErr.totalTooLargeGeneric',
  'imgErr.dimension',
  'imgErr.dimensionGeneric',
  'imgErr.pixels',
  'imgErr.pixelsGeneric',
  'imgErr.failed',
  'session.newTitle',
  'att.unsupportedImage',
  'att.imageTooLarge',
  'att.imageDimension',
  'att.imagePixels',
  'att.tooManyImages',
  'att.imagesTotalTooLarge',
  'att.imageReadFailed',
  'att.imageEncodeFailed',
  'att.imageDecodeFailed',
  'att.fileReadFailed',
  'att.unnamedFile',
  'tool.browser_snapshot',
  'tool.browser_click',
  'tool.browser_hover',
  'tool.browser_drag',
  'tool.browser_type',
  'tool.browser_press',
  'tool.browser_scroll',
  'tool.browser_scroll_into_view',
  'tool.browser_navigate',
  'tool.browser_back',
  'tool.browser_forward',
  'tool.browser_reload',
  'tool.browser_get_text',
  'tool.browser_wait',
  'tool.browser_screenshot',
  'tool.browser_open_tab',
  'tool.browser_close_tab',
  'tool.browser_follow_tab',
  'tool.browser_list_tabs',
  'tool.runCode',
  'tool.andMore',
  'modelErr.fallbackSelection',
  'modelErr.unavailable',
  'modelErr.sessionNotFound',
  'model.default',
  'state.connected',
  'state.connecting',
  'state.reconnecting',
  'state.stopped',
  'state.unauthorized',
  'msg.copy',
  'msg.copied',
  'msg.copyShort',
  'tool.sectionLabel',
  'tool.runningAria',
  'tool.doneAria',
  'tool.running',
  'tool.done',
  'err.tooManyAttachments',
  'err.attachmentLimit',
  'err.attachmentRead',
  'err.approvalStale',
  'err.approvalRejected',
  'err.approvalFailed',
  'err.catalogUnparsable',
  'err.catalogFailed',
  'err.questionStale',
  'err.questionRejected',
  'err.answerFailed',
  'settings.back',
  'settings.eyebrow',
  'settings.title',
  'settings.bridgeLabel',
  'settings.bridgeHint',
  'settings.bridgePlaceholder',
  'settings.tokenLabel',
  'settings.tokenHint',
  'settings.tokenPlaceholder',
  'settings.versionEyebrow',
  'settings.extensionVersion',
  'settings.pluginVersion',
  'settings.versionCompatibility',
  'settings.versionMismatch',
  'settings.updateAvailable',
  'settings.view',
  'settings.save',
  'settings.cancel',
  'settings.snapshotHint',
  'brand.name',
  'brand.tagline',
  'header.settings',
  'header.settingsAria',
  'banner.tokenRequired',
  'banner.openSettings',
  'banner.viewUpdate',
  'banner.dismissUpdate',
  'banner.versionMismatch',
  'banner.hostPermission',
  'banner.grant',
  'session.cardAria',
  'session.current',
  'session.none',
  'session.switch',
  'session.list',
  'session.new',
  'session.empty',
  'session.search',
  'session.clearSearch',
  'session.noMatches',
  'empty.titleIdle',
  'empty.titleReady',
  'empty.body',
  'empty.newChat',
  'msg.assistantAlt',
  'progress.workingAria',
  'msg.jumpBottom',
  'msg.newReply',
  'pending.remaining',
  'pending.otherSessions',
  'pending.go',
  'draft.imageAlt',
  'draft.remove',
  'composer.placeholderConnected',
  'composer.placeholderOffline',
  'composer.hint',
  'composer.addAttachment',
  'composer.addAttachmentTitle',
  'composer.permissionAria',
  'composer.stop',
  'composer.stopTitle',
  'composer.send',
  'perm.menuTitle',
  'bg.deny.read',
  'bg.deny.action',
  'bg.deny.reason',
  'bg.notConnected',
  'att.documentTooLarge',
] as const

/** One known interface-copy key. */
export type MessageKey = (typeof MESSAGE_KEYS)[number]

/** Service that resolves one key; injectable so tests need no `browser` global. */
export interface MessageSource {
  getMessage(key: string, substitutions?: string | string[]): string
}

/** Resolve the ambient `browser.i18n` when the WebExtension API is present. */
function ambientSource(): MessageSource | undefined {
  const api = (globalThis as { browser?: { i18n?: MessageSource } }).browser
  return api?.i18n
}

let source: MessageSource | undefined

/**
 * Replace the message source (tests only; production always uses `browser.i18n`).
 * @param next - the source to use, or undefined to restore the ambient one.
 */
export function setMessageSource(next: MessageSource | undefined): void {
  source = next
}

/**
 * Translate one interface-copy key.
 *
 * @param key - a key from {@link MESSAGE_KEYS}.
 * @param substitutions - values for the message's numbered placeholders.
 * @returns the localized text; the key itself when no bundle provides it, so a
 *   missing translation is visible instead of rendering an empty label.
 */
export function t(key: MessageKey, substitutions?: string | string[]): string {
  const active = source ?? ambientSource()
  const value = active?.getMessage(key, substitutions)
  return typeof value === 'string' && value !== '' ? value : key
}
