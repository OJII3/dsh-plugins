import { defineConfig } from 'tsdown'
import { dshClientLoader } from '../../scripts/tsdown-client-loader.ts'

export default defineConfig([
  {
    name: 'multi-host-hub-host',
    entry: {
      index: 'src/index.ts',
      hub: 'src/hub.ts',
      remote: 'src/remote.ts',
      oauth: 'src/oauth.ts',
      ws: 'src/ws.ts',
    },
    format: 'esm',
    platform: 'node',
    outDir: 'lib',
    fixedExtension: false,
    unbundle: true,
    clean: true,
    dts: false,
    sourcemap: false,
    minify: false,
  },
  {
    name: 'multi-host-hub-client',
    entry: { client: 'src/client.ts' },
    format: 'cjs',
    inputOptions: { platform: 'browser' },
    outDir: 'lib',
    outExtensions: () => ({ js: '.js' }),
    deps: { neverBundle: [/^react($|\/)/, /^react-dom($|\/)/] },
    plugins: [dshClientLoader('@ojii3/dsh-plugin-multi-host-hub')],
    clean: true,
    dts: false,
    sourcemap: false,
    minify: false,
  },
])
