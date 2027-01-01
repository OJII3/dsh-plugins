import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { installSidebarGestures, resolveSidebarElements } from './src/client/gestures.ts'
import { installMobileSidebarStyle } from './src/client/style.ts'

const originalGetComputedStyle = globalThis.getComputedStyle

beforeAll(() => {
  ;(globalThis as any).getComputedStyle = (node: any) => ({ overflowX: node?.overflowX ?? 'visible' })
})

afterAll(() => {
  ;(globalThis as any).getComputedStyle = originalGetComputedStyle
})

class FakeStyle {
  private readonly values = new Map<string, string>()
  getPropertyValue(name: string): string { return this.values.get(name) ?? '' }
  setProperty(name: string, value: string): void { this.values.set(name, value) }
  removeProperty(name: string): string {
    const previous = this.getPropertyValue(name)
    this.values.delete(name)
    return previous
  }
  get transition(): string { return this.getPropertyValue('transition') }
  set transition(value: string) { this.assign('transition', value) }
  get visibility(): string { return this.getPropertyValue('visibility') }
  set visibility(value: string) { this.assign('visibility', value) }
  get transform(): string { return this.getPropertyValue('transform') }
  set transform(value: string) { this.assign('transform', value) }
  get opacity(): string { return this.getPropertyValue('opacity') }
  set opacity(value: string) { this.assign('opacity', value) }
  private assign(name: string, value: string): void {
    if (value === '') this.values.delete(name)
    else this.values.set(name, value)
  }
}

class FakeElement {
  readonly nodeType = 1
  parentElement: FakeElement | null = null
  children: FakeElement[] = []
  readonly attrs = new Map<string, string>()
  readonly style = new FakeStyle()
  textContent = ''
  scrollWidth = 0
  clientWidth = 0
  scrollLeft = 0
  overflowX = 'visible'
  constructor(readonly tagName: string, private readonly win: FakeWindow | null = null) {}
  appendChild(child: FakeElement): FakeElement {
    child.parentElement = this
    this.children.push(child)
    return child
  }
  remove(): void {
    const parent = this.parentElement
    if (parent === null) return
    parent.children = parent.children.filter(child => child !== this)
    this.parentElement = null
  }
  get firstElementChild(): FakeElement | null { return this.children[0] ?? null }
  setAttribute(name: string, value = ''): void {
    this.attrs.set(name, value)
    this.win?.notifyAttribute(this)
  }
  getAttribute(name: string): string | null { return this.attrs.get(name) ?? null }
  hasAttribute(name: string): boolean { return this.attrs.has(name) }
  removeAttribute(name: string): void {
    if (this.attrs.delete(name)) this.win?.notifyAttribute(this)
  }
  contains(target: unknown): boolean {
    if (target === this) return true
    return this.children.some(child => child.contains(target))
  }
  closest(selector: string): FakeElement | null {
    let node: FakeElement | null = this
    while (node !== null) {
      if (matches(node, selector)) return node
      node = node.parentElement
    }
    return null
  }
  querySelector(selector: string): FakeElement | null {
    for (const child of this.children) {
      if (matches(child, selector)) return child
      const found = child.querySelector(selector)
      if (found !== null) return found
    }
    return null
  }
  getBoundingClientRect(): { width: number } {
    return { width: parseFloat(this.style.getPropertyValue('width') || '280') }
  }
}

function matches(element: FakeElement, selector: string): boolean {
  return selector.split(',').some(raw => {
    const part = raw.trim()
    if (part.startsWith('[') && part.endsWith(']')) {
      const body = part.slice(1, -1)
      const separator = body.indexOf('=')
      if (separator === -1) return element.hasAttribute(body)
      const name = body.slice(0, separator)
      let value = body.slice(separator + 1)
      if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1)
      return element.getAttribute(name) === value
    }
    return element.tagName === part
  })
}

