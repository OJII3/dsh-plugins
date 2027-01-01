/** Translate OpenAI-compatible chat completion chunks into the Harness stream protocol. */

import { EMPTY_RESPONSE_CODE, LlmError, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { FinishReason, StreamChunk, TokenUsage } from '@deepseek-ai/dsh-llm'
import type { SseEvent } from './sse.ts'
import { providerError } from './transport.ts'
import type { ResponseIdentity } from './transport.ts'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function malformed(detail: string): never {
  throw new LlmError(`Fireworks Nexus stream: ${detail}`, 'MALFORMED_RESPONSE')
}

function firstNonEmptyString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.length > 0) return value
  }
  return undefined
}

function optionalCount(value: unknown, name: string): number | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) malformed(`invalid ${name}`)
  return value
}

/** Map OpenAI/Fireworks usage counts onto disjoint harness usage counts. */
export function parseUsage(raw: unknown): TokenUsage | undefined {
  if (!isRecord(raw)) malformed('usage is not an object')
  const prompt = optionalCount(raw.prompt_tokens, 'prompt_tokens')
  const completion = optionalCount(raw.completion_tokens, 'completion_tokens')
  const total = optionalCount(raw.total_tokens, 'total_tokens')
  const promptDetails = isRecord(raw.prompt_tokens_details) ? raw.prompt_tokens_details : undefined
  const completionDetails = isRecord(raw.completion_tokens_details) ? raw.completion_tokens_details : undefined
  const cached = optionalCount(promptDetails?.cached_tokens, 'prompt_tokens_details.cached_tokens')
    ?? optionalCount(raw.cached_tokens, 'cached_tokens')
  const reasoning = optionalCount(completionDetails?.reasoning_tokens, 'completion_tokens_details.reasoning_tokens')
    ?? optionalCount(raw.reasoning_tokens, 'reasoning_tokens')
  if (prompt === undefined && completion === undefined && total === undefined) return undefined
  const promptTokens = prompt ?? 0
  const completionTokens = completion ?? 0
  const cacheReadTokens = Math.min(cached ?? 0, promptTokens)
  const inputTokens = promptTokens - cacheReadTokens
  const totalTokens = total !== undefined && total >= promptTokens + completionTokens
    ? total
    : promptTokens + completionTokens
  return {
    inputTokens,
    outputTokens: completionTokens,
    totalTokens,
    ...cacheReadTokens > 0 ? { cacheReadTokens } : {},
    ...reasoning !== undefined && reasoning > 0 && reasoning <= completionTokens ? { reasoningTokens: reasoning } : {},
  }
}

function finishReason(raw: string | undefined, identity: ResponseIdentity): FinishReason {
  switch (raw) {
    case 'stop':
    case 'end':
      return { kind: 'stop' }
    case 'tool_calls':
    case 'function_call':
      return { kind: 'tool-calls' }
    case 'length':
      return { kind: 'max-tokens' }
    case 'content_filter':
      return {
        kind: 'error',
        failure: { message: 'Fireworks Nexus refused the request (content_filter)', code: 'CONTENT_REFUSED', ...identity },
      }
    case 'network_error':
      return {
        kind: 'error',
        failure: { message: 'Fireworks Nexus reported a network_error finish reason', code: 'SERVER', ...identity },
      }
    default:
      return { kind: 'stop' }
  }
}

function fallbackToolId(responseId: string | undefined, blockIndex: number): ToolCallId {
  const base = responseId !== undefined && responseId.length > 0
    ? responseId.replace(/[^A-Za-z0-9_-]/g, '_')
    : 'fireworks'
  return ToolCallId(`call_${base}_${blockIndex}`)
}

function checkToolArguments(name: string, args: string): void {
  let problem = 'Tool arguments must be a JSON object'
  try {
    const parsed: unknown = JSON.parse(args)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) return
  } catch (error) {
    problem = error instanceof Error ? error.message : 'Invalid JSON'
  }
  throw new LlmError(`Tool call "${name}": ${problem}`, 'INVALID_TOOL_ARGUMENTS')
}

