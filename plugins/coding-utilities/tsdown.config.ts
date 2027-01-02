import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: {
    'prune-comments-and-docs': 'src/prune-comments-and-docs.ts',
    'github-actions': 'src/github-actions.ts',
    'completion-report': 'src/completion-report.ts',
  },
  format: 'esm',
  platform: 'node',
  outDir: 'lib',
  fixedExtension: false,
  clean: true,
  dts: false,
  sourcemap: false,
  minify: false,
})
