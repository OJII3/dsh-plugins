# Project model memory

Remembers the model explicitly chosen in each DSH Workspace and selects it automatically when a new or blank session starts in that workspace.

Install from the [custom plugin index](https://raw.githubusercontent.com/OJII3/dsh-plugins/main/index.json) or with **Plugins > Add plugin** using the absolute path to this directory.

## Behavior

- When a session attached to a workspace records an explicit model selection, the plugin stores that selection for the workspace. An unchanged selection is not written again.
- A request header updates the remembered model only when it matches the session's latest explicit model selection and that selection was not applied by this plugin. A request that only used the default model does not pin the workspace, and a session that used an older plugin-applied model does not overwrite a newer remembered model.
- A new session, or a blank session with no recorded model choice, request, or started turn, inherits the workspace's remembered model. A blank session whose only choice is one this plugin applied is updated when the workspace's remembered model changes, including when the session is reused or resumed.
- The plugin does not apply a remembered model to a session that has a user choice, a started turn, or a request. Sessions not attached to a workspace are left untouched.
- Before applying a remembered model, the plugin checks the provider catalog. A model that is no longer available is skipped, so the session keeps its default model. Catalog check errors are not cached as unavailable.
- Removing a workspace forgets its remembered model and the plugin's applied-model markers for its sessions. Stale workspace and applied records are removed when the plugin starts and whenever the workspace registry becomes active. Permanently deleting a session removes the plugin's record of a model it applied to that session. A marker for a session deleted while the plugin was not running can remain until its workspace is removed.
- Turning the plugin off stops new sessions from inheriting remembered models. The plugin's storage domain remains on disk until removed.

The plugin needs the storage domain, session projection, and LLM services. When no workspace registry is mounted, the plugin performs no saves or model changes for sessions.
