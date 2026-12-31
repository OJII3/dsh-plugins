import { installSidebarGestures } from './gestures.ts'
import type { LayoutService } from './layout.ts'
import { installMobileSidebarStyle } from './style.ts'

export const inject = ['layout']

interface ClientContext {
  layout: LayoutService
  effect(fn: () => void | (() => void), label?: string): void
}

export function apply(ctx: ClientContext): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  ctx.effect(() => installMobileSidebarStyle(document), 'mobile-sidebar: style')
  ctx.effect(() => installSidebarGestures(document, ctx.layout), 'mobile-sidebar: gestures')
}
