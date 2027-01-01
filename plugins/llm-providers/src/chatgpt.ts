import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { Config as ProviderConfig, apply as applyProvider, inject } from '@deepseek-ai/dsh-llm-pi-ai/provider'
import type { ProviderRowConfig } from '@deepseek-ai/dsh-llm-pi-ai'

export { inject }
export const name = 'chatgpt-provider'

// The Models page recognizes a pi-ai provider row only when the row's schema
// carries exactly the profile fields. The shipped provider row also declares
// the route key, so this wrapper hides it and supplies the route itself.
const profileFields: Record<string, any> = { ...(ProviderConfig.dict as Record<string, any>) }
delete profileFields['provider']

export const Config = z.object(profileFields)

export function apply(ctx: Context, config: Record<string, unknown>): void {
  applyProvider(ctx, { ...config, provider: 'openai' } as unknown as ProviderRowConfig)
}
