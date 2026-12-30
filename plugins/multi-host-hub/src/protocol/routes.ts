/** Shared HTTP paths and transport marker for the multi-host hub. */
export const API_ROOT = '/api/multi-host-hub'

/** Route suffixes below `API_ROOT`. */
export const ROUTE_PATHS = {
  hosts: '/hosts',
  aggregate: '/aggregate',
  oauthCallback: '/oauth/callback',
  session: '/session',
  sessionFollow: '/session/follow',
  workspace: '/workspace',
  transportSessions: '/transport/sessions',
  transportRpc: '/transport/rpc',
  transportStream: '/transport/stream',
  transportStreamItem: '/transport/stream/item',
  transportStreamEnd: '/transport/stream/end',
  transportUpload: '/transport/upload',
} as const

export const HOSTS_PATH = `${API_ROOT}${ROUTE_PATHS.hosts}`
export const AGGREGATE_PATH = `${API_ROOT}${ROUTE_PATHS.aggregate}`
export const OAUTH_CALLBACK_PATH = `${API_ROOT}${ROUTE_PATHS.oauthCallback}`
export const SESSION_PATH = `${API_ROOT}${ROUTE_PATHS.session}`
export const SESSION_FOLLOW_PATH = `${API_ROOT}${ROUTE_PATHS.sessionFollow}`
export const WORKSPACE_PATH = `${API_ROOT}${ROUTE_PATHS.workspace}`
export const TRANSPORT_SESSIONS_PATH = `${API_ROOT}${ROUTE_PATHS.transportSessions}`
export const TRANSPORT_RPC_PATH = `${API_ROOT}${ROUTE_PATHS.transportRpc}`
export const TRANSPORT_STREAM_PATH = `${API_ROOT}${ROUTE_PATHS.transportStream}`
export const TRANSPORT_STREAM_ITEM_PATH = `${API_ROOT}${ROUTE_PATHS.transportStreamItem}`
export const TRANSPORT_STREAM_END_PATH = `${API_ROOT}${ROUTE_PATHS.transportStreamEnd}`
export const TRANSPORT_UPLOAD_PATH = `${API_ROOT}${ROUTE_PATHS.transportUpload}`

/** Global marker set by the injected transport script. */
export const TRANSPORT_MARKER = '__DSH_MULTI_HOST_TRANSPORT__'
