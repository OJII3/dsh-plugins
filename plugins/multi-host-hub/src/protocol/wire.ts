/** Official DSH wire constants mirrored as literals for the unbundled Host build. */
type GatewayStreamProtocol = typeof import('@deepseek-ai/dsh-api-gateway/stream-protocol')
type FileUploadProtocol = typeof import('@deepseek-ai/dsh-client-file-upload/src/protocol.ts')

export type {
  RemoteEventAgentId,
  RemoteEventClientId,
  RemoteEventDownlinkFrame,
  RemoteEventEmitFrame,
  RemoteEventId,
  RemoteEventResult,
  RemoteStreamClientMessage,
  RemoteStreamServerMessage,
} from '@deepseek-ai/dsh-api-gateway/stream-protocol'

export const REMOTE_STREAM_MUX_PATH: GatewayStreamProtocol['REMOTE_STREAM_MUX_PATH'] = '/api/remote.mux'
export const REMOTE_EVENT_STREAM_ENDPOINT: GatewayStreamProtocol['REMOTE_EVENT_STREAM_ENDPOINT'] = '$events'
export const REMOTE_EVENT_RESULT_ENDPOINT: GatewayStreamProtocol['REMOTE_EVENT_RESULT_ENDPOINT'] = '$events/result'
export const REMOTE_EVENT_STREAM_PAYLOAD: GatewayStreamProtocol['REMOTE_EVENT_STREAM_PAYLOAD'] = { args: {} }
export const REMOTE_EVENT_STREAM_READY: GatewayStreamProtocol['REMOTE_EVENT_STREAM_READY'] = { type: 'ready' }
export const FILE_UPLOAD_PATH: FileUploadProtocol['FILE_UPLOAD_PATH'] = '/api/session/uploadFileBinary'
