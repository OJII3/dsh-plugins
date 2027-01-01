import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: 'src/index.ts',
  format: 'esm',
  platform: 'node',
  outDir: 'lib',
  fixedExtension: false,
  clean: true,
  dts: false,
  sourcemap: false,
  minify: false,
  deps: { neverBundle: [/^@deepseek-ai\//] },
})
