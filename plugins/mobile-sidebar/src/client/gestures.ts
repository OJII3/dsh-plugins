import {
  classifyMove,
  drawerProgress,
  pruneSamples,
  releaseVelocity,
  shouldExpandRail,
  shouldToggleDrawer,
  type SwipeSample,
} from './gesture-logic.ts'
import type { LayoutService } from './layout.ts'

type SwipeMode = 'open-drawer' | 'close-drawer' | 'open-rail'

export interface SidebarElements {
  frame: HTMLElement
  centerCol: HTMLElement
  sidebarCol: HTMLElement
  sidebarSlot: HTMLElement
  mask: HTMLElement | null
}

interface Gesture {
  identifier: number
  startX: number
  startY: number
  dragging: boolean
  samples: SwipeSample[]
  mode: SwipeMode
  frame: HTMLElement
  centerCol: HTMLElement
  sidebarCol: HTMLElement
  mask: HTMLElement | null
  target: EventTarget | null
  width: number
  native: boolean
  nativeObserver: MutationObserver | null
}

const SETTLE_TIMEOUT_MS = 250
const IGNORED_TARGET_SELECTOR = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="slider"]'

export function resolveSidebarElements(doc: Document): SidebarElements | null {
  const sidebarSlot = doc.querySelector<HTMLElement>('[data-slot="sidebar"]')
  const sidebarCol = sidebarSlot?.parentElement ?? null
  if (sidebarSlot === null || sidebarCol === null) return null
  const frame = sidebarCol.parentElement
  if (frame === null) return null
  const mainSlot = frame.querySelector<HTMLElement>('[data-slot="main"]')
  let centerCol = mainSlot?.parentElement ?? null
  while (centerCol !== null && centerCol !== frame && centerCol.parentElement !== frame) centerCol = centerCol.parentElement
  if (centerCol === null || centerCol === frame) return null
  return {
    frame,
    centerCol,
    sidebarCol,
    sidebarSlot,
    mask: frame.querySelector<HTMLElement>('[data-sidebar-mask]'),
  }
}

function isElement(target: EventTarget | null): target is Element {
  return target !== null && typeof target === 'object' && 'nodeType' in target && (target as Node).nodeType === 1
}

function containsTarget(boundary: HTMLElement, target: EventTarget | null): boolean {
  return target !== null && typeof target === 'object' && 'nodeType' in target && boundary.contains(target as Node)
}

function isIgnoredTarget(target: EventTarget | null): boolean {
  return isElement(target) && target.closest(IGNORED_TARGET_SELECTOR) !== null
}

function findTouch(list: TouchList, identifier: number): Touch | undefined {
  return Array.from(list).find(touch => touch.identifier === identifier)
}

function swipePansScroll(target: EventTarget | null, boundary: HTMLElement, direction: 1 | -1): boolean {
  let node = isElement(target) ? target : null
  while (node !== null && node !== boundary) {
    if (node.scrollWidth > node.clientWidth) {
      const overflowX = getComputedStyle(node).overflowX
      if (overflowX === 'auto' || overflowX === 'scroll') {
        const pans = direction === 1
          ? node.scrollLeft > 0
          : node.scrollLeft < node.scrollWidth - node.clientWidth
        if (pans) return true
      }
    }
    node = node.parentElement
  }
  return false
}

