import { describe, expect, test } from 'bun:test'
import {
  SWIPE_CLAIM_DISTANCE,
  SWIPE_FLING_VELOCITY,
  SWIPE_HORIZONTAL_RATIO,
  SWIPE_OPEN_DISTANCE,
  SWIPE_OPEN_FRACTION,
  SWIPE_SLOP,
  SWIPE_VELOCITY_WINDOW_MS,
  classifyMove,
  drawerProgress,
  pruneSamples,
  releaseVelocity,
  shouldExpandRail,
  shouldToggleDrawer,
} from './src/client/gesture-logic.ts'
import { FULL_WIDTH_MAX_PX, STYLE_ATTRIBUTE, mobileSidebarStyle } from './src/client/style.ts'

describe('gesture direction', () => {
  test('a vertical scroll wins before the horizontal slop', () => {
    expect(classifyMove(false, 4, SWIPE_SLOP + 1)).toBe('vertical')
    expect(classifyMove(true, 4, -(SWIPE_SLOP + 1))).toBe('vertical')
  })

  test('a vertical scroll with leftward drift stays pending or vertical', () => {
    expect(classifyMove(true, -10, 4)).toBe('pending')
    expect(classifyMove(true, -12, 12)).toBe('pending')
    expect(classifyMove(true, -13, 20)).toBe('vertical')
  })

  test('opening claims rightward travel and rejects leftward travel', () => {
    expect(classifyMove(false, SWIPE_CLAIM_DISTANCE + 1, 0)).toBe('claim')
    expect(classifyMove(false, -(SWIPE_SLOP + 1), 0)).toBe('opposite')
    expect(classifyMove(false, SWIPE_CLAIM_DISTANCE, 0)).toBe('pending')
    expect(classifyMove(false, SWIPE_CLAIM_DISTANCE + 1, SWIPE_CLAIM_DISTANCE + 1)).toBe('pending')
    expect(classifyMove(false, 30, 10)).toBe('claim')
    expect(classifyMove(false, 30, 30)).toBe('pending')
  })

  test('closing claims leftward travel and rejects rightward travel', () => {
    expect(classifyMove(true, -(SWIPE_CLAIM_DISTANCE + 1), 0)).toBe('claim')
    expect(classifyMove(true, SWIPE_SLOP + 1, 0)).toBe('opposite')
    expect(classifyMove(true, -SWIPE_CLAIM_DISTANCE, 0)).toBe('pending')
    expect(classifyMove(true, -(SWIPE_CLAIM_DISTANCE + 1), SWIPE_CLAIM_DISTANCE + 1)).toBe('pending')
    expect(classifyMove(true, -30, 10)).toBe('claim')
    expect(classifyMove(true, -30, 30)).toBe('pending')
  })

  test('horizontal dominance uses the configured ratio', () => {
    const dy = 20
    expect(SWIPE_HORIZONTAL_RATIO).toBe(1.5)
    expect(classifyMove(false, dy * SWIPE_HORIZONTAL_RATIO + 1, dy)).toBe('claim')
    expect(classifyMove(false, dy * SWIPE_HORIZONTAL_RATIO, dy)).toBe('pending')
  })
})

