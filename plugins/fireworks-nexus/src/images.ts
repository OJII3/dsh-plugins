/** Deterministic request-image preparation and budget checks for Fireworks Nexus. */

import { contentHasImage, LlmError, offloadedImageText, projectOffloadedImages } from '@deepseek-ai/dsh-llm'
import { requestImageBudgetFailure, uniqueRequestImageRefs } from '@deepseek-ai/dsh-llm/message'
import type {
  ImageAttachmentAccess, ImageAttachmentAccessResolver, LlmResolvedModelInfo, RequestMessage,
} from '@deepseek-ai/dsh-llm'
import { longEdgeDimensions, requestImageDimensions } from '@deepseek-ai/dsh-attachment'
import type { AttachmentStore, ImageAttachmentRef, ImageRequestTarget, RequestImageAttachment } from '@deepseek-ai/dsh-attachment'
import type { ResolvedConfig } from './config.ts'

/** Resolve the request-image target for one source under the route's image limits. */
export function imageRequestTargetFor(snapshot: ResolvedConfig, image: ImageAttachmentRef): ImageRequestTarget {
  const dimensions = requestImageDimensions(image.width, image.height, snapshot.requestImagePixelBudget)
  const capped = longEdgeDimensions(dimensions.width, dimensions.height, snapshot.requestImageMaxDimension)
  return {
    width: capped.width,
    height: capped.height,
    maxImageBytes: snapshot.requestImageMaxBytes,
    imageTargetBytes: snapshot.requestImageLimitBytes,
  }
}

/** Project offloaded images and prepare retained request versions within the route budget. */
export async function prepareImages(
  history: readonly RequestMessage[],
  snapshot: ResolvedConfig,
  model: LlmResolvedModelInfo,
  attachments: AttachmentStore | undefined,
  resolveImageAccess: (attachments: AttachmentStore, ref: ImageAttachmentRef) => ImageAttachmentAccess | undefined,
  signal: AbortSignal | undefined,
): Promise<{ messages: readonly RequestMessage[]; versions: Map<ImageAttachmentRef['attachmentId'], RequestImageAttachment> }> {
  const access: ImageAttachmentAccessResolver = ref =>
    attachments === undefined ? undefined : resolveImageAccess(attachments, ref)
  const messages = projectOffloadedImages(history, ref => offloadedImageText(ref, access(ref)))
  const refs = uniqueRequestImageRefs(messages)
  const versions = new Map<ImageAttachmentRef['attachmentId'], RequestImageAttachment>()
  if (refs.length === 0) return { messages, versions }
  if (model.inputModalities?.includes('image') !== true || attachments === undefined) {
    throw new LlmError('Fireworks Nexus image input requires an image-capable model and the attachment service', 'UNSUPPORTED_CONTENT')
  }
  if (messages.some(message => message.role !== 'user' && message.role !== 'tool' && contentHasImage(message.content))) {
    throw new LlmError('Fireworks Nexus supports images only in user messages and tool results', 'UNSUPPORTED_CONTENT')
  }
  for (const ref of refs) {
    versions.set(ref.attachmentId, await attachments.readImageRequest(ref, imageRequestTargetFor(snapshot, ref), signal))
  }
  const failure = requestImageBudgetFailure(messages, versions, {
    representation: 'base64',
    maxBytes: snapshot.maxRequestImageBytes,
    maxImages: snapshot.maxRequestImages,
    countQuantum: snapshot.imageOffloadCountQuantum,
  }, 'Fireworks Nexus request images exceed the route image budget')
  if (failure !== undefined) throw LlmError.fromFailure(failure)
  return { messages, versions }
}

