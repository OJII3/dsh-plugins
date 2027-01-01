/** Map harness history and tools to an OpenAI-compatible Chat Completions body. */

import { LlmError, requestImageHandleText } from '@deepseek-ai/dsh-llm'
import { extractTextContent } from '@deepseek-ai/dsh-llm/message'
import type {
  ContentBlock, GenerateOptions, ImageAttachmentAccessResolver, ImageBlock, LlmResolvedModelInfo, Message,
  RequestMessage, ToolSchema,
} from '@deepseek-ai/dsh-llm'
import type { ImageAttachmentRef, RequestImageAttachment } from '@deepseek-ai/dsh-attachment'
import type { ResolvedConfig } from './config.ts'
import { DEFAULT_REASONING_EFFORTS } from './models.ts'

export interface WireTextPart { type: 'text'; text: string }
export interface WireImagePart { type: 'image_url'; image_url: { url: string } }
export type WireContentPart = WireTextPart | WireImagePart

export interface WireToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export interface WireTool {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}

export interface WireMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content?: string | WireContentPart[]
  tool_calls?: WireToolCall[]
  tool_call_id?: string
  reasoning_content?: string
}

export interface WireRequest {
  model: string
  messages: WireMessage[]
  stream: true
  stream_options: { include_usage: true }
  max_tokens: number
  temperature?: number
  stop?: string[]
  tools?: WireTool[]
  reasoning_effort?: string
  service_tier?: string
}

function unsupported(detail: string): never {
  throw new LlmError(`Fireworks Nexus cannot represent ${detail}`, 'UNSUPPORTED_CONTENT')
}

function systemText(content: readonly ContentBlock[], label: string): string {
  if (content.some(block => block.type !== 'text')) unsupported(`${label} non-text content`)
  return extractTextContent(content, { separator: '\n\n', trim: true })
}

function systemReminder(text: string): WireMessage {
  const escaped = text.replaceAll('</system-reminder>', '<\\/system-reminder>')
  return { role: 'user', content: `<system-reminder>\n${escaped}\n</system-reminder>` }
}

function imageUrl(version: RequestImageAttachment): string {
  return `data:${version.mediaType};base64,${Buffer.from(version.data).toString('base64')}`
}

function imageVersion(
  versions: ReadonlyMap<ImageAttachmentRef['attachmentId'], RequestImageAttachment>,
  ref: ImageAttachmentRef,
): RequestImageAttachment {
  const version = versions.get(ref.attachmentId)
  if (version === undefined) throw new LlmError('Fireworks Nexus request image is missing', 'INVALID_REQUEST')
  return version
}

function userParts(
  blocks: readonly ContentBlock[],
  versions: ReadonlyMap<ImageAttachmentRef['attachmentId'], RequestImageAttachment>,
  access: ImageAttachmentAccessResolver,
): WireContentPart[] {
  const parts: WireContentPart[] = []
  for (const block of blocks) {
    switch (block.type) {
      case 'text':
        if (block.text.length > 0) parts.push({ type: 'text', text: block.text })
        break
      case 'image': {
        const version = imageVersion(versions, block.attachment)
        parts.push({ type: 'text', text: requestImageHandleText(block.attachment, version, access(block.attachment)) })
        parts.push({ type: 'image_url', image_url: { url: imageUrl(version) } })
        break
      }
      case 'reasoning':
      case 'tool-call':
        break
      default:
        unsupported(`user content ${block.type}`)
    }
  }
  return parts
}

function toolResultContent(
  blocks: readonly ContentBlock[],
  versions: ReadonlyMap<ImageAttachmentRef['attachmentId'], RequestImageAttachment>,
  access: ImageAttachmentAccessResolver,
): { content: string; images: { block: ImageBlock; version: RequestImageAttachment }[] } {
  const texts: string[] = []
  const images: { block: ImageBlock; version: RequestImageAttachment }[] = []
  for (const block of blocks) {
    switch (block.type) {
      case 'text':
        texts.push(block.text)
        break
      case 'image':
        images.push({ block, version: imageVersion(versions, block.attachment) })
        break
      case 'reasoning':
      case 'tool-call':
        break
      default:
        unsupported(`tool result content ${block.type}`)
    }
  }
  const text = texts.join('\n')
  const content = text.trim().length > 0
    ? text
    : images.length > 0 ? '(see attached image)' : '(no tool output)'
  return { content, images }
}