describe('drawer release', () => {
  test('progress follows the finger and stays within the drawer', () => {
    expect(drawerProgress(false, 0, 280)).toBe(0)
    expect(drawerProgress(false, 140, 280)).toBe(0.5)
    expect(drawerProgress(false, 999, 280)).toBe(1)
    expect(drawerProgress(false, -100, 280)).toBe(0)
    expect(drawerProgress(true, 0, 280)).toBe(1)
    expect(drawerProgress(true, -140, 280)).toBe(0.5)
    expect(drawerProgress(true, -999, 280)).toBe(0)
    expect(drawerProgress(false, 100, 0)).toBe(0)
  })

  test('a slow release decides by travel fraction', () => {
    expect(shouldToggleDrawer(false, SWIPE_OPEN_FRACTION, 0)).toBe(true)
    expect(shouldToggleDrawer(false, SWIPE_OPEN_FRACTION - 0.01, 0)).toBe(false)
    expect(shouldToggleDrawer(true, SWIPE_OPEN_FRACTION, 0)).toBe(true)
    expect(shouldToggleDrawer(true, SWIPE_OPEN_FRACTION + 0.01, 0)).toBe(false)
  })

  test('a fling overrides the travel fraction', () => {
    expect(shouldToggleDrawer(false, 0.1, SWIPE_FLING_VELOCITY)).toBe(true)
    expect(shouldToggleDrawer(false, 0.9, -SWIPE_FLING_VELOCITY)).toBe(false)
    expect(shouldToggleDrawer(true, 0.9, -SWIPE_FLING_VELOCITY)).toBe(true)
    expect(shouldToggleDrawer(true, 0.1, SWIPE_FLING_VELOCITY)).toBe(false)
  })
})

describe('release velocity', () => {
  test('uses the latest two samples inside the trailing window', () => {
    const samples = [
      { x: 0, at: 0 },
      { x: 30, at: 40 },
      { x: 90, at: 80 },
    ]
    expect(releaseVelocity(samples, 100)).toBe(1.5)
    expect(releaseVelocity(samples, 100 + SWIPE_VELOCITY_WINDOW_MS + 1)).toBe(0)
    expect(releaseVelocity([{ x: 0, at: 0 }], 0)).toBe(0)
    expect(releaseVelocity([{ x: 0, at: 10 }, { x: 10, at: 10 }], 10)).toBe(0)
  })

  test('pruning keeps the last two samples even when both are old', () => {
    const samples = [
      { x: 0, at: 0 },
      { x: 10, at: 10 },
      { x: 20, at: 20 },
    ]
    pruneSamples(samples, 1000)
    expect(samples).toEqual([{ x: 10, at: 10 }, { x: 20, at: 20 }])
  })
})

describe('rail expansion', () => {
  test('needs a rightward travel of 60px that dominates vertical travel', () => {
    expect(shouldExpandRail(SWIPE_OPEN_DISTANCE, 0)).toBe(true)
    expect(shouldExpandRail(SWIPE_OPEN_DISTANCE - 1, 0)).toBe(false)
    expect(shouldExpandRail(SWIPE_OPEN_DISTANCE, 39)).toBe(true)
    expect(shouldExpandRail(SWIPE_OPEN_DISTANCE, 40)).toBe(false)
    expect(shouldExpandRail(SWIPE_OPEN_DISTANCE, SWIPE_OPEN_DISTANCE)).toBe(false)
    expect(shouldExpandRail(SWIPE_OPEN_DISTANCE, -(SWIPE_OPEN_DISTANCE + 1))).toBe(false)
  })
})

describe('injected stylesheet', () => {
  test('fills the drawer on phones and keeps touch scrolling native', () => {
    expect(FULL_WIDTH_MAX_PX).toBe(480)
    expect(STYLE_ATTRIBUTE).toBe('data-dsh-mobile-sidebar')
    const css = mobileSidebarStyle()
    expect(css).toContain('@media (max-width: 480px), (pointer: coarse) and (max-height: 480px)')
    expect(css).toContain('[data-sidebar-drawer] > [data-sidebar-mask] + div { width: 100% !important; }')
    expect(css).toContain('[data-sidebar-drawer] [data-shortcut-modal="sidebar"] { width: 100% !important; }')
    expect(css).toContain('@media (pointer: coarse)')
    expect(css).toContain('[data-sidebar-drawer] > [data-sidebar-mask] + div { touch-action: pan-y pinch-zoom; }')
    expect(css).toContain('[data-sidebar-drawer]:not([data-sidebar-collapsed]) [data-sidebar-list-area] { overflow-y: auto !important; }')
  })
})
