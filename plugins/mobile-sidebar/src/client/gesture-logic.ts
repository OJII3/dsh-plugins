export const SWIPE_OPEN_DISTANCE = 60
export const SWIPE_SLOP = 8
export const SWIPE_CLAIM_DISTANCE = 16
export const SWIPE_HORIZONTAL_RATIO = 1.5
export const SWIPE_OPEN_FRACTION = 0.5
export const SWIPE_FLING_VELOCITY = 0.35
export const SWIPE_VELOCITY_WINDOW_MS = 100

export type SwipeSample = { x: number; at: number }

export type SwipeIntent = 'vertical' | 'opposite' | 'pending' | 'claim'

export function clampProgress(value: number): number {
  return Math.min(1, Math.max(0, value))
}

export function pruneSamples(samples: SwipeSample[], now: number): void {
  while (samples.length > 2 && (samples[1]?.at ?? now) < now - SWIPE_VELOCITY_WINDOW_MS) {
    samples.shift()
  }
}

export function releaseVelocity(samples: SwipeSample[], now: number): number {
  const last = samples.at(-1)
  const previous = samples.at(-2)
  if (last === undefined || previous === undefined) return 0
  if (now - last.at > SWIPE_VELOCITY_WINDOW_MS || last.at <= previous.at) return 0
  return (last.x - previous.x) / (last.at - previous.at)
}

export function drawerProgress(closing: boolean, dx: number, width: number): number {
  if (width <= 0) return 0
  return clampProgress(closing ? 1 + dx / width : dx / width)
}

export function shouldToggleDrawer(closing: boolean, progress: number, velocity: number): boolean {
  if (closing) {
    return velocity <= -SWIPE_FLING_VELOCITY
      || (velocity < SWIPE_FLING_VELOCITY && progress <= SWIPE_OPEN_FRACTION)
  }
  return velocity >= SWIPE_FLING_VELOCITY
    || (velocity > -SWIPE_FLING_VELOCITY && progress >= SWIPE_OPEN_FRACTION)
}

export function shouldExpandRail(dx: number, dy: number): boolean {
  return dx >= SWIPE_OPEN_DISTANCE && dx > Math.abs(dy) * SWIPE_HORIZONTAL_RATIO
}

export function classifyMove(closing: boolean, dx: number, dy: number): SwipeIntent {
  const horizontal = Math.abs(dx)
  const vertical = Math.abs(dy)
  if (vertical > horizontal && vertical > SWIPE_SLOP) return 'vertical'
  const horizontalClaim = horizontal > SWIPE_CLAIM_DISTANCE && horizontal > vertical * SWIPE_HORIZONTAL_RATIO
  if (closing) {
    if (dx > SWIPE_SLOP && dx > vertical) return 'opposite'
    return horizontalClaim && dx < 0 ? 'claim' : 'pending'
  }
  if (dx < -SWIPE_SLOP && -dx > vertical) return 'opposite'
  return horizontalClaim && dx > 0 ? 'claim' : 'pending'
}
