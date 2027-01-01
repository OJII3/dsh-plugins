# LLM providers

Adds the ChatGPT LLM provider component to DeepSeek Harness in a single bundle: a provider card for **Settings → Models** preconfigured with ChatGPT models and the built-in **Sign in with ChatGPT** flow.

The bundle inserts a `chatgpt` row and ships the component at the `@ojii3/dsh-plugin-llm-providers/chatgpt` subpath export.

## Install

Install from the [custom plugin index](https://raw.githubusercontent.com/OJii3/dsh-plugins/main/index.json) or with **Plugins → Add plugin** using the absolute path to this directory, then enable the inserted `chatgpt` row.

## ChatGPT provider

The ChatGPT component wraps the shipped `@deepseek-ai/dsh-llm-pi-ai/provider` plugin and supplies the `openai` route itself, so the row's schema is the pi-ai profile form the Models page recognizes. The bundle inserts its provider row with the preconfigured ChatGPT profile. No configuration is required; the inserted `chatgpt` row is enabled when the bundle is enabled.

### What it adds

- Provider route: `openai`
- Display name: `ChatGPT`
- Models: `chat-latest`, `gpt-6-luna`, `gpt-6.1-terra`, `gpt-6.3-astra`, with text and image input
- Sign-in: the built-in `Continue with ChatGPT` / **Sign in with ChatGPT** flow, the **Signed in with ChatGPT** row mark, sign-out, and the **Manage usage** link. The sign-in controls appear when the card is opened with **Edit**; the collapsed row shows only the **Signed in with ChatGPT** mark.

Enabling this component replaces any existing `llm-pi-ai.providers.openai` profile; disabling or removing the row restores it.

### Sign in with ChatGPT

The sign-in uses DSH's shipped `llm-pi-ai` flow and stores the grant at the `llm-pi-ai/openai` credential record. Eligibility, plan limits, and the [Sign in with ChatGPT Terms](https://openai.com/policies/sign-in-with-chatgpt-terms/) belong to OpenAI. Signing out deletes the stored record.

Requests go to `https://api.openai.com/v1`. The ChatGPT plan's usage settings are at `https://chatgpt.com/settings/usage`.

The inserted row makes the `openai` route active before anyone signs in, so the Models page treats the provider as usable on a fresh profile and the first-run DeepSeek setup card may not appear. Sign in from **Settings → Models → ChatGPT → Edit → Continue with ChatGPT**.

### ChatGPT limits

- Requires DSH `^0.4.1-alpha.1` and depends on the shipped `@deepseek-ai/dsh-llm-pi-ai/provider` export and its profile fields, so a DSH minor update may break it.
- This component does not configure the `openai-codex` route; use the built-in `openai-codex` provider card for that route.
