import { defineConfig } from 'tsdown'
import { dshClientLoader } from '../../scripts/tsdown-client-loader.ts'

export default defineConfig([
  {
    name: 'pwa-push-host',
    entry: 'src/index.ts',
    format: 'esm',
    platform: 'node',
    outDir: 'lib',
    fixedExtension: false,
    clean: true,
    dts: false,
    sourcemap: false,
    minify: false,
  },
  {
    name: 'pwa-push-service-worker',
    entry: { sw: 'src/sw.ts' },
    format: 'iife',
    platform: 'browser',
    outDir: 'lib',
    outputOptions: { entryFileNames: 'sw.js' },
    clean: false,
    dts: false,
    sourcemap: false,
    minify: false,
  },
  {
    name: 'pwa-push-client',
    entry: { client: 'src/client/index.ts' },
    format: 'cjs',
    inputOptions: { platform: 'browser' },
    outDir: 'lib',
    outExtensions: () => ({ js: '.js' }),
    deps: { neverBundle: [/^react($|\/)/, /^react-dom($|\/)/] },
    plugins: [dshClientLoader('@ojii3/dsh-plugin-pwa-push')],
    clean: false,
    dts: false,
    sourcemap: false,
    minify: false,
  },
])
