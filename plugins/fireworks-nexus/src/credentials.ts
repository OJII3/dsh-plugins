/** Credential resolution for the Fireworks Nexus route. */

import type { Context } from '@deepseek-ai/cordis'
import { credentialRef, normalizeApiKey, resolveCredentialRef } from '@deepseek-ai/dsh-credentials'
import { LlmError } from '@deepseek-ai/dsh-llm'
import { DEFAULT_API_KEY_ENV, FALLBACK_API_KEY_ENV, ROUTE } from './models.ts'

/** Resolve and validate the route API key without ever echoing its value. */
export async function resolveFireworksApiKey(ctx: Context, apiKeyEnv: string): Promise<string> {
  let ref
  try {
    ref = credentialRef(apiKeyEnv)
  } catch (error) {
    throw new LlmError('Fireworks Nexus: apiKeyEnv must be a credential reference name', 'INVALID_CONFIG', { cause: error })
  }
  let raw = await resolveCredentialRef(ctx, ref)
  if (raw === undefined && apiKeyEnv === DEFAULT_API_KEY_ENV) {
    raw = await resolveCredentialRef(ctx, credentialRef(FALLBACK_API_KEY_ENV))
  }
  if (raw === undefined) {
    const names = apiKeyEnv === DEFAULT_API_KEY_ENV
      ? `${DEFAULT_API_KEY_ENV} or ${FALLBACK_API_KEY_ENV}`
      : apiKeyEnv
    throw new LlmError(
      `Fireworks Nexus: no API key for provider route "${ROUTE}"; set ${names} through the credentials service or the launching environment`,
      'MISSING_CREDENTIAL',
    )
  }
  const checked = normalizeApiKey(raw)
  if (!checked.ok) {
    throw new LlmError(
      checked.reason === 'empty'
        ? `Fireworks Nexus: the API key resolved from ${apiKeyEnv} is blank`
        : `Fireworks Nexus: the API key resolved from ${apiKeyEnv} contains characters no HTTP header can carry`,
      checked.reason === 'empty' ? 'MISSING_CREDENTIAL' : 'INVALID_CREDENTIAL',
    )
  }
  return checked.value
}
