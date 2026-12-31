export const CSS = String.raw`
.mhh-page {
  display: flex;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-base);
  font-size: 14px;
  line-height: 1.6;
}
.mhh-scroll {
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  scrollbar-gutter: stable;
  --dsh-scrollbar-width: 9px;
  --dsh-scrollbar-thumb-border: 2px;
}
.mhh-content {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 18px;
  max-width: calc(960px + 2 * clamp(24px, 4vw, 48px));
  min-height: 100%;
  margin: 0 auto;
  padding: 0 clamp(24px, 4vw, 48px) 48px;
}
.mhh-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding-top: 28px;
}
html[data-platform='darwin'] .mhh-heading {
  padding-top: calc(28px + var(--dsh-frame-top-clearance, 0px));
}
.mhh-title {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 100%;
  margin: 0;
  font-size: 20px;
  line-height: 28px;
  font-weight: 500;
}
.mhh-heading-actions {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.mhh-btn {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 32px;
  padding: 0 12px;
  border: 0.5px solid transparent;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsh-button-outline-color, var(--dsw-alias-border-l3));
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  white-space: nowrap;
  cursor: pointer;
}
.mhh-btn:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}
.mhh-btn:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
.mhh-btn-primary {
  border-color: transparent;
  background: var(--dsw-alias-button-primary-fill);
  box-shadow: none;
  color: var(--dsw-alias-label-primary-foreground);
}
.mhh-btn-danger {
  box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-state-error-primary);
  --dsh-button-outline-color: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
}
.mhh-btn-small {
  height: 28px;
  padding: 0 10px;
  font-size: 12px;
  line-height: 18px;
}
@media (hover: hover) {
  .mhh-btn:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }
  .mhh-btn-primary:hover:not(:disabled) {
    background: var(--dsw-alias-button-primary-hover);
  }
}
.mhh-btn:active:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-active);
}
.mhh-activity {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-state-success-primary);
}
.mhh-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent);
  border-radius: var(--dsw-radius-sm);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent);
  font-size: 13px;
  line-height: 20px;
}
.mhh-banner > span:first-child {
  min-width: 0;
  overflow-wrap: anywhere;
}
.mhh-detail {
  color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere;
}
.mhh-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.mhh-section-title {
  margin: 0;
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
}
.mhh-empty {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  padding: 16px;
  border: 0.5px dashed var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md);
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
}
.mhh-empty-title {
  margin: 0;
  font-size: 14px;
  line-height: 20px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}
.mhh-empty-text {
  margin: 0;
  overflow-wrap: anywhere;
}
.mhh-loading {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
}
.mhh-form {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-width: 640px;
  padding: 16px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
}
.mhh-form-title {
  margin: 0;
  font-size: 14px;
  line-height: 20px;
  font-weight: 500;
}
.mhh-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.mhh-field-label {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.mhh-input {
  box-sizing: border-box;
  width: 100%;
  height: 34px;
  padding: 0 10px;
  border: 0.5px solid var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 14px;
  line-height: 22px;
}
.mhh-input::placeholder {
  color: var(--dsw-alias-label-tertiary);
}
.mhh-input:focus-visible {
  outline: none;
  border-color: var(--dsw-alias-state-business-primary);
}
.mhh-help {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.mhh-form-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.mhh-form-error {
  margin: 0;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.mhh-host-list {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
}
.mhh-host-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
}
.mhh-host-main {
  display: flex;
  flex: 1 1 200px;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.mhh-host-name {
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  line-height: 20px;
  overflow-wrap: anywhere;
}
.mhh-host-url {
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.mhh-host-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.mhh-confirm {
  display: flex;
  flex: 1 1 100%;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.mhh-host-access {
  display: flex;
  flex: 1 1 100%;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.mhh-section-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.mhh-badge {
  display: inline-flex;
  flex: none;
  align-items: center;
  height: 20px;
  padding: 0 8px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 16px;
  font-weight: 500;
  white-space: nowrap;
}
.mhh-badge-success {
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, transparent);
  color: var(--dsw-alias-state-success-primary);
}
@media (max-width: 767px) {
  .mhh-content {
    padding-inline: 20px;
  }
}
@media (pointer: coarse) {
  .mhh-input {
    font-size: 16px;
    height: 38px;
  }
  .mhh-btn {
    height: 36px;
  }
  .mhh-btn-small {
    height: 32px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .mhh-btn {
    transition: none;
  }
}`

