interface ProjectMergeContext {
  effect(fn: () => unknown, label?: string): unknown
  provide(name: string, value: unknown): () => void
}

export const name = 'multi-host-hub-project-merge'

export const inject: string[] = []

export function apply(ctx: ProjectMergeContext): void {
  ctx.effect(() => ctx.provide('multiHostProjectMerge', { enabled: true }), 'multi-host-hub-project-merge: multiHostProjectMerge service')
}