class FakeWindow {
  time = 0
  readonly performance = { now: () => this.time }
  private readonly frames = new Map<number, (time: number) => void>()
  private nextFrame = 1
  private readonly observers = new Set<any>()
  MutationObserver: any
  constructor() {
    const observers = this.observers
    this.MutationObserver = class {
      private target: FakeElement | null = null
      constructor(private readonly callback: () => void) {}
      observe(target: FakeElement): void { this.target = target; observers.add(this) }
      disconnect(): void { observers.delete(this); this.target = null }
      notify(target: FakeElement): void { if (this.target === target) this.callback() }
    }
  }
  requestAnimationFrame(callback: (time: number) => void): number {
    const id = this.nextFrame
    this.nextFrame += 1
    this.frames.set(id, callback)
    return id
  }
  cancelAnimationFrame(id: number): void { this.frames.delete(id) }
  runAnimationFrames(): void {
    const pending = [...this.frames.values()]
    this.frames.clear()
    for (const callback of pending) callback(this.time)
  }
  setTimeout(callback: () => void, _ms: number): number {
    return globalThis.setTimeout(callback, 0) as unknown as number
  }
  clearTimeout(id: number): void { globalThis.clearTimeout(id as unknown as ReturnType<typeof setTimeout>) }
  notifyAttribute(target: FakeElement): void {
    for (const observer of [...this.observers]) observer.notify(target)
  }
}

class FakeDocument {
  readonly documentElement: FakeElement
  readonly head: FakeElement
  readonly defaultView: FakeWindow
  private readonly listeners = new Map<string, Set<(event: any) => void>>()
  constructor(win: FakeWindow) {
    this.defaultView = win
    this.documentElement = new FakeElement('html', win)
    this.head = new FakeElement('head', win)
    this.documentElement.appendChild(this.head)
  }
  createElement(tagName: string): FakeElement { return new FakeElement(tagName, this.defaultView) }
  querySelector(selector: string): FakeElement | null { return this.documentElement.querySelector(selector) }
  addEventListener(type: string, listener: (event: any) => void): void {
    const set = this.listeners.get(type) ?? new Set()
    set.add(listener)
    this.listeners.set(type, set)
  }
  removeEventListener(type: string, listener: (event: any) => void): void {
    this.listeners.get(type)?.delete(listener)
  }
  dispatch(type: string, event: any): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event)
  }
}

interface FakeTouch { identifier: number; clientX: number; clientY: number }

function touch(identifier: number, clientX: number, clientY: number): FakeTouch {
  return { identifier, clientX, clientY }
}

function fireTouch(doc: FakeDocument, type: string, target: FakeElement, touches: FakeTouch[], changedTouches: FakeTouch[]) {
  const event: any = {
    type,
    target,
    touches,
    changedTouches,
    defaultPrevented: false,
    preventDefault() { event.defaultPrevented = true },
  }
  doc.dispatch(type, event)
  return event
}

function createEnvironment() {
  const win = new FakeWindow()
  const doc = new FakeDocument(win)
  const frame = doc.createElement('div')
  const mask = doc.createElement('div')
  mask.setAttribute('data-sidebar-mask', '')
  const sidebarCol = doc.createElement('div')
  sidebarCol.style.setProperty('width', '390px')
  const sidebarSlot = doc.createElement('div')
  sidebarSlot.setAttribute('data-slot', 'sidebar')
  const sidebarRoot = doc.createElement('div')
  sidebarRoot.setAttribute('data-shortcut-modal', 'sidebar')
  const centerCol = doc.createElement('div')
  const mainPanel = doc.createElement('div')
  const mainSlot = doc.createElement('div')
  mainSlot.setAttribute('data-slot', 'main')
  const content = doc.createElement('div')
  frame.appendChild(mask)
  frame.appendChild(sidebarCol)
  sidebarCol.appendChild(sidebarSlot)
  sidebarSlot.appendChild(sidebarRoot)
  frame.appendChild(centerCol)
  centerCol.appendChild(mainPanel)
  mainPanel.appendChild(mainSlot)
  mainSlot.appendChild(content)
  doc.documentElement.appendChild(frame)
  let toggles = 0
  const layout = {
    toggleSidebar(): void {
      toggles += 1
      if (frame.hasAttribute('data-sidebar-collapsed')) frame.removeAttribute('data-sidebar-collapsed')
      else frame.setAttribute('data-sidebar-collapsed', '')
    },
  }
  return { win, doc, frame, mask, sidebarCol, sidebarSlot, sidebarRoot, centerCol, mainPanel, mainSlot, content, layout, toggles: () => toggles }
}

