import type { Rolldown } from 'tsdown'

export function dshClientLoader(id: string): Rolldown.Plugin {
  const serializedId = JSON.stringify(id)
  return {
    name: 'dsh-client-loader',
    generateBundle: {
      order: 'post',
      handler(_outputOptions, bundle) {
        const chunks = Object.values(bundle).filter((item) => item.type === 'chunk')
        if (chunks.length !== 1) {
          throw new Error(`dshClientLoader expects exactly one output chunk for ${id}, got ${chunks.length}`)
        }
        const chunk = chunks[0]
        if (chunk === undefined || !chunk.isEntry) {
          throw new Error(`dshClientLoader expects a single entry chunk for ${id}`)
        }
        if (chunk.type !== 'chunk') {
          throw new Error(`dshClientLoader expects an output chunk for ${id}`)
        }
        chunk.code = `window.__ModuleLoader__.load({
  id: ${serializedId},
  factory(require) {
    'use strict';
    var module = { exports: {} };
    var exports = module.exports;
${chunk.code}
    return module.exports;
  },
});
`
      },
    },
  }
}