function assistantMessage(message: Extract<Message, { role: 'assistant' }>): WireMessage | undefined {
  const textParts: string[] = []
  const reasoningParts: string[] = []
  const toolCalls: WireToolCall[] = []
  const seenToolIds = new Set<string>()
  for (const block of message.content) {
    switch (block.type) {
      case 'text':
        if (block.text.length > 0) textParts.push(block.text)
        break
      case 'reasoning':
        if (block.text.length > 0) reasoningParts.push(block.text)
        break
      case 'tool-call': {
        if (typeof block.id !== 'string' || block.id.length === 0) {
          throw new LlmError('Fireworks Nexus tool call id must be non-empty', 'INVALID_REQUEST')
        }
        if (typeof block.name !== 'string' || block.name.length === 0) {
          throw new LlmError('Fireworks Nexus tool call name must be non-empty', 'INVALID_REQUEST')
        }
        if (typeof block.arguments !== 'string') {
          throw new LlmError('Fireworks Nexus tool call arguments must be a raw JSON string', 'INVALID_REQUEST')
        }
        if (seenToolIds.has(block.id)) {
          throw new LlmError(`Fireworks Nexus duplicate tool call id "${block.id}"`, 'INVALID_REQUEST')
        }
        seenToolIds.add(block.id)
        toolCalls.push({
          id: block.id,
          type: 'function',
          function: { name: block.name, arguments: block.arguments },
        })
        break
      }
      default:
        unsupported(`assistant content ${block.type}`)
    }
  }
  const text = textParts.join('')
  const reasoning = reasoningParts.join('\n')
  if (text.length === 0 && toolCalls.length === 0) return undefined
  return {
    role: 'assistant',
    content: text,
    ...toolCalls.length === 0 ? {} : { tool_calls: toolCalls },
    ...reasoning.length === 0 ? {} : { reasoning_content: reasoning },
  }
}

function toolsOf(tools: readonly ToolSchema[] | undefined): WireTool[] | undefined {
  if (tools === undefined) return undefined
  if (!Array.isArray(tools)) throw new LlmError('Fireworks Nexus tools must be an array', 'INVALID_REQUEST')
  if (tools.length === 0) return undefined
  return tools.map((tool) => {
    if (typeof tool.name !== 'string' || tool.name.length === 0) {
      throw new LlmError('Fireworks Nexus tool name must be non-empty', 'INVALID_REQUEST')
    }
    return {
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    }
  })
}

function reasoningEffortWire(options: GenerateOptions<string>, snapshot: ResolvedConfig): string | undefined {
  const configured = snapshot.models.find(entry => entry.id === options.model)
  if (configured?.reasoningEfforts === false) {
    if (options.reasoningEffort !== undefined) {
      throw new LlmError(
        `Fireworks Nexus model "${options.model}" does not support reasoning effort "${String(options.reasoningEffort)}"`,
        'UNSUPPORTED_REASONING_EFFORT',
      )
    }
    return undefined
  }
  const efforts = configured?.reasoningEfforts ?? DEFAULT_REASONING_EFFORTS
  if (options.reasoningEffort !== undefined) {
    const wire = Object.hasOwn(efforts, options.reasoningEffort) ? efforts[options.reasoningEffort] : undefined
    if (wire === undefined) {
      throw new LlmError(
        `Fireworks Nexus model "${options.model}" does not support reasoning effort "${String(options.reasoningEffort)}"`,
        'UNSUPPORTED_REASONING_EFFORT',
      )
    }
    return wire
  }
  const candidate = configured?.defaultReasoningEffort ?? snapshot.reasoningEffort
  return candidate !== undefined && Object.hasOwn(efforts, candidate) ? efforts[candidate] : undefined
}

