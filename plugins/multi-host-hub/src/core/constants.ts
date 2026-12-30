/** Credential-record scope owned by this plugin. */
export const SCOPE = 'multi-host-hub'

export const MAX_OUTPUT_SESSIONS = 500
export const MAX_READ_RECORDS = 2000
export { AGGREGATE_CACHE_MS } from '../protocol/contracts.js'
export const MAX_REQUEST_BYTES = 16384
export const MAX_SESSION_REQUEST_BYTES = 256 * 1024
export const MAX_PROMPT_LENGTH = 100000
export const MAX_FOLLOW_PENDING_FRAMES = 1000
export const READ_THROUGH_TURN = 2147483647
export const OAUTH_FLOW_TTL_MS = 10 * 60 * 1000
export const OAUTH_REFRESH_MARGIN_MS = 60 * 1000
export const MAX_PENDING_FLOWS = 50