export const SIDEBAR_CSS = String.raw`
.mhs-root {
  --workspace-toolbar-height: 36px;
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  color: var(--dsw-alias-label-primary);
}
.mhs-root.mhs-wide {
  flex: none;
  max-height: 100cqh;
}
.mhs-header {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  height: var(--workspace-toolbar-height);
  padding-left: var(--dsh-sidebar-row-padding);
  margin-right: -4px;
  padding-right: 1px;
  box-sizing: border-box;
  border-radius: var(--dsw-radius-md);
  overflow: hidden;
  color: var(--dsw-alias-label-tertiary);
}
.mhs-header-label {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 45%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: 20px;
}
.mhs-header-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 4px;
}
.mhs-icon-button {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: var(--dsw-radius-sm);
  padding: 0;
  background: transparent;
  cursor: pointer;
  color: var(--dsw-alias-label-secondary);
}
.mhs-icon-button:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}
.mhs-icon-button:focus-visible,
.mhs-action:focus-visible,
.mhs-row:focus-visible,
.mhs-link-button:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -2px;
}
@media (hover: hover) {
  .mhs-icon-button:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}
.mhs-root:not(.mhs-wide) .mhs-header {
  flex-direction: column;
  align-items: flex-start;
  justify-content: flex-start;
  gap: 12px;
  height: auto;
  padding-left: 0;
  margin-right: 0;
  margin-bottom: 12px;
}
.mhs-root:not(.mhs-wide) .mhs-header-actions {
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
}
.mhs-root:not(.mhs-wide) .mhs-icon-button {
  width: 36px;
  height: 36px;
  border-radius: var(--dsw-radius-md);
  color: var(--dsw-alias-label-primary);
}
.mhs-list-area {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: visible;
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
}
.mhs-list-area[data-sidebar-scrollbar-quiet] {
  --dsh-scrollbar-thumb: transparent;
  --dsh-scrollbar-thumb-hover: transparent;
  transition:
    --dsh-scrollbar-thumb 200ms linear 500ms,
    --dsh-scrollbar-thumb-hover 200ms linear 500ms;
}
.mhs-root.mhs-wide .mhs-list-area {
  display: block;
  margin-left: -4px;
  margin-right: calc(2px - var(--dsh-sidebar-inline-padding));
  padding-left: 4px;
  padding-right: calc(var(--dsh-sidebar-inline-padding) - var(--dsh-scrollbar-width) - 2px);
  overflow-x: hidden;
  overflow-y: auto;
  scrollbar-gutter: stable;
}
@container scroll-state(scrollable: bottom) {
  .mhs-root.mhs-wide .mhs-list-area {
    overflow-y: hidden;
  }
}
.mhs-list {
  display: flex;
  flex-direction: column;
  padding-bottom: 16px;
}
.mhs-workspace {
  display: flex;
  flex-direction: column;
}
.mhs-workspace + .mhs-workspace {
  margin-top: 4px;
}
.mhs-row {
  display: flex;
  align-items: center;
  gap: var(--dsh-sidebar-label-gap);
  height: 32px;
  box-sizing: border-box;
  border-radius: var(--dsw-radius-md);
  border-inline: var(--dsh-sidebar-paint-inset) solid transparent;
  background-clip: padding-box;
  padding: 0 8px;
  padding-inline-start: calc(var(--dsh-sidebar-row-padding) - var(--dsh-sidebar-paint-inset));
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
  color: var(--dsw-alias-label-primary);
  text-decoration: none;
}
.mhs-session-row + .mhs-session-row {
  margin-top: 2px;
}
@media (hover: hover) {
  .mhs-row:hover {
    background-color: var(--dsw-alias-interactive-bg-hover);
  }
}
.mhs-session-row.mhs-selected {
  background-color: var(--dsw-alias-interactive-bg-hover);
}
.mhs-row-chevron {
  flex: none;
  display: none;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 20px;
  color: var(--dsw-alias-label-tertiary);
}
.mhs-chevron {
  transition: transform 150ms var(--ds-ease-in-out, ease-in-out);
}
.mhs-chevron-open {
  transform: rotate(90deg);
}
.mhs-row-folder {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 20px;
  color: var(--dsw-alias-label-tertiary);
}
@media (hover: hover) {
  .mhs-workspace-row:hover .mhs-row-chevron,
  .mhs-workspace-row:focus-within .mhs-row-chevron {
    display: inline-flex;
  }
  .mhs-workspace-row:hover .mhs-row-folder,
  .mhs-workspace-row:focus-within .mhs-row-folder {
    display: none;
  }
}
.mhs-folder-active {
  color: var(--dsw-alias-state-business-primary);
}
.mhs-row-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  line-height: 20px;
}
.mhs-row-meta {
  flex: none;
  font-size: 10px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
}
.mhs-row-time {
  flex: none;
  font-size: 10px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
  margin-inline-end: -1px;
}
.mhs-row-actions {
  flex: none;
  display: none;
  align-items: center;
  gap: 4px;
}
@media (hover: hover) {
  .mhs-row:hover .mhs-row-actions,
  .mhs-row:focus-within .mhs-row-actions {
    display: inline-flex;
  }
  .mhs-workspace-row.mhs-has-actions:hover .mhs-row-meta,
  .mhs-workspace-row.mhs-has-actions:focus-within .mhs-row-meta {
    display: none;
  }
}
@media (hover: none) {
  .mhs-row-actions {
    display: inline-flex;
  }
  .mhs-workspace-row.mhs-has-actions .mhs-row-meta {
    display: none;
  }
}
.mhs-action {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  margin: 0 -2px;
  border: none;
  border-radius: var(--dsw-radius-xs);
  padding: 0;
  background: transparent;
  cursor: pointer;
  color: var(--dsw-alias-label-tertiary);
}
.mhs-action:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}
@media (hover: hover) {
  .mhs-action:hover:not(:disabled) {
    color: var(--dsw-alias-label-primary);
  }
}
.mhs-status {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  width: auto;
  min-width: 16px;
  height: 20px;
}
.mhs-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dsw-alias-state-idle-primary);
}
.mhs-dot-running {
  background: var(--dsw-alias-state-business-primary);
}
.mhs-dot-pending,
.mhs-dot-unread {
  background: var(--dsw-alias-state-warn-primary);
}
.mhs-dot-failed {
  background: var(--dsw-alias-state-error-primary);
}
.mhs-confirm {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 4px 8px 6px calc(var(--dsh-sidebar-row-padding) - var(--dsh-sidebar-paint-inset));
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.mhs-confirm-text {
  flex: 1 1 100%;
  min-width: 0;
  overflow-wrap: anywhere;
}
.mhs-link-button {
  flex: none;
  display: inline-flex;
  align-items: center;
  min-height: 24px;
  padding: 0 4px;
  border: none;
  border-radius: var(--dsw-radius-xs);
  background: transparent;
  color: var(--dsw-alias-state-business-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}
.mhs-link-button:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}
.mhs-link-button.mhs-danger {
  color: var(--dsw-alias-state-error-primary);
}
@media (hover: hover) {
  .mhs-link-button:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}
.mhs-notices {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.mhs-empty {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  padding: 12px;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
}
.mhs-empty-title {
  margin: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
}
.mhs-empty-text {
  margin: 0;
  overflow-wrap: anywhere;
}
.mhs-loading {
  margin: 0;
  padding: 4px calc(var(--dsh-sidebar-row-padding) - var(--dsh-sidebar-paint-inset));
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.mhs-inline-error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 4px calc(var(--dsh-sidebar-row-padding) - var(--dsh-sidebar-paint-inset));
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.mhs-inline-error-detail {
  color: var(--dsw-alias-label-tertiary);
}
.mhs-host-errors,
.mhs-host-warnings {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 4px calc(var(--dsh-sidebar-row-padding) - var(--dsh-sidebar-paint-inset));
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.mhs-host-errors {
  color: var(--dsw-alias-state-error-primary);
}
.mhs-host-warnings {
  color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary));
}
.mhs-host-error {
  color: var(--dsw-alias-state-error-primary);
}
.mhs-host-warning {
  color: var(--dsw-alias-state-warn-label, var(--dsw-alias-state-warn-primary));
}
.mhs-remote-session {
  color: var(--dsw-alias-label-primary);
}
@media (pointer: coarse) {
  .mhs-row {
    height: 36px;
  }
  .mhs-action {
    width: 28px;
    height: 28px;
  }
  .mhs-root:not(.mhs-wide) .mhs-icon-button {
    width: 36px;
    height: 36px;
  }
  .mhs-link-button {
    min-height: 32px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .mhs-chevron {
    transition: none;
  }
  .mhs-list-area[data-sidebar-scrollbar-quiet] {
    transition: none;
  }
}`

