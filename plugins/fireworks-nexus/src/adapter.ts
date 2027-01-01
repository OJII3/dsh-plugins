/** Direct-fetch Fireworks Nexus LLM adapter using OpenAI-compatible Chat Completions. */

import { attributionHeaders, LlmAdapter, LlmError } from '@deepseek-ai/dsh-llm'
import type {
  GenerateOptions, ImageAttachmentAccess, LlmModelInfo, LlmResolvedModelInfo, PreparedAdapterCall,
  ResolvedRetryPolicy, StreamChunk,
} from '@deepseek-ai/dsh-llm'
import type { AttachmentStore, ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { ResolvedConfig } from './config.ts'
import { prepareImages, imageRequestTargetFor } from './images.ts'
import { catalogModelInfo, modelInfo } from './model-info.ts'
import { serialize } from './serialize.ts'
import { parseSse } from './sse.ts'
import { translate } from './translate.ts'
import { mergeProviderHeaders, providerError, readBoundedText, responseIdentity } from './transport.ts'
import type { ResponseIdentity } from './transport.ts'

const MAX_ERROR_BODY_BYTES = 64 * 1024

export interface FireworksNexusAdapterOptions {
  /** Optional fixed display name; omission follows the configured `displayName`. */
  providerName?: string
  /** Read and validate the current configuration snapshot. */
  config: () => ResolvedConfig
  /** Resolve the route credential for one snapshot. */
  resolveApiKey: (config: ResolvedConfig) => Promise<string>
  resolveAttachments?: () => AttachmentStore | undefined
  resolveImageAccess?: (attachments: AttachmentStore, ref: ImageAttachmentRef) => ImageAttachmentAccess | undefined
}

function isTimeoutError(error: unknown): boolean {
  if (error instanceof Error) {
    if (error.name === 'TimeoutError') return true
    if (error.cause instanceof Error && error.cause.name === 'TimeoutError') return true
  }
  return false
}

function isHeaderSafeSessionId(value: string): boolean {
  return value.trim().length > 0 && /^[\x20-\x7e]+$/.test(value)
}

export class FireworksNexusAdapter extends LlmAdapter {
  constructor(private readonly dependencies: FireworksNexusAdapterOptions) {
    super()
  }

  override providerInfo(provider: string) {
    return {
      id: provider,
      name: this.dependencies.providerName ?? this.dependencies.config().displayName,
    }
  }

  override providerRetryPolicy(_provider: string): ResolvedRetryPolicy | undefined {
    return this.dependencies.config().retryPolicy
  }

  override listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    const snapshot = this.dependencies.config()
    return Promise.resolve(snapshot.models.map(model => catalogModelInfo(provider, model, snapshot)))
  }

  override resolveModel(provider: string, model: string, signal?: AbortSignal): Promise<LlmResolvedModelInfo> {
    if (signal?.aborted) return Promise.reject(new LlmError('Fireworks Nexus model resolution aborted', 'ABORTED'))
    return Promise.resolve(modelInfo(this.dependencies.config(), provider, model))
  }

  override imageRequestTarget(_provider: string, _model: string, image: ImageAttachmentRef) {
    return imageRequestTargetFor(this.dependencies.config(), image)
  }

  override prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<PreparedAdapterCall> {
    if (signal?.aborted) return Promise.reject(new LlmError('Fireworks Nexus model resolution aborted', 'ABORTED'))
    const snapshot = this.dependencies.config()
    return Promise.resolve({
      model: modelInfo(snapshot, provider, model),
      stream: options => this.streamWithConfig(options, snapshot),
    })
  }

  stream(options: GenerateOptions<string>): AsyncIterable<StreamChunk> {
    return this.streamWithConfig(options, this.dependencies.config())
  }

  private async * streamWithConfig(options: GenerateOptions<string>, snapshot: ResolvedConfig): AsyncGenerator<StreamChunk> {
    const model = modelInfo(snapshot, options.provider, options.model)
    const apiKey = await this.dependencies.resolveApiKey(snapshot)
    const attachments = this.dependencies.resolveAttachments?.()
    const resolveImageAccess = this.dependencies.resolveImageAccess
    const imageAccess = (store: AttachmentStore, ref: ImageAttachmentRef): ImageAttachmentAccess | undefined =>
      resolveImageAccess?.(store, ref)
    const { messages, versions } = await prepareImages(
      options.messages, snapshot, model, attachments, imageAccess, options.signal,
    )
    const access = (ref: ImageAttachmentRef): ImageAttachmentAccess | undefined =>
      attachments === undefined ? undefined : imageAccess(attachments, ref)
    const body = serialize(options, snapshot, model, messages, versions, access)
    const headers = mergeProviderHeaders({
      ...attributionHeaders(),
      'content-type': 'application/json',
      accept: 'text/event-stream',
      authorization: `Bearer ${apiKey}`,
    }, snapshot.headers)
    if (options.sessionId !== undefined) {
      const sessionId = String(options.sessionId)
      if (isHeaderSafeSessionId(sessionId)) {
        headers['x-session-affinity'] = sessionId
        headers['x-client-request-id'] = sessionId
      }
    }
    if (options.signal?.aborted) throw new LlmError('Fireworks Nexus request aborted', 'ABORTED')
    const url = `${snapshot.baseURL}/chat/completions`
    let response: Response
    try {
      response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: options.signal,
        redirect: 'error',
      })
    } catch (error) {
      throw this.transportFailure(error, options.signal)
    }
    const identity = responseIdentity(response.headers)
    try {
      if (!response.ok) {
        let text = ''
        try {
          text = await readBoundedText(response, MAX_ERROR_BODY_BYTES, url, 'TRANSPORT')
        } catch (error) {
          if (options.signal?.aborted) {
            throw new LlmError('Fireworks Nexus request aborted', 'ABORTED', { cause: error, ...identity })
          }
          // The HTTP status is authoritative when the error body is oversized or unreadable.
        }
        let raw: unknown
        try { raw = text.length > 0 ? JSON.parse(text) : undefined } catch (_nonJsonGatewayError) {
          // HTTP status is authoritative when a gateway does not return JSON.
        }
        throw providerError(raw, response.status, response.headers, text.length > 0 ? new Error(text) : undefined)
      }
      if (response.body === null) {
        throw new LlmError('Fireworks Nexus returned no response body', 'EMPTY_RESPONSE', identity)
      }
      yield* translate(parseSse(response.body), options.model, identity)
    } catch (error) {
      throw this.streamFailure(error, options.signal, identity)
    }
  }

  private transportFailure(error: unknown, signal: AbortSignal | undefined): LlmError {
    if (signal?.aborted) return new LlmError('Fireworks Nexus request aborted', 'ABORTED', { cause: error })
    if (error instanceof LlmError) return error
    if (isTimeoutError(error)) return new LlmError('Fireworks Nexus request timed out', 'TIMEOUT', { cause: error })
    return new LlmError('Fireworks Nexus transport failed', 'TRANSPORT', { cause: error })
  }

  private streamFailure(error: unknown, signal: AbortSignal | undefined, identity: ResponseIdentity): LlmError {
    if (signal?.aborted) return new LlmError('Fireworks Nexus request aborted', 'ABORTED', { cause: error, ...identity })
    if (error instanceof LlmError) {
      const failure = { ...identity, ...error.failure }
      if (failure.requestId === error.failure.requestId && failure.traceId === error.failure.traceId) return error
      return LlmError.fromFailure(failure, { cause: error })
    }
    if (isTimeoutError(error)) return new LlmError('Fireworks Nexus request timed out', 'TIMEOUT', { cause: error, ...identity })
    return new LlmError('Fireworks Nexus transport failed', 'TRANSPORT', { cause: error, ...identity })
  }
}
