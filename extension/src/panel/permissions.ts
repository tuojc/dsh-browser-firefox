/**
 * 权限级别（盾牌菜单单选）：locked 全拒 / read 只读 / readwrite 全放行。
 * 与 background/authorization.ts 的 PermissionLevel 保持一致。
 *
 * 标签在调用时解析（而非模块加载时求值），否则测试替换消息源、或用户在运行时
 * 切换浏览器语言后，注册表里会留下旧语言的字符串。
 *
 * @module
 */

import type { PermissionLevel } from '../background/authorization.ts'
import { t } from './i18n.ts'

export type { PermissionLevel } from '../background/authorization.ts'

/** 长标签：设置页与盾牌菜单项用。 */
export function permissionLevelLabel(level: PermissionLevel): string {
  return t(`permission.${level}` as const)
}

/** 短标签：选项卡标题与盾牌按钮提示用。 */
export function permissionLevelShort(level: PermissionLevel): string {
  return t(`permission.${level}.short` as const)
}

/** 说明：盾牌菜单下方的一行提示。 */
export function permissionLevelHint(level: PermissionLevel): string {
  return t(`permission.${level}.hint` as const)
}
