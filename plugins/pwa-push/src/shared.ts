export interface PushSubscriptionJson {
  endpoint: string
  expirationTime: number | null
  keys: {
    p256dh: string
    auth: string
  }
}

export interface SubscribeRequest {
  subscription: PushSubscriptionJson
  locale: string
}

export interface UnsubscribeRequest {
  endpoint: string
}

export interface HostRef {
  id: string
  name: string
}

export interface InfoResponse {
  enabled: boolean
  publicKey: string | null
  reason?: 'unavailable'
  subscriptions: number
  hub: boolean
  hosts: HostRef[]
}

export interface TestResponse {
  ok: boolean
  sent: number
  total: number
}

export const INFO_PATH = '/api/pwa-push/info'
export const SUBSCRIBE_PATH = '/api/pwa-push/subscribe'
export const UNSUBSCRIBE_PATH = '/api/pwa-push/unsubscribe'
export const TEST_PATH = '/api/pwa-push/test'
export const SERVICE_WORKER_PATH = '/api/pwa-push/sw.js'
export const SERVICE_WORKER_SCOPE = '/api/pwa-push/'

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validVirtualPart(value: string, maxLength: number): boolean {
  return value !== '' && value.length <= maxLength && !/[\s\u0000-\u001f\u007f:]/.test(value)
}

export function virtualSessionId(hostId: string, sessionId: string): string {
  if (!validVirtualPart(hostId, 200) || !validVirtualPart(sessionId, 256)) return ''
  return `mhh:${hostId}:${sessionId}`
}