export function installSidebarGestures(doc: Document, layout: LayoutService): () => void {
  const win = doc.defaultView
  if (win === null) return () => {}
  const view = win

  let gesture: Gesture | null = null
  let cancelSettling: (() => void) | null = null

  const now = (): number => view.performance.now()

  const attachMove = (): void => {
    doc.addEventListener('touchmove', onTouchMove, { passive: false })
    doc.addEventListener('touchend', onTouchEnd)
    doc.addEventListener('touchcancel', onTouchCancel)
  }

  const detachMove = (): void => {
    doc.removeEventListener('touchmove', onTouchMove)
    doc.removeEventListener('touchend', onTouchEnd)
    doc.removeEventListener('touchcancel', onTouchCancel)
  }

  const stopNativeWatch = (current: Gesture): void => {
    current.nativeObserver?.disconnect()
    current.nativeObserver = null
  }

  const abortGesture = (): void => {
    if (gesture !== null) stopNativeWatch(gesture)
    gesture = null
    detachMove()
  }

  const applyStyles = (current: Gesture, progress: number): void => {
    current.sidebarCol.style.transition = 'none'
    current.sidebarCol.style.visibility = 'visible'
    current.sidebarCol.style.transform = `translateX(${(progress - 1) * 100}%)`
    if (current.mask !== null) {
      current.mask.style.transition = 'none'
      current.mask.style.opacity = String(progress)
    }
  }

  const restoreTransition = (current: Gesture): void => {
    current.sidebarCol.style.removeProperty('transition')
    current.mask?.style.removeProperty('transition')
  }

  const clearStyles = (current: Gesture): void => {
    current.sidebarCol.style.removeProperty('transition')
    current.sidebarCol.style.removeProperty('transform')
    current.sidebarCol.style.removeProperty('visibility')
    current.mask?.style.removeProperty('transition')
    current.mask?.style.removeProperty('opacity')
  }

  const settle = (current: Gesture, toggle: boolean, wantOpen: boolean): void => {
    cancelSettling?.()
    cancelSettling = null
    restoreTransition(current)
    if (!toggle) {
      clearStyles(current)
      return
    }
    const frame = current.frame
    const stateMatches = (): boolean => !frame.hasAttribute('data-sidebar-collapsed') === wantOpen
    let frameHandle: number | null = null
    let timer: number | null = null
    let observer: MutationObserver | null = null
    let done = false
    const finish = (): void => {
      if (done) return
      done = true
      if (frameHandle !== null) view.cancelAnimationFrame(frameHandle)
      if (timer !== null) view.clearTimeout(timer)
      observer?.disconnect()
      clearStyles(current)
      if (cancelSettling === finish) cancelSettling = null
    }
    cancelSettling = finish
    frameHandle = view.requestAnimationFrame(() => {
      frameHandle = null
      if (!stateMatches()) layout.toggleSidebar()
      if (stateMatches()) {
        frameHandle = view.requestAnimationFrame(() => {
          frameHandle = null
          finish()
        })
        return
      }
      observer = new view.MutationObserver(() => {
        if (stateMatches()) finish()
      })
      observer.observe(frame, { attributes: true, attributeFilter: ['data-sidebar-collapsed'] })
      timer = view.setTimeout(finish, SETTLE_TIMEOUT_MS)
    })
  }

  function onTouchStart(event: TouchEvent): void {
    if (gesture !== null || event.touches.length > 1) return
    const touch = event.changedTouches[0]
    if (touch === undefined) return
    const elements = resolveSidebarElements(doc)
    if (elements === null) return
    const { frame, centerCol, sidebarCol, sidebarSlot, mask } = elements
    if (sidebarSlot.firstElementChild === null) return
    const drawer = frame.hasAttribute('data-sidebar-drawer')
    const collapsed = frame.hasAttribute('data-sidebar-collapsed')
    let mode: SwipeMode
    if (drawer && !collapsed) {
      if (!containsTarget(sidebarCol, event.target) || isIgnoredTarget(event.target)) return
      mode = 'close-drawer'
    } else if (collapsed) {
      if (!containsTarget(centerCol, event.target) || isIgnoredTarget(event.target)) return
      mode = drawer ? 'open-drawer' : 'open-rail'
    } else {
      return
    }
    if (drawer && frame.hasAttribute('data-sidebar-instant')) frame.removeAttribute('data-sidebar-instant')
    cancelSettling?.()
    cancelSettling = null
    const current: Gesture = {
      identifier: touch.identifier,
      startX: touch.clientX,
      startY: touch.clientY,
      dragging: false,
      samples: [{ x: touch.clientX, at: now() }],
      mode,
      frame,
      centerCol,
      sidebarCol,
      mask,
      target: event.target,
      width: sidebarCol.getBoundingClientRect().width,
      native: false,
      nativeObserver: null,
    }
    if (drawer) {
      const observer = new view.MutationObserver(() => {
        if (!frame.hasAttribute('data-sidebar-swiping')) return
        current.native = true
        stopNativeWatch(current)
        restoreTransition(current)
      })
      observer.observe(frame, { attributes: true, attributeFilter: ['data-sidebar-swiping'] })
      current.nativeObserver = observer
    }
    gesture = current
    attachMove()
  }

  function onTouchMove(event: TouchEvent): void {
    const current = gesture
    if (current === null || current.native) return
    const touch = findTouch(event.changedTouches, current.identifier)
    if (touch === undefined) return
    const dx = touch.clientX - current.startX
    const dy = touch.clientY - current.startY
    const closing = current.mode === 'close-drawer'
    if (!current.dragging) {
      const intent = classifyMove(closing, dx, dy)
      if (intent === 'vertical' || intent === 'opposite') {
        abortGesture()
        return
      }
      if (intent === 'pending') return
      if (swipePansScroll(current.target, closing ? current.sidebarCol : current.centerCol, closing ? -1 : 1)) {
        abortGesture()
        return
      }
      current.dragging = true
    }
    event.preventDefault()
    if (current.mode === 'open-rail') return
    const at = now()
    current.samples.push({ x: touch.clientX, at })
    pruneSamples(current.samples, at)
    const width = current.sidebarCol.getBoundingClientRect().width
    if (width <= 0) return
    current.width = width
    applyStyles(current, drawerProgress(closing, dx, width))
  }

  function onTouchEnd(event: TouchEvent): void {
    const current = gesture
    if (current === null) return
    const touch = findTouch(event.changedTouches, current.identifier)
    if (touch === undefined) return
    gesture = null
    detachMove()
    stopNativeWatch(current)
    if (current.native) return
    const dx = touch.clientX - current.startX
    const dy = touch.clientY - current.startY
    if (current.mode === 'open-rail') {
      if (current.dragging && shouldExpandRail(dx, dy)) settle(current, true, true)
      return
    }
    if (!current.dragging) return
    const closing = current.mode === 'close-drawer'
    const progress = drawerProgress(closing, dx, current.width)
    const velocity = releaseVelocity(current.samples, now())
    settle(current, shouldToggleDrawer(closing, progress, velocity), !closing)
  }

  function onTouchCancel(): void {
    const current = gesture
    if (current === null) return
    gesture = null
    detachMove()
    stopNativeWatch(current)
    if (current.native) return
    if (current.dragging) settle(current, false, false)
  }

  doc.addEventListener('touchstart', onTouchStart, { passive: true })
  return () => {
    doc.removeEventListener('touchstart', onTouchStart)
    if (gesture !== null) {
      const current = gesture
      gesture = null
      detachMove()
      stopNativeWatch(current)
      if (current.dragging && !current.native) {
        restoreTransition(current)
        clearStyles(current)
      }
    }
    cancelSettling?.()
    cancelSettling = null
  }
}