export const SESSION_CSS = String.raw`
.mhsr-page {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-base);
  font-size: 14px;
  line-height: 1.6;
}
.mhsr-header {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 12px clamp(16px, 3vw, 28px);
  border-bottom: 0.5px solid var(--dsw-alias-border-l3);
}
.mhsr-heading {
  display: flex;
  flex: 1 1 200px;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.mhsr-title {
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 15px;
  line-height: 22px;
  font-weight: 500;
}
.mhsr-host {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}
.mhsr-header-actions {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.mhsr-transcript {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  overflow-y: auto;
  padding: 16px clamp(16px, 3vw, 28px);
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
}
.mhsr-notice {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.mhsr-error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.mhsr-message {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.mhsr-user {
  align-items: flex-end;
}
.mhsr-user .mhsr-text {
  max-width: min(100%, 680px);
  padding: 8px 12px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-2);
}
.mhsr-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.mhsr-reasoning {
  padding-left: 8px;
  border-left: 2px solid var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.mhsr-label {
  margin-right: 4px;
  font-weight: 500;
}
.mhsr-tool {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 8px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.mhsr-tool-error {
  border-color: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
}
.mhsr-tool-name {
  font-weight: 500;
}
.mhsr-tool-result {
  max-height: 160px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.mhsr-composer {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px clamp(16px, 3vw, 28px) 16px;
  border-top: 0.5px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-bg-base);
}
.mhsr-input {
  box-sizing: border-box;
  width: 100%;
  min-height: 72px;
  max-height: 240px;
  padding: 8px 10px;
  border: 0.5px solid var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 14px;
  line-height: 22px;
  resize: vertical;
}
.mhsr-input::placeholder {
  color: var(--dsw-alias-label-tertiary);
}
.mhsr-input:focus-visible {
  outline: none;
  border-color: var(--dsw-alias-state-business-primary);
}
.mhsr-composer-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}
.mhsr-button {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 30px;
  padding: 0 12px;
  border: none;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}
.mhsr-button:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}
.mhsr-button-primary {
  background: var(--dsw-alias-button-primary-fill);
  box-shadow: none;
  color: var(--dsw-alias-label-primary-foreground);
}
.mhsr-button-danger {
  box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
}
.mhsr-button:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
@media (hover: hover) {
  .mhsr-button:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }
  .mhsr-button-primary:hover:not(:disabled) {
    background: var(--dsw-alias-button-primary-hover);
  }
}
.mhsr-composer-error {
  margin: 0;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
@media (pointer: coarse) {
  .mhsr-input {
    font-size: 16px;
  }
}`

