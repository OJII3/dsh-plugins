/**
 * Host-side multi-host hub facade. The core modules under `core/` persist
 * host entries, monitor remote hosts, authenticate to hosts behind Cloudflare
 * Access, aggregate Session lists and read-state notifications, and expose the
 * `multiHostHub` service.
 */
import { createCore } from './core/runtime.js'
import type { CreateHubDeps, HubRuntime } from './core/types.js'

export { SCOPE } from './core/constants.js'
export { HubError } from './core/util.js'
export type { CredentialsService, CreateHubDeps, HubRuntime } from './core/types.js'

export function createHub(deps: CreateHubDeps): HubRuntime {
  return createCore(deps)
}
