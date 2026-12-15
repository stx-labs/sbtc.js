import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInThisContext } from 'node:vm';
import * as source from '../../src';

type Sbtc = typeof source;
const require = createRequire(import.meta.url);
const dist: Record<string, () => Promise<Sbtc> | Sbtc> = {
  esm: () => import(/* @vite-ignore */ new URL('../../dist/index.mjs', import.meta.url).href),
  cjs: () => require('../../dist/index.cjs'),
  umd: () => {
    const url = new URL('../../dist/umd/index.js', import.meta.url);
    runInThisContext(readFileSync(url, 'utf8'), { filename: url.pathname });
    return (globalThis as typeof globalThis & { StacksSbtc: Sbtc }).StacksSbtc;
  },
};
const target = process.env.SBTC_DIST;
if (target && !(target in dist)) throw new Error(`Unknown SBTC_DIST: ${target}`);
export const sbtc = target ? await dist[target]() : source;