export const HOST_PICKER_CSS = String.raw`
.mhp-root {
  position: relative;
  display: inline-flex;
  min-width: 0;
  max-width: 100%;
}
.mhp-trigger {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  max-width: min(100%, 240px);
  min-height: 28px;
  padding: 0 8px;
  border: none;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
}
.mhp-trigger[aria-expanded='true'] {
  background: var(--dsw-alias-interactive-bg-hover);
}
.mhp-trigger:disabled {
  cursor: default;
  color: var(--dsw-alias-label-quaternary);
}
.mhp-trigger-icon,
.mhp-trigger-chevron {
  flex: none;
  display: inline-flex;
  align-items: center;
  color: var(--dsw-alias-label-caption);
}
.mhp-trigger-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mhp-trigger-chevron .mhs-chevron {
  transform: rotate(90deg);
}
.mhp-trigger-chevron .mhs-chevron-open {
  transform: rotate(270deg);
}
.mhp-menu {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 30;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 300px;
  max-width: min(320px, calc(100vw - 24px));
  max-height: min(420px, 60vh);
  overflow: auto;
  padding: 6px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  box-shadow: 0 4px 16px color-mix(in srgb, var(--dsw-alias-label-primary) 12%, transparent);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
}
.mhp-menu[hidden] {
  display: none;
}
.mhp-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.mhp-host-row,
.mhp-workspace-row,
.mhp-action {
  box-sizing: border-box;
  border: none;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  cursor: pointer;
}
.mhp-host-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-height: 28px;
  padding: 0 8px;
  text-align: left;
}
.mhp-host-row.mhp-current {
  font-weight: 500;
}
.mhp-host-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mhp-host-count {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 16px;
}
.mhp-workspaces {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-left: 8px;
  min-width: 0;
}
.mhp-workspaces[hidden] {
  display: none;
}
.mhp-workspace-row {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 1px;
  width: 100%;
  padding: 5px 8px;
  text-align: left;
}
.mhp-workspace-row.mhp-current {
  background: var(--dsw-alias-bg-layer-2);
}
.mhp-workspace-title,
.mhp-workspace-path {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mhp-workspace-title {
  font-size: 13px;
  line-height: 18px;
}
.mhp-workspace-path {
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 16px;
}
.mhp-empty {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  padding: 4px 8px 6px;
}
.mhp-empty-text {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}
.mhp-action {
  min-height: 26px;
  padding: 0 8px;
  box-shadow: inset 0 0 0 var(--dsh-hairline-width, 0.5px) var(--dsw-alias-border-l4);
  font-size: 12px;
  line-height: 18px;
}
.mhp-error {
  margin: 0;
  padding: 6px 8px;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}
.mhp-host-row:disabled,
.mhp-workspace-row:disabled,
.mhp-action:disabled {
  cursor: default;
  opacity: 0.4;
}
.mhp-trigger:focus-visible,
.mhp-host-row:focus-visible,
.mhp-workspace-row:focus-visible,
.mhp-action:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
@media (hover: hover) {
  .mhp-trigger:hover:not(:disabled),
  .mhp-host-row:hover:not(:disabled),
  .mhp-workspace-row:hover:not(:disabled),
  .mhp-action:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}
@media (pointer: coarse) {
  .mhp-trigger {
    min-height: 32px;
  }
  .mhp-host-row {
    min-height: 32px;
  }
}
@media (max-width: 600px) {
  .mhp-trigger-label {
    display: none;
  }
}
`
