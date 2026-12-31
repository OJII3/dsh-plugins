import { createCore } from './core/runtime.js'
import type { CreateHubDeps, HubRuntime } from './core/types.js'

export { SCOPE } from './core/constants.js'
export { HubError } from './core/util.js'
export type { CredentialsService, CreateHubDeps, HubRuntime } from './core/types.js'

export function createHub(deps: CreateHubDeps): HubRuntime {
  return createCore(deps)
}
