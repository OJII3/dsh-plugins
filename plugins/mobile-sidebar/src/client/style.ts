export const FULL_WIDTH_MAX_PX = 480
export const STYLE_ATTRIBUTE = 'data-dsh-mobile-sidebar'

export function mobileSidebarStyle(): string {
  return `@media (max-width: ${FULL_WIDTH_MAX_PX}px), (pointer: coarse) and (max-height: ${FULL_WIDTH_MAX_PX}px) {
  [data-sidebar-drawer] > [data-sidebar-mask] + div { width: 100% !important; }
  [data-sidebar-drawer] [data-shortcut-modal="sidebar"] { width: 100% !important; }
}
@media (pointer: coarse) {
  [data-sidebar-drawer] > [data-sidebar-mask] + div { touch-action: pan-y pinch-zoom; }
  [data-sidebar-drawer]:not([data-sidebar-collapsed]) [data-sidebar-list-area] { overflow-y: auto !important; }
}`
}

export function installMobileSidebarStyle(doc: Document): () => void {
  const style = doc.createElement('style')
  style.setAttribute(STYLE_ATTRIBUTE, '')
  style.textContent = mobileSidebarStyle()
  const parent = doc.head ?? doc.documentElement
  parent.appendChild(style)
  return () => { style.remove() }
}
