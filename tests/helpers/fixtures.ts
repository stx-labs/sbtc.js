import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, vi } from 'vitest';

type Fixture = { status: number; body: string };

export const RECORD = process.env.RECORD === '1';

export function useFixtures(name: string) {
  const file = `${__dirname}/../fixtures/${name}.json`;
  const fixtures: Record<string, Fixture> = existsSync(file)
    ? JSON.parse(readFileSync(file, 'utf8'))
    : {};
  const scope = { phase: '' };
  const liveFetch = globalThis.fetch;

  async function record(key: string, live: () => Promise<Fixture>) {
    const scoped = scope.phase ? `${scope.phase} > ${key}` : key;
    if (RECORD) return (fixtures[scoped] = await live());
    if (!fixtures[scoped]) throw new Error(`No fixture for "${scoped}", record with RECORD=1`);
    return fixtures[scoped];
  }

  beforeEach(() => {
    scope.phase = '';
  });

  beforeAll(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = new URL(input);
        const rpc =
          typeof init?.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) : {};
        const key = rpc.method
          ? `${url.host}${url.pathname}#${rpc.method}:${JSON.stringify(rpc.params)}`
          : `${url.pathname}${url.search}`;
        const { status, body } = await record(key, async () => {
          const res = await liveFetch(input, init);
          return { status: res.status, body: await res.text() };
        });
        return new Response(body, { status });
      })
    );
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    if (!RECORD) return;
    const sorted = Object.fromEntries(
      Object.entries(fixtures).sort(([a], [b]) => (a < b ? -1 : 1))
    );
    const json = `${JSON.stringify(sorted, null, 2)}\n`;
    if (!existsSync(file) || readFileSync(file, 'utf8') !== json) writeFileSync(file, json);
  });

  return {
    record,
    phase: (phase: string) => void (scope.phase = phase),
  };
}