function maxTokensOf(options: GenerateOptions<string>, snapshot: ResolvedConfig, model: LlmResolvedModelInfo): number {
  const maxTokens = options.maxTokens ?? model.defaultMaxTokens ?? snapshot.defaultMaxTokens
  if (typeof maxTokens !== 'number' || !Number.isSafeInteger(maxTokens) || maxTokens <= 0) {
    throw new LlmError('Fireworks Nexus maxTokens must be a positive integer', 'INVALID_REQUEST')
  }
  return maxTokens
}

/** Serialize one request using already prepared image versions. */
export function serialize(
  options: GenerateOptions<string>,
  snapshot: ResolvedConfig,
  model: LlmResolvedModelInfo,
  history: readonly RequestMessage[],
  versions: ReadonlyMap<ImageAttachmentRef['attachmentId'], RequestImageAttachment>,
  access: ImageAttachmentAccessResolver,
): WireRequest {
  const messages: WireMessage[] = []
  const systemParts: string[] = []
  if (typeof options.system === 'string' && options.system.length > 0) systemParts.push(options.system)
  let index = 0
  while (index < history.length) {
    const message = history[index]
    if (message === undefined || message.role !== 'system') break
    const text = systemText(message.content, 'Fireworks Nexus system message')
    if (text.length > 0) systemParts.push(text)
    index += 1
  }
  const system = systemParts.join('\n\n')
  if (system.trim().length > 0) messages.push({ role: 'system', content: system })

  while (index < history.length) {
    const message = history[index]
    if (message === undefined) break
    if (message.role === 'system') {
      const text = systemText(message.content, 'Fireworks Nexus system message')
      if (text.length > 0) messages.push(systemReminder(text))
      index += 1
      continue
    }
    if (message.role === 'developer') {
      const text = systemText(message.content, 'Fireworks Nexus developer message')
      if (text.length > 0) messages.push(systemReminder(text))
      index += 1
      continue
    }
    if (message.role === 'assistant') {
      const wire = assistantMessage(message)
      if (wire !== undefined) messages.push(wire)
      index += 1
      continue
    }
    if (message.role === 'tool') {
      const toolImages: { block: ImageBlock; version: RequestImageAttachment }[] = []
      while (index < history.length && history[index]?.role === 'tool') {
        const toolMessage = history[index] as Extract<Message, { role: 'tool' }>
        const { content, images } = toolResultContent(toolMessage.content, versions, access)
        messages.push({ role: 'tool', tool_call_id: toolMessage.toolCallId, content })
        toolImages.push(...images)
        index += 1
      }
      if (toolImages.length > 0) {
        const parts: WireContentPart[] = [{ type: 'text', text: 'Attached image(s) from tool result:' }]
        for (const { block, version } of toolImages) {
          parts.push({ type: 'text', text: requestImageHandleText(block.attachment, version, access(block.attachment)) })
          parts.push({ type: 'image_url', image_url: { url: imageUrl(version) } })
        }
        messages.push({ role: 'user', content: parts })
      }
      continue
    }
    if (message.role === 'user') {
      const parts = userParts(message.content, versions, access)
      if (parts.length > 0) messages.push({ role: 'user', content: parts })
      index += 1
      continue
    }
    unsupported(`message role ${String((message as { role?: unknown }).role)}`)
  }

  const tools = toolsOf(options.tools)
  const reasoningEffort = reasoningEffortWire(options, snapshot)
  const maxTokens = maxTokensOf(options, snapshot, model)
  return {
    model: options.model,
    messages,
    stream: true,
    stream_options: { include_usage: true },
    max_tokens: maxTokens,
    ...options.temperature === undefined ? {} : { temperature: options.temperature },
    ...options.stop === undefined || options.stop.length === 0 ? {} : { stop: [...options.stop] },
    ...tools === undefined ? {} : { tools },
    ...reasoningEffort === undefined ? {} : { reasoning_effort: reasoningEffort },
    ...snapshot.serviceTier === undefined ? {} : { service_tier: snapshot.serviceTier },
  }
}
