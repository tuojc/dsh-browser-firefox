/**
 * 两端版本一致性检查：hello/hello.ok 互带版本号（0.4.6+），
 * 面板据此提示用户同时更新插件与扩展。
 *
 * 只比较前三段：第 4 段是各端自己的修订号，只改一端时不必同时发版。
 * 规则与插件侧共用 `versionsCompatible`，避免两端各写一套判断。
 *
 * @module
 */

import { versionsCompatible } from 'dsh-browser-firefox/src/protocol.ts'
import { t } from './i18n.ts'

/**
 * 两端版本不兼容 → 提示更新。
 * 旧对端不带版本号（null/undefined/空串）时不提示：无从判断，不该误报。
 */
export function versionMismatch(extensionVersion: string, pluginVersion: string | null | undefined): boolean {
  if (pluginVersion === null || pluginVersion === undefined || pluginVersion === '') return false
  return !versionsCompatible(extensionVersion, pluginVersion)
}

/**
 * 设置页「dsh 插件」一行的文案：已连接却拿不到版本号时说明是旧插件
 * （0.4.6 之前不互带 version），未连接时直说未连接。
 */
export function pluginVersionLabel(
  pluginVersion: string | null | undefined,
  state: 'connected' | 'connecting' | 'reconnecting' | 'stopped' | 'unauthorized',
): string {
  if (pluginVersion !== null && pluginVersion !== undefined && pluginVersion !== '') return pluginVersion
  return state === 'connected' ? t('version.unknown') : t('version.disconnected')
}