describe('layout DOM contract', () => {
  test('resolves the frame, center column, sidebar column, and mask from the layout DOM', () => {
    const env = createEnvironment()
    const elements = resolveSidebarElements(env.doc as unknown as Document) as any
    expect(elements).not.toBeNull()
    expect(elements?.frame).toBe(env.frame)
    expect(elements?.centerCol).toBe(env.centerCol)
    expect(elements?.sidebarCol).toBe(env.sidebarCol)
    expect(elements?.sidebarSlot).toBe(env.sidebarSlot)
    expect(elements?.mask).toBe(env.mask)
  })

  test('installs and removes the full-width stylesheet', () => {
    const env = createEnvironment()
    const dispose = installMobileSidebarStyle(env.doc as unknown as Document)
    const style = env.doc.head.firstElementChild
    expect(style?.getAttribute('data-dsh-mobile-sidebar')).toBe('')
    expect(style?.textContent).toContain('@media (max-width: 480px), (pointer: coarse) and (max-height: 480px)')
    dispose()
    expect(env.doc.head.firstElementChild).toBeNull()
  })
})

describe('drawer gestures', () => {
  test('opens a collapsed drawer on a rightward swipe and clears inline styles after settling', () => {
    const env = createEnvironment()
    env.frame.setAttribute('data-sidebar-drawer', '')
    env.frame.setAttribute('data-sidebar-collapsed', '')
    const dispose = installSidebarGestures(env.doc as unknown as Document, env.layout)
    const start = touch(1, 10, 100)
    fireTouch(env.doc, 'touchstart', env.content, [start], [start])
    const move = touch(1, 210, 100)
    fireTouch(env.doc, 'touchmove', env.content, [move], [move])
    expect(env.sidebarCol.style.transform).toContain('translateX(')
    expect(env.mask.style.opacity).not.toBe('')
    const end = touch(1, 210, 100)
    fireTouch(env.doc, 'touchend', env.content, [], [end])
    expect(env.toggles()).toBe(0)
    env.win.runAnimationFrames()
    expect(env.toggles()).toBe(1)
    expect(env.frame.hasAttribute('data-sidebar-collapsed')).toBe(false)
    env.win.runAnimationFrames()
    expect(env.sidebarCol.style.transform).toBe('')
    expect(env.sidebarCol.style.visibility).toBe('')
    expect(env.mask.style.opacity).toBe('')
    dispose()
  })

  test('snaps back when the swipe is below the opening threshold', () => {
    const env = createEnvironment()
    env.frame.setAttribute('data-sidebar-drawer', '')
    env.frame.setAttribute('data-sidebar-collapsed', '')
    const dispose = installSidebarGestures(env.doc as unknown as Document, env.layout)
    const start = touch(1, 10, 100)
    fireTouch(env.doc, 'touchstart', env.content, [start], [start])
    const move = touch(1, 110, 100)
    fireTouch(env.doc, 'touchmove', env.content, [move], [move])
    const end = touch(1, 110, 100)
    fireTouch(env.doc, 'touchend', env.content, [], [end])
    expect(env.toggles()).toBe(0)
    expect(env.frame.hasAttribute('data-sidebar-collapsed')).toBe(true)
    expect(env.sidebarCol.style.transform).toBe('')
    dispose()
  })

  test('closes an open drawer on a leftward swipe', () => {
    const env = createEnvironment()
    env.frame.setAttribute('data-sidebar-drawer', '')
    const dispose = installSidebarGestures(env.doc as unknown as Document, env.layout)
    const start = touch(1, 300, 100)
    fireTouch(env.doc, 'touchstart', env.sidebarRoot, [start], [start])
    const move = touch(1, 100, 100)
    fireTouch(env.doc, 'touchmove', env.sidebarRoot, [move], [move])
    const end = touch(1, 100, 100)
    fireTouch(env.doc, 'touchend', env.sidebarRoot, [], [end])
    env.win.runAnimationFrames()
    expect(env.toggles()).toBe(1)
    expect(env.frame.hasAttribute('data-sidebar-collapsed')).toBe(true)
    env.win.runAnimationFrames()
    expect(env.sidebarCol.style.transform).toBe('')
    dispose()
  })

  test('leaves vertical scrolling alone', () => {
    const env = createEnvironment()
    env.frame.setAttribute('data-sidebar-drawer', '')
    env.frame.setAttribute('data-sidebar-collapsed', '')
    const dispose = installSidebarGestures(env.doc as unknown as Document, env.layout)
    const start = touch(1, 10, 100)
    fireTouch(env.doc, 'touchstart', env.content, [start], [start])
    const move = touch(1, 10, 140)
    fireTouch(env.doc, 'touchmove', env.content, [move], [move])
    expect(env.sidebarCol.style.transform).toBe('')
    const end = touch(1, 10, 140)
    fireTouch(env.doc, 'touchend', env.content, [], [end])
    env.win.runAnimationFrames()
    expect(env.toggles()).toBe(0)
    dispose()
  })

  test('leaves a vertical scroll with leftward drift in the sidebar alone', () => {
    const env = createEnvironment()
    env.frame.setAttribute('data-sidebar-drawer', '')
    const dispose = installSidebarGestures(env.doc as unknown as Document, env.layout)
    const start = touch(1, 300, 200)
    fireTouch(env.doc, 'touchstart', env.sidebarRoot, [start], [start])
    const move1 = touch(1, 290, 204)
    const event1 = fireTouch(env.doc, 'touchmove', env.sidebarRoot, [move1], [move1])
    expect(event1.defaultPrevented).toBe(false)
    expect(env.sidebarCol.style.transform).toBe('')
    const move2 = touch(1, 288, 216)
    const event2 = fireTouch(env.doc, 'touchmove', env.sidebarRoot, [move2], [move2])
    expect(event2.defaultPrevented).toBe(false)
    expect(env.sidebarCol.style.transform).toBe('')
    const move3 = touch(1, 286, 240)
    const event3 = fireTouch(env.doc, 'touchmove', env.sidebarRoot, [move3], [move3])
    expect(event3.defaultPrevented).toBe(false)
    const end = touch(1, 286, 240)
    fireTouch(env.doc, 'touchend', env.sidebarRoot, [], [end])
    env.win.runAnimationFrames()
    expect(env.toggles()).toBe(0)
    dispose()
  })

  test('leaves a vertical scroll with rightward drift in the main content alone', () => {
    const env = createEnvironment()
    env.frame.setAttribute('data-sidebar-drawer', '')
    env.frame.setAttribute('data-sidebar-collapsed', '')
    const dispose = installSidebarGestures(env.doc as unknown as Document, env.layout)
    const start = touch(1, 100, 200)
    fireTouch(env.doc, 'touchstart', env.content, [start], [start])
    const move1 = touch(1, 110, 204)
    const event1 = fireTouch(env.doc, 'touchmove', env.content, [move1], [move1])
    expect(event1.defaultPrevented).toBe(false)
    expect(env.sidebarCol.style.transform).toBe('')
    const move2 = touch(1, 112, 216)
    const event2 = fireTouch(env.doc, 'touchmove', env.content, [move2], [move2])
    expect(event2.defaultPrevented).toBe(false)
    expect(env.sidebarCol.style.transform).toBe('')
    const end = touch(1, 112, 216)
    fireTouch(env.doc, 'touchend', env.content, [], [end])
    env.win.runAnimationFrames()
    expect(env.toggles()).toBe(0)
    dispose()
  })

  test('ignores swipes that start in an input control', () => {
    const env = createEnvironment()
    env.frame.setAttribute('data-sidebar-drawer', '')
    env.frame.setAttribute('data-sidebar-collapsed', '')
    const input = env.doc.createElement('input')
    env.content.appendChild(input)
    const dispose = installSidebarGestures(env.doc as unknown as Document, env.layout)
    const start = touch(1, 10, 100)
    fireTouch(env.doc, 'touchstart', input, [start], [start])
    const move = touch(1, 210, 100)
    fireTouch(env.doc, 'touchmove', input, [move], [move])
    expect(env.sidebarCol.style.transform).toBe('')
    const end = touch(1, 210, 100)
    fireTouch(env.doc, 'touchend', input, [], [end])
    env.win.runAnimationFrames()
    expect(env.toggles()).toBe(0)
    dispose()
  })

  test('leaves horizontally scrollable content alone', () => {
    const env = createEnvironment()
    env.frame.setAttribute('data-sidebar-drawer', '')
    env.frame.setAttribute('data-sidebar-collapsed', '')
    const scroller = env.doc.createElement('div')
    scroller.overflowX = 'auto'
    scroller.scrollWidth = 500
    scroller.clientWidth = 200
    scroller.scrollLeft = 100
    env.content.appendChild(scroller)
    const dispose = installSidebarGestures(env.doc as unknown as Document, env.layout)
    const start = touch(1, 10, 100)
    fireTouch(env.doc, 'touchstart', scroller, [start], [start])
    const move = touch(1, 110, 100)
    fireTouch(env.doc, 'touchmove', scroller, [move], [move])
    expect(env.sidebarCol.style.transform).toBe('')
    const end = touch(1, 110, 100)
    fireTouch(env.doc, 'touchend', scroller, [], [end])
    env.win.runAnimationFrames()
    expect(env.toggles()).toBe(0)
    dispose()
  })

  test('does not toggle again when the layout already changed the drawer state', () => {
    const env = createEnvironment()
    env.frame.setAttribute('data-sidebar-drawer', '')
    env.frame.setAttribute('data-sidebar-collapsed', '')
    const dispose = installSidebarGestures(env.doc as unknown as Document, env.layout)
    const start = touch(1, 10, 100)
    fireTouch(env.doc, 'touchstart', env.content, [start], [start])
    const move = touch(1, 210, 100)
    fireTouch(env.doc, 'touchmove', env.content, [move], [move])
    const end = touch(1, 210, 100)
    fireTouch(env.doc, 'touchend', env.content, [], [end])
    env.frame.removeAttribute('data-sidebar-collapsed')
    env.win.runAnimationFrames()
    expect(env.toggles()).toBe(0)
    expect(env.frame.hasAttribute('data-sidebar-collapsed')).toBe(false)
    env.win.runAnimationFrames()
    expect(env.sidebarCol.style.transform).toBe('')
    dispose()
  })

  test('clears the instant drawer flag when a swipe starts', () => {
    const env = createEnvironment()
    env.frame.setAttribute('data-sidebar-drawer', '')
    env.frame.setAttribute('data-sidebar-collapsed', '')
    env.frame.setAttribute('data-sidebar-instant', '')
    const dispose = installSidebarGestures(env.doc as unknown as Document, env.layout)
    const start = touch(1, 10, 100)
    fireTouch(env.doc, 'touchstart', env.content, [start], [start])
    expect(env.frame.hasAttribute('data-sidebar-instant')).toBe(false)
    dispose()
  })

  test('yields to a layout that marks its own drawer swipe', () => {
    const env = createEnvironment()
    env.frame.setAttribute('data-sidebar-drawer', '')
    env.frame.setAttribute('data-sidebar-collapsed', '')
    const dispose = installSidebarGestures(env.doc as unknown as Document, env.layout)
    const start = touch(1, 10, 100)
    fireTouch(env.doc, 'touchstart', env.content, [start], [start])
    const move = touch(1, 30, 100)
    fireTouch(env.doc, 'touchmove', env.content, [move], [move])
    expect(env.sidebarCol.style.transition).toBe('none')
    env.frame.setAttribute('data-sidebar-swiping', '')
    expect(env.sidebarCol.style.transition).toBe('')
    const move2 = touch(1, 300, 100)
    fireTouch(env.doc, 'touchmove', env.content, [move2], [move2])
    const end = touch(1, 300, 100)
    fireTouch(env.doc, 'touchend', env.content, [], [end])
    env.win.runAnimationFrames()
    expect(env.toggles()).toBe(0)
    dispose()
  })

  test('removes listeners and inline styles on dispose', () => {
    const env = createEnvironment()
    env.frame.setAttribute('data-sidebar-drawer', '')
    env.frame.setAttribute('data-sidebar-collapsed', '')
    const dispose = installSidebarGestures(env.doc as unknown as Document, env.layout)
    const start = touch(1, 10, 100)
    fireTouch(env.doc, 'touchstart', env.content, [start], [start])
    const move = touch(1, 210, 100)
    fireTouch(env.doc, 'touchmove', env.content, [move], [move])
    expect(env.sidebarCol.style.transform).not.toBe('')
    dispose()
    expect(env.sidebarCol.style.transform).toBe('')
    const start2 = touch(2, 10, 100)
    fireTouch(env.doc, 'touchstart', env.content, [start2], [start2])
    const move2 = touch(2, 210, 100)
    fireTouch(env.doc, 'touchmove', env.content, [move2], [move2])
    expect(env.sidebarCol.style.transform).toBe('')
    env.win.runAnimationFrames()
    expect(env.toggles()).toBe(0)
  })
})

