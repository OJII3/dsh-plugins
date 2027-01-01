# ChatGPT provider

Adds a **ChatGPT** provider card to **Settings → Models** with ChatGPT models and the built-in **Sign in with ChatGPT** flow. The plugin is a configuration-only bundle: it inserts one provider row for the shipped `@deepseek-ai/dsh-llm-pi-ai/provider` plugin, so it adds no code and no dependencies.

## Install

Install from the [custom plugin index](https://raw.githubusercontent.com/OJii3/dsh-plugins/main/index.json) or with **Plugins → Add plugin** using the absolute path to this directory. No configuration is required; the inserted `chatgpt` row is enabled when the bundle is enabled.

## What it adds

- Provider route: `openai` (the shipped `llm-pi-ai` route that carries the Sign in with ChatGPT flow)
- Display name: `ChatGPT`
- Models: `chat-latest`, `gpt-6-luna`, `gpt-6.1-terra`, `gpt-6.3-astra`, with text and image input
- Sign-in: the built-in `Continue with ChatGPT` / **Sign in with ChatGPT** flow, the **Signed in with ChatGPT** row mark, sign-out, and the **Manage usage** link. The sign-in controls appear when the card is opened with **Edit**; the collapsed row shows only the **Signed in with ChatGPT** mark.

The provider row is a normal `llm-pi-ai` provider row, so the Models page opens it as a pi-ai card and edits its fields. The provider row runs after the `llm-pi-ai` adapter row in composition order, so while it is enabled it replaces the whole `llm-pi-ai.providers.openai` profile from lower layers; that profile's `apiKeyEnv`, `baseURL`, `headers`, `modelOverrides`, and other fields are not inherited. Disabling or removing this bundle restores that profile. An edit made to the `chatgpt` row stays in the profile patch and is ignored once the row is gone.

## Sign in with ChatGPT

The sign-in uses DSH's shipped `llm-pi-ai` flow, which names this installation to OpenAI through `$DSH_HOME/agent-host-id` and stores the resulting grant at the `llm-pi-ai/openai` credential record. The shipped base bundle enables `chatGptSignIn`; a deployment that turns it off in a later patch layer removes the sign-in. Eligibility, plan limits, and the [Sign in with ChatGPT Terms](https://openai.com/policies/sign-in-with-chatgpt-terms/) belong to OpenAI. Signing out deletes the stored `llm-pi-ai/openai` record.

Requests use the OpenAI Responses API at `https://api.openai.com/v1` through the shipped adapter. The ChatGPT plan's usage settings are at `https://chatgpt.com/settings/usage`.

The inserted row makes the `openai` route active before anyone signs in, so the Models page treats the provider as usable on a fresh profile and the first-run DeepSeek setup card may not appear. Sign in from **Settings → Models → ChatGPT → Edit → Continue with ChatGPT**.

## Limits

- Requires DSH `^0.4.1-alpha.1`, which ships the provider-row plugin and the Sign in with ChatGPT flow. It was verified on `0.4.1-alpha.1` and depends on the shipped `@deepseek-ai/dsh-llm-pi-ai/provider` export and its profile fields, so a DSH minor update may break it.
- The plugin has no custom UI or code; all behavior comes from the shipped `llm-pi-ai` adapter and the Models page.
- The provider route id is `openai`; only the display name is `ChatGPT`. Sessions, model selection, and the credential record therefore use `openai`.
- This plugin does not configure the `openai-codex` route (the ChatGPT plan through the `chatgpt.com` backend); use the built-in `openai-codex` provider card for that route.
- Editing the provider in the Models page writes to the inserted row's settings namespace, not to the `llm-pi-ai.providers` dictionary.
