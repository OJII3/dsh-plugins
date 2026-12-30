import type { ConnectionRpcFailure, ConnectionRpcResult } from '@deepseek-ai/dsh-client-connection'

/** Structured failure returned by a remote unary RPC result. */
export type RemoteRpcError = ConnectionRpcFailure

export type RemoteRpcResult = ConnectionRpcResult<unknown>

/** Localized failure carrying a stable code for host mutations and requests. */
export class HubError extends Error {
  code: string
  detail: string

  constructor(code: string, detail = '') {
    super(detail === '' ? code : `${code}: ${detail}`)
    this.name = 'HubError'
    this.code = code
    this.detail = detail
  }
}

/** Failure carrying a stable code the Client localizes, plus technical detail. */
export class HostError extends Error {
  code: string
  detail: string
  refresh: boolean
  accessRefresh: boolean
  remote?: RemoteRpcError

  constructor(code: string, detail = '', flags: { refresh?: boolean; accessRefresh?: boolean; remote?: RemoteRpcError } = {}) {
    super(detail === '' ? code : `${code}: ${detail}`)
    this.name = 'HostError'
    this.code = code
    this.detail = detail
    this.refresh = flags.refresh === true
    this.accessRefresh = flags.accessRefresh === true
    if (flags.remote !== undefined) this.remote = flags.remote
  }
}

export function toHostError(error: unknown): HostError {
  if (error instanceof HostError) return error
  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
    return new HostError('timeout', '')
  }
  if (error instanceof Error) return new HostError('unreachable', error.message)
  return new HostError('unreachable', String(error))
}

export function sessionFailureStatus(failure: HubError | HostError): number {
  if (failure instanceof HubError) {
    if (failure.code === 'not-found') return 404
    if (failure.code === 'too-large') return 413
    if (failure.code === 'storage') return 500
    return 400
  }
  if (failure.code === 'access-required' || failure.code === 'auth-failed') return 401
  if (failure.code === 'forbidden') return 403
  if (failure.code === 'timeout') return 504
  if (failure.code === 'not-found') return 404
  return 502
}