interface OpenBlock {
  index: number
  type: 'text' | 'reasoning' | 'tool-call'
  text: string
  toolId?: ToolCallId
  toolName?: string
  arguments: string
}

/** Translate decoded SSE events into harness chunks, ending with one finish. */
export async function* translate(
  events: AsyncIterable<SseEvent>,
  model: string,
  identity: ResponseIdentity = {},
): AsyncGenerator<StreamChunk> {
  const blocks: OpenBlock[] = []
  let nextIndex = 0
  let textBlock: OpenBlock | undefined
  let reasoningBlock: OpenBlock | undefined
  const toolBlocks = new Map<number, OpenBlock>()
  let responseId: string | undefined
  let rawFinishReason: string | undefined
  let usage: TokenUsage | undefined

  const createBlock = (type: OpenBlock['type']): OpenBlock => {
    const block: OpenBlock = { index: nextIndex++, type, text: '', arguments: '' }
    blocks.push(block)
    return block
  }

  for await (const event of events) {
    if (event.kind === 'done') {
      for (const block of blocks) {
        if (block.type === 'text') {
          yield { type: 'block-end', index: block.index, block: { type: 'text', text: block.text } }
        } else if (block.type === 'reasoning') {
          yield { type: 'block-end', index: block.index, block: { type: 'reasoning', text: block.text } }
        } else {
          if (block.toolName === undefined || block.toolName.length === 0) malformed('tool call is missing a function name')
          yield {
            type: 'block-end',
            index: block.index,
            block: {
              type: 'tool-call',
              id: block.toolId ?? fallbackToolId(responseId, block.index),
              name: block.toolName,
              arguments: block.arguments,
            },
          }
        }
      }
      let reason = finishReason(rawFinishReason, identity)
      if (reason.kind === 'stop' && blocks.length === 0) {
        reason = {
          kind: 'error',
          failure: {
            message: `model "${model}" returned a completed response with no content`,
            code: EMPTY_RESPONSE_CODE,
            ...identity,
          },
        }
      }
      if (reason.kind === 'stop' || reason.kind === 'tool-calls') {
        for (const block of blocks) {
          if (block.type !== 'tool-call') continue
          try {
            checkToolArguments(block.toolName ?? '', block.arguments)
          } catch (error) {
            if (usage !== undefined) yield { type: 'usage', usage }
            if (error instanceof LlmError) {
              throw new LlmError(error.message, 'INVALID_TOOL_ARGUMENTS', { ...identity, cause: error })
            }
            throw error
          }
        }
      }
      if (usage !== undefined) yield { type: 'usage', usage }
      const finishChunk: StreamChunk = {
        type: 'finish',
        reason,
        ...(reason.kind === 'error' || reason.kind === 'aborted' ? {} : identity),
      }
      yield finishChunk
      return
    }

    const chunk = event.value
    if (chunk.error !== undefined && chunk.error !== null
      && (chunk.choices === undefined || chunk.choices === null
        || (Array.isArray(chunk.choices) && chunk.choices.length === 0))) {
      const errorUsage = chunk.usage !== undefined && chunk.usage !== null
        ? chunk.usage
        : isRecord(chunk.error) && chunk.error.usage !== undefined && chunk.error.usage !== null
          ? chunk.error.usage
          : undefined
      if (errorUsage !== undefined) {
        const parsed = parseUsage(errorUsage)
        if (parsed !== undefined) usage = parsed
      }
      if (usage !== undefined) yield { type: 'usage', usage }
      throw providerError(chunk, undefined, undefined)
    }
    if (responseId === undefined) {
      const id = chunk.id
      if (typeof id === 'string' && id.length > 0) responseId = id
    }
    if (chunk.usage !== undefined && chunk.usage !== null) {
      const parsed = parseUsage(chunk.usage)
      if (parsed !== undefined) usage = parsed
    }
    const choices = chunk.choices
    if (choices === undefined || choices === null) continue
    if (!Array.isArray(choices)) malformed('choices is not an array')
    if (choices.length === 0) continue
    const choice = choices[0]
    if (!isRecord(choice)) malformed('choice is not an object')
    if (choice.usage !== undefined && (chunk.usage === undefined || chunk.usage === null)) {
      const parsed = parseUsage(choice.usage)
      if (parsed !== undefined) usage = parsed
    }
    const delta = isRecord(choice.delta) ? choice.delta : {}
    const message = isRecord(choice.message) ? choice.message : undefined
    if (typeof choice.finish_reason === 'string' && choice.finish_reason.length > 0) {
      rawFinishReason = choice.finish_reason
    } else if (choice.finish_reason !== undefined && choice.finish_reason !== null
      && typeof choice.finish_reason !== 'string') {
      malformed('finish_reason is not a string')
    }

    const reasoningText = firstNonEmptyString(
      delta.reasoning_content, delta.reasoning_text, delta.reasoning,
      message?.reasoning_content, message?.reasoning_text,
      choice.reasoning_content, choice.reasoning_text,
      chunk.reasoning_content, chunk.reasoning_text, chunk.reasoning,
    )
    if (reasoningText !== undefined) {
      if (reasoningBlock === undefined) {
        reasoningBlock = createBlock('reasoning')
        yield { type: 'block-start', index: reasoningBlock.index, blockType: 'reasoning' }
      }
      reasoningBlock.text += reasoningText
      yield { type: 'reasoning-delta', index: reasoningBlock.index, text: reasoningText }
    }

    const content = delta.content ?? message?.content ?? choice.content ?? chunk.content
    if (content !== undefined && content !== null) {
      if (typeof content !== 'string') malformed('content is not a string')
      if (content.length > 0) {
        if (textBlock === undefined) {
          textBlock = createBlock('text')
          yield { type: 'block-start', index: textBlock.index, blockType: 'text' }
        }
        textBlock.text += content
        yield { type: 'text-delta', index: textBlock.index, text: content }
      }
    }

    const toolCalls = delta.tool_calls ?? message?.tool_calls ?? choice.tool_calls
    if (toolCalls !== undefined && toolCalls !== null) {
      if (!Array.isArray(toolCalls)) malformed('tool_calls is not an array')
      for (const rawTool of toolCalls) {
        if (!isRecord(rawTool)) malformed('tool call is not an object')
        let providerIndex = 0
        if (typeof rawTool.index === 'number' && Number.isInteger(rawTool.index) && rawTool.index >= 0) {
          providerIndex = rawTool.index
        } else if (toolCalls.length === 1) {
          providerIndex = 0
        } else {
          malformed('tool call index is missing')
        }
        const fn = isRecord(rawTool.function) ? rawTool.function : {}
        const id = typeof rawTool.id === 'string' && rawTool.id.length > 0 ? rawTool.id : undefined
        const name = typeof fn.name === 'string' && fn.name.length > 0 ? fn.name : undefined
        const argsRaw = fn.arguments
        if (argsRaw !== undefined && argsRaw !== null && typeof argsRaw !== 'string') {
          malformed('tool call arguments is not a string')
        }
        const args = typeof argsRaw === 'string' ? argsRaw : ''
        let block = toolBlocks.get(providerIndex)
        if (block === undefined) {
          block = createBlock('tool-call')
          toolBlocks.set(providerIndex, block)
          yield { type: 'block-start', index: block.index, blockType: 'tool-call' }
        }
        if (id !== undefined && block.toolId === undefined) block.toolId = ToolCallId(id)
        if (name !== undefined && block.toolName === undefined) block.toolName = name
        block.arguments += args
        const effectiveId = block.toolId ?? fallbackToolId(responseId, block.index)
        yield {
          type: 'tool-call-delta',
          index: block.index,
          id: effectiveId,
          ...block.toolName === undefined ? {} : { name: block.toolName },
          argumentsDelta: args,
        }
      }
    }
  }
  if (usage !== undefined) yield { type: 'usage', usage }
  throw new LlmError('Fireworks Nexus stream ended before [DONE]', 'STREAM_CLOSED')
}
