# Mobile sidebar gestures

Touch gestures for the DeepSeek Harness Web UI left sidebar, plus a full-width drawer on phones.

- In drawer mode (an occupied sidebar, frame width below 768px, and no native Windows titlebar), a rightward swipe across the main content moves the sidebar and mask with the finger, then opens or snaps back on release according to travel and velocity.
- An open drawer closes on a leftward swipe across the sidebar, with the same finger tracking and release rules.
- A collapsed rail expands on a rightward swipe of at least 60px. A swipe is claimed only after 16px of horizontal travel that is at least 1.5× the vertical travel, and does not start inside a horizontally scrollable element that can still pan rightward.
- The drawer fills the frame on phones: at viewport widths of 480px and below, and on coarse-pointer devices whose viewport height is 480px or below (landscape phones). Above that it uses the sidebar width preference (264–420px, default 280px), capped to leave at least 48px of the frame for the mask; tapping the mask closes the drawer. When the drawer fills the frame, close it with a left swipe, the sidebar collapse toggle, Escape, or by navigating.

Vertical scrolling and horizontally scrolled elements keep native behavior: a gesture that starts on a horizontally scrollable element that can still pan in the swipe direction is left to that element, and a gesture that starts in an input, textarea, select, contenteditable area, or slider is ignored. On coarse-pointer devices the injected CSS marks the drawer column `touch-action: pan-y pinch-zoom` and keeps the workspace section scroller (`[data-sidebar-list-area]`) scrollable directly while the drawer is open, so the workspace list scrolls on touch without waiting for the outer sidebar viewport to reach its end; the outer viewport still scrolls by dragging the navigation area or by scroll chaining. Gesture listeners respond to touch only, so desktop mouse and keyboard behavior is unchanged; the full-width CSS rule applies by viewport width and pointer type on any device. On mobile browsers, start an opening swipe slightly inside the left edge to avoid the browser's own back gesture; installing the Web UI as a PWA avoids that gesture.

The plugin relies on the built-in `ui-layout` and `ui-sidebar` DOM: the frame's `data-sidebar-drawer`, `data-sidebar-collapsed`, `data-sidebar-instant`, and `data-sidebar-swiping` attributes, the `[data-sidebar-mask]`, `[data-shortcut-modal="sidebar"]`, and `[data-sidebar-list-area]` markers, and the `[data-slot="sidebar"]` / `[data-slot="main"]` slot anchors (the frame is the parent of the sidebar column, and the center column is the frame child that contains the main slot). If a future DSH release changes those attributes or structure, the gestures and full-width rule stop matching and the plugin becomes a no-op.

## Install

Install from the custom plugin index, or use **Plugins → Add plugin** with the absolute path to this directory. No configuration is required.

## How it works

The client module injects the `layout` service and registers two effects on the plugin context: an injected stylesheet for the full-width drawer rule and document-level touch listeners. On release it waits one animation frame and checks the frame's current collapsed state before calling `ctx.layout.toggleSidebar()`, so it does not toggle twice when the layout already handled the gesture. If the frame gains `data-sidebar-swiping` during a drag, a layout with its own swipe implementation is present; the plugin then stops writing styles and lets the layout finish the gesture, so that implementation's behavior takes precedence.

## Limits

- Gestures begin inside the main content for opening and inside the sidebar for closing; a swipe that starts on the header opener, another overlay, or an input control is ignored.
- The full-width rule applies while the sidebar is a drawer. At 481–767px on a non-coarse-pointer or tall viewport the drawer keeps the layout width and leaves at least 48px of the mask exposed for tap-outside dismissal; at 768px and above the sidebar is a normal column.
- The drawer is rendered by `ui-layout`; this plugin does not change focus trapping, Escape handling, or navigation-close behavior.
- On mobile browsers the system back gesture can win near the screen edge; start opening swipes slightly inside the left edge, or use the installed PWA.
