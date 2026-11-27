import { defineConfig } from 'tsdown';

export default defineConfig([
  { format: ['esm', 'cjs'], target: 'es2020', sourcemap: true },
  {
    format: 'umd',
    globalName: 'StacksSbtc',
    outputOptions: { entryFileNames: 'umd/index.js' },
    platform: 'browser',
    target: 'es2020',
    deps: { alwaysBundle: [/.*/] },
    minify: true,
    sourcemap: true,
    dts: false,
  },
]);
