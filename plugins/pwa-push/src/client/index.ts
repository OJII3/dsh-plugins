import { installNotificationClicks, installVisibilityResponder } from './click.ts'
import { NS, en, ja } from './locale.ts'
import { PushRow } from './row.tsx'
import { PushSync, type ClientTarget } from './state.ts'

export const inject = ['slots', 'locale', 'sessions', 'uiWorkspace']

interface ClientContext {
  locale: {
    register(namespace: string, locale: string, dictionary: Record<string, string>): () => void
    getLocale(): { active: string }
    subscribe(listener: () => void): () => void
  }
  sessions: {
    list: {
      getSnapshot(): { byId?: Readonly<Record<string, any>> } | undefined
      subscribe(listener: () => void): () => void
    }
    binding?(sessionId: string): { session: { getSnapshot(): { openState?: string } } } | undefined
  }
  uiWorkspace: { openSession(sessionId: string): void }
  slots: {
    inject(slot: string, callback: () => unknown): unknown
    register(options: Record<string, unknown>, component: unknown): unknown
  }
  effect(fn: () => unknown, label?: string): unknown
}

function isEmbeddedCarrier(): boolean {
  const globals = globalThis as typeof globalThis & {
    dshDesktop?: unknown
    __DSH_LIVESHARE_VIEWER__?: unknown
  }
  return globals.dshDesktop !== undefined || globals.__DSH_LIVESHARE_VIEWER__ !== undefined
}

export function apply(ctx: ClientContext): void {
  if (typeof window === 'undefined' || isEmbeddedCarrier()) return
  ctx.effect(() => {
    const disposeEn = ctx.locale.register(NS, 'en', en)
    const disposeJa = ctx.locale.register(NS, 'ja', ja)
    return () => {
      disposeJa()
      disposeEn()
    }
  }, 'pwa-push: dictionaries')
  const controller = new PushSync({
    target: window as unknown as ClientTarget,
    locale: ctx.locale,
    warn: (message, error) => { console.warn(message, error) },
  })
  ctx.effect(() => {
    controller.start()
    return () => { controller.dispose() }
  }, 'pwa-push: push subscription')
  ctx.effect(() => installNotificationClicks(window, {
    sessions: ctx.sessions,
    openSession: (sessionId) => { ctx.uiWorkspace.openSession(sessionId) },
    getHostIds: () => controller.getHostIds(),
  }), 'pwa-push: notification clicks')
  ctx.effect(() => installVisibilityResponder(window, ctx.sessions), 'pwa-push: notification visibility')
  ctx.slots.inject('settings.general.group.notifications.item', () => ctx.slots.register({
    name: 'settings.general.group.notifications.item',
    id: 'pwa-push',
    order: 0,
    locale: NS,
    inject: () => ({
      getSnapshot: controller.getSnapshot,
      subscribe: controller.subscribe,
      setEnabled: controller.setEnabled,
      testNow: controller.testNow,
    }),
  }, PushRow))
}
