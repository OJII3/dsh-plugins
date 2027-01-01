/** Normalize Fireworks Nexus HTTP and in-band errors into provider-neutral failures. */

import {
  isContextWindowExceededError, isQuotaExceededError, LlmError, ProviderRequestId,
} from '@deepseek-ai/dsh-llm'
import type { BuiltinLlmFailureCode, LlmFailure, ProviderTraceId } from '@deepseek-ai/dsh-llm'

export type ResponseIdentity = Pick<LlmFailure, 'requestId' | 'traceId'>

/**
 * Merge configured provider headers beneath the headers the adapter owns:
 * attribution, content type, accept, and authorization always win.
 */
export function mergeProviderHeaders(
  base: Readonly<Record<string, string>>,
  configured: Readonly<Record<string, string>>,
): Record<string, string> {
  const reserved = new Set(Object.keys(base).map(name => name.toLowerCase()))
  const headers: Record<string, string> = { ...base }
  for (const [name, value] of Object.entries(configured)) {
    if (!reserved.has(name.toLowerCase())) headers[name] = value
  }
  return headers
}

const REQUEST_ID_HEADERS = ['request-id', 'x-request-id']
const TRACE_ID_HEADER = 'x-firerouter-trace-id'

/** Read the identifiers the endpoint assigned to one HTTP response. */
export function responseIdentity(headers?: Headers): ResponseIdentity {
  const requestId = REQUEST_ID_HEADERS
    .map(name => headers?.get(name))
    .find((value): value is string => typeof value === 'string' && value.length > 0)
  const traceId = headers?.get(TRACE_ID_HEADER)
  return {
    ...requestId === undefined ? {} : { requestId: ProviderRequestId(requestId) },
    ...typeof traceId === 'string' && traceId.length > 0 ? { traceId: traceId as ProviderTraceId } : {},
  }
}

/** Provider-requested wait in milliseconds, from retry-after-ms then retry-after. */
export function retryAfterMs(headers?: Headers): number | undefined {
  const milliseconds = headers?.get('retry-after-ms')
  if (typeof milliseconds === 'string' && milliseconds.length > 0) {
    const parsed = Number.parseFloat(milliseconds)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  const retryAfter = headers?.get('retry-after')
  if (typeof retryAfter !== 'string' || retryAfter.length === 0) return undefined
  const seconds = Number.parseFloat(retryAfter)
  const delay = Number.isNaN(seconds) ? Date.parse(retryAfter) - Date.now() : seconds * 1000
  return Number.isFinite(delay) && delay > 0 ? delay : undefined
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

/** Read at most maxBytes of a response body, failing with code when it is larger. */
export async function readBoundedText(
  response: Response,
  maxBytes: number,
  url: string,
  code: BuiltinLlmFailureCode,
): Promise<string> {
  const oversized = (): LlmError =>
    new LlmError(`${url} answered with more than ${maxBytes} bytes`, code)
  const declared = Number(response.headers.get('content-length') ?? Number.NaN)
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel()
    throw oversized()
  }
  if (response.body === null) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) throw oversized()
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => {
      // Cleanup after a drained or abandoned read is best effort.
    })
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

/** Error code, type, and message text of one decoded provider error body. */
export function providerErrorDetail(raw: unknown): string {
  const envelope = record(raw)
  if (envelope === undefined) return ''
  const nested = record(envelope.error)
  const error = nested ?? (envelope.error === undefined ? envelope : undefined)
  if (error === undefined) {
    return typeof envelope.error === 'string' ? envelope.error : ''
  }
  return [error.code, error.type, error.message]
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .join(' ')
}

/** Classify a provider error without trusting arbitrary response fields. */
export function providerError(
  raw: unknown,
  status: number | undefined,
  headers?: Headers,
  cause?: unknown,
): LlmError {
  const envelope = record(raw)
  const nested = record(envelope?.error)
  const error = nested ?? (envelope?.error === undefined ? envelope : undefined)
  const stringError = typeof envelope?.error === 'string' && envelope.error.length > 0 ? envelope.error : undefined
  const message = typeof error?.message === 'string' && error.message.length > 0
    ? error.message
    : stringError ?? `Fireworks Nexus request failed (${status ?? 'stream error'})`
  const type = typeof error?.type === 'string' ? error.type : ''
  const codeValue = typeof error?.code === 'string'
    ? error.code
    : typeof error?.code === 'number' ? String(error.code) : ''
  const detail = `${type} ${codeValue} ${message}`
  const modelNotFound = /model_not_found/i.test(codeValue)
    || /\bmodel\b[^.]{0,40}\bnot\s+found\b/i.test(detail)
  let code: BuiltinLlmFailureCode
  if (status === 401 || status === 403 || ['authentication_error', 'permission_error', 'auth_error'].includes(type)) {
    code = 'AUTH'
  } else if (isQuotaExceededError(detail) || status === 402) {
    code = 'QUOTA'
  } else if (status === 429 || type === 'rate_limit_error') {
    code = 'RATE_LIMIT'
  } else if (isContextWindowExceededError(detail)) {
    code = 'CONTEXT_WINDOW_EXCEEDED'
  } else if (status === 404) {
    code = modelNotFound || /model/i.test(detail) ? 'UNKNOWN_MODEL' : 'INVALID_REQUEST'
  } else if (status === 400 && modelNotFound) {
    code = 'UNKNOWN_MODEL'
  } else if (status === 400 || status === 413 || type === 'invalid_request_error') {
    code = 'INVALID_REQUEST'
  } else if ((status !== undefined && status >= 500) || ['api_error', 'server_error', 'overloaded_error'].includes(type)) {
    code = 'SERVER'
  } else if (status === undefined) {
    code = 'SERVER'
  } else {
    code = `HTTP_${status}`
  }
  const delay = retryAfterMs(headers)
  const identity = responseIdentity(headers)
  return new LlmError(message, code, {
    ...cause === undefined ? {} : { cause },
    ...status === undefined ? {} : { status },
    ...identity,
    ...delay === undefined ? {} : { providerRetryAfterMs: delay },
  })
}
