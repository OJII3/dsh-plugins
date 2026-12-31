import { defineConfig } from 'tsdown'
import { dshClientLoader } from '../../scripts/tsdown-client-loader.ts'

export default defineConfig([
  {
    name: 'mobile-sidebar-host',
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
    name: 'mobile-sidebar-client',
    entry: { client: 'src/client/index.ts' },
    format: 'cjs',
    inputOptions: { platform: 'browser' },
    outDir: 'lib',
    outExtensions: () => ({ js: '.js' }),
    deps: { neverBundle: [/^react($|\/)/, /^react-dom($|\/)/] },
    plugins: [dshClientLoader('@ojii3/dsh-plugin-mobile-sidebar')],
    clean: false,
    dts: false,
    sourcemap: false,
    minify: false,
  },
])