describe('rail gestures', () => {
  test('expands a collapsed rail on a rightward swipe and prevents scrolling', () => {
    const env = createEnvironment()
    env.frame.setAttribute('data-sidebar-collapsed', '')
    const dispose = installSidebarGestures(env.doc as unknown as Document, env.layout)
    const start = touch(1, 10, 100)
    fireTouch(env.doc, 'touchstart', env.content, [start], [start])
    const move = touch(1, 110, 100)
    const event = fireTouch(env.doc, 'touchmove', env.content, [move], [move])
    expect(event.defaultPrevented).toBe(true)
    const end = touch(1, 110, 100)
    fireTouch(env.doc, 'touchend', env.content, [], [end])
    env.win.runAnimationFrames()
    expect(env.toggles()).toBe(1)
    expect(env.frame.hasAttribute('data-sidebar-collapsed')).toBe(false)
    dispose()
  })

  test('does not expand a rail on a diagonal drag', () => {
    const env = createEnvironment()
    env.frame.setAttribute('data-sidebar-collapsed', '')
    const dispose = installSidebarGestures(env.doc as unknown as Document, env.layout)
    const start = touch(1, 10, 100)
    fireTouch(env.doc, 'touchstart', env.content, [start], [start])
    const move = touch(1, 70, 150)
    const event = fireTouch(env.doc, 'touchmove', env.content, [move], [move])
    expect(event.defaultPrevented).toBe(false)
    const end = touch(1, 70, 150)
    fireTouch(env.doc, 'touchend', env.content, [], [end])
    env.win.runAnimationFrames()
    expect(env.toggles()).toBe(0)
    dispose()
  })

  test('leaves horizontally scrollable content alone in rail mode', () => {
    const env = createEnvironment()
    env.frame.setAttribute('data-sidebar-collapsed', '')
    const scroller = env.doc.createElement('div')
    scroller.overflowX = 'auto'
    scroller.scrollWidth = 500
    scroller.clientWidth = 200
    scroller.scrollLeft = 100
    env.content.appendChild(scroller)
    const dispose = installSidebarGestures(env.doc as unknown as Document, env.layout)
    const start = touch(1, 10, 100)
    fireTouch(env.doc, 'touchstart', scroller, [start], [start])
    const move = touch(1, 110, 100)
    fireTouch(env.doc, 'touchmove', scroller, [move], [move])
    const end = touch(1, 110, 100)
    fireTouch(env.doc, 'touchend', scroller, [], [end])
    env.win.runAnimationFrames()
    expect(env.toggles()).toBe(0)
    dispose()
  })
})
