import * as btc from '@scure/btc-signer';
import { pubECDSA, pubSchnorr, sha256x2 } from '@scure/btc-signer/utils.js';
import { bytesToHex } from '@stacks/common';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInThisContext } from 'node:vm';
import * as published from 'sbtc-0.3.2';
import { afterEach, describe, expect, test, vi } from 'vitest';
import * as source from '../src';

type Sbtc = typeof source;

const require = createRequire(import.meta.url);
const dist: Record<string, () => Promise<Sbtc> | Sbtc> = {
  esm: () => import(/* @vite-ignore */ new URL('../dist/index.mjs', import.meta.url).href),
  cjs: () => require('../dist/index.cjs'),
  umd: () => {
    const url = new URL('../dist/umd/index.js', import.meta.url);
    runInThisContext(readFileSync(url, 'utf8'), { filename: url.pathname });
    return (globalThis as typeof globalThis & { StacksSbtc: Sbtc }).StacksSbtc;
  },
};
const target = process.env.SBTC_DIST;
if (target && !(target in dist)) throw new Error(`Unknown SBTC_DIST: ${target}`);
const current = target ? await dist[target]() : source;

const settle = async (fn: () => unknown) => {
  try {
    return { ok: await fn() };
  } catch (e) {
    return { error: (e as Error).message };
  }
};

const both = async (fn: (sbtc: Sbtc) => unknown, outcome: 'ok' | 'error' = 'ok') => {
  const result = await settle(() => fn(current));
  expect(result).toStrictEqual(await settle(() => fn(published as unknown as Sbtc)));
  expect(result).toHaveProperty(outcome);
};

const SIGNERS = 'b6ad657d5428873633f6c3c948b4102bd697c1c8449425c1be1ff71992f98b74';
const RECLAIM = '14c515722f2b61f9bc8bfbcd48422988533007602c74f3145616817f27302237';
const STACKS = [
  'SP2J6ZY48GV1EZ5V2V5RB9MP66SW86PYKKNRV9EJ7',
  'ST1PQHQKV0RJXZFY1DGX8MNSNYVE3VGZJSRTPGZGM',
];
const CONTRACT = 'SP2J6ZY48GV1EZ5V2V5RB9MP66SW86PYKKNRV9EJ7.some-contract';
const TXID = '8d88c3878d172acd1fccf1763479b27d3287b67a14ef7ec5d36dc6335fd531fd';
const networks = ['MAINNET', 'TESTNET', 'REGTEST'] as const;

const privateKey = new Uint8Array(32).fill(1);
const publicKey = pubECDSA(privateKey);
const ADDRESS = btc.p2wpkh(publicKey, current.REGTEST).address!;
const MAINNET_ADDRESS = btc.p2wpkh(publicKey).address!;
const P2TR = btc.p2tr(pubSchnorr(privateKey), undefined, current.REGTEST).address!;
const P2A = 'bcrt1pfeesnyr2tx';
const P2SH = btc.p2sh(btc.p2wpkh(publicKey, current.REGTEST), current.REGTEST).address!;

function fund(value: number, fill: number, address = ADDRESS) {
  const tx = new btc.Transaction({ allowUnknownInputs: true });
  tx.addInput({ txid: new Uint8Array(32).fill(fill), index: 0 });
  tx.addOutputAddress(address, BigInt(value), current.REGTEST);
  const raw = tx.unsignedTx; // no witness, so this is also the txid preimage
  return { txid: bytesToHex(sha256x2(raw).reverse()), vout: 0, value, tx: bytesToHex(raw) };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('same exports', () => {
  expect(Object.keys(current).sort()).toStrictEqual(Object.keys(published).sort());
});

test('same constants', () =>
  both(s => ({
    networks: [s.MAINNET, s.TESTNET, s.REGTEST],
    DEFAULT_MAX_SIGNER_FEE: s.DEFAULT_MAX_SIGNER_FEE,
    DEFAULT_RECLAIM_LOCK_TIME: s.DEFAULT_RECLAIM_LOCK_TIME,
    UNSPENDABLE_PUB: bytesToHex(s.UNSPENDABLE_PUB),
    VSIZE_INPUT_P2WPKH: s.VSIZE_INPUT_P2WPKH,
    VSIZE_OVERHEAD_TX: s.VSIZE_OVERHEAD_TX,
    MagicBytes: { ...s.MagicBytes },
    OpCode: { ...s.OpCode },
  })));

test('client configs', () =>
  both(s => [
    new s.SbtcApiClientMainnet().config,
    new s.SbtcApiClientTestnet().config,
    new s.SbtcApiClientDevenv().config,
    new s.SbtcApiClientMainnet({ btcApiUrl: 'http://x' }).config,
  ]));

test.each([...STACKS, CONTRACT])('stacksAddressBytes %s', address =>
  both(s => bytesToHex(s.stacksAddressBytes(address)))
);

describe.each([1, 16, 17, 50, 950, 65_535])('lock time %i', reclaimLockTime => {
  test('scripts', () =>
    both(s => ({
      deposit: bytesToHex(
        s.buildSbtcDepositScript({
          maxSignerFee: 80_000,
          stacksAddress: STACKS[0],
          signersPublicKey: SIGNERS,
        })
      ),
      reclaim: bytesToHex(s.buildSbtcReclaimScript({ reclaimLockTime, reclaimPublicKey: RECLAIM })),
    })));

  test.each(networks)('deposit address and tx on %s', network =>
    both(s => {
      const opts = {
        network: s[network],
        stacksAddress: CONTRACT,
        signersPublicKey: SIGNERS,
        maxSignerFee: 20_000,
        reclaimLockTime,
        reclaimPublicKey: RECLAIM,
      };
      const { address, depositScript, reclaimScript } = s.buildSbtcDepositAddress(opts);
      const { transaction } = s.buildSbtcDepositTx({ ...opts, amountSats: 123_456n });
      return { address, depositScript, reclaimScript, psbt: bytesToHex(transaction.toPSBT()) };
    })
  );

  test.each(networks)('reclaim tx on %s', network =>
    both(s => {
      const tx = s.buildSbtcReclaimTx({
        network: s[network],
        amountSats: 100_000,
        bitcoinAddress: btc.p2wpkh(new Uint8Array(33).fill(2), s[network]).address!,
        stacksAddress: STACKS[1],
        signersPublicKey: SIGNERS,
        reclaimLockTime,
        reclaimPublicKey: RECLAIM,
        txid: TXID,
        vout: 1,
        feeRate: 3,
      });
      return bytesToHex(tx.toPSBT());
    })
  );
});

test('defaults for network, vout, max signer fee and lock time', () =>
  both(s => ({
    address: s.buildSbtcDepositAddress({
      stacksAddress: STACKS[1],
      signersPublicKey: SIGNERS,
      reclaimPublicKey: RECLAIM,
    } as Parameters<Sbtc['buildSbtcDepositAddress']>[0]).address,
    deposit: s.buildSbtcDepositTx({
      amountSats: 1_000,
      stacksAddress: STACKS[1],
      signersPublicKey: SIGNERS,
      maxSignerFee: 1,
      reclaimLockTime: 5,
      reclaimPublicKey: RECLAIM,
    } as Parameters<Sbtc['buildSbtcDepositTx']>[0]).address,
    reclaim: bytesToHex(
      s
        .buildSbtcReclaimTx({
          amountSats: 100_000n,
          bitcoinAddress: btc.p2wpkh(new Uint8Array(33).fill(2)).address!,
          stacksAddress: STACKS[1],
          signersPublicKey: SIGNERS,
          reclaimPublicKey: RECLAIM,
          txid: TXID,
          feeRate: 1.01,
        })
        .toPSBT()
    ),
  })));

const reclaim = (s: Sbtc, override: object) =>
  s.buildSbtcReclaimTx({
    network: s.REGTEST,
    amountSats: 100_000,
    bitcoinAddress: ADDRESS,
    stacksAddress: STACKS[1],
    signersPublicKey: SIGNERS,
    reclaimPublicKey: bytesToHex(pubSchnorr(privateKey)),
    txid: TXID,
    feeRate: 3,
    ...override,
  });

test.each([
  ['to p2wpkh', {}],
  ['to p2tr', { bitcoinAddress: P2TR }],
  ['to p2sh', { bitcoinAddress: P2SH }],
  ['fee equal to amount', { amountSats: 378 }],
])('signed reclaim tx: %s', (_, override) =>
  both(s => {
    const tx = reclaim(s, override);
    tx.sign(privateKey, undefined, new Uint8Array(32));
    tx.finalize();
    return tx.hex;
  })
);

test.each([
  ['signers key too long', { signersPublicKey: SIGNERS + '00' }],
  ['reclaim key too long', { reclaimPublicKey: '02' + RECLAIM }],
  ['fee one sat above amount', { amountSats: 377 }],
  ['bad stacks address', { stacksAddress: 'nope' }],
  ['pay-to-anchor address', { bitcoinAddress: P2A }],
  ['contract name too long', { stacksAddress: `${STACKS[1]}.${'a'.repeat(41)}` }],
])('reclaim tx error: %s', (_, override) =>
  both(s => bytesToHex(reclaim(s, override).toPSBT()), 'error')
);

// the message comes from @scure/btc-signer or micro-packed, so only the outcome is compared
test.each([
  ['address of another network', { bitcoinAddress: MAINNET_ADDRESS }],
  ['bad txid', { txid: 'zz' }],
  ['negative lock time', { reclaimLockTime: -1 }],
  ['lock time 2^32', { reclaimLockTime: 2 ** 32 }],
  ['negative vout', { vout: -1 }],
  ['negative max signer fee', { maxSignerFee: -1 }],
])('reclaim tx throws: %s', async (_, override) => {
  for (const s of [current, published as unknown as Sbtc])
    expect(await settle(() => reclaim(s, override))).toHaveProperty('error');
});

const helper = (s: Sbtc, utxos: ReturnType<typeof fund>[], options: object = {}) =>
  s.sbtcDepositHelper({
    network: s.REGTEST,
    stacksAddress: STACKS[1],
    amountSats: 50_000,
    signersPublicKey: SIGNERS,
    reclaimPublicKey: RECLAIM,
    feeRate: 2.5,
    utxos: structuredClone(utxos),
    bitcoinChangeAddress: ADDRESS,
    ...options,
  });

const deposit = (s: Sbtc, utxos: ReturnType<typeof fund>[], options: object = {}) =>
  helper(s, utxos, options).then(({ transaction, depositScript, reclaimScript }) => {
    transaction.sign(privateKey);
    transaction.finalize();
    return { depositScript, reclaimScript, hex: transaction.hex };
  });

test.each([
  ['several utxos', [fund(30_000, 1), fund(30_000, 2), fund(9_000, 3)], {}, 'ok'],
  ['uneconomic utxo skipped', [fund(100, 1), fund(80_000, 2)], { feeRate: 3.3 }, 'ok'],
  ['change at dust is dropped', [fund(50_257, 1)], { feeRate: 1 }, 'ok'],
  ['change above dust is kept', [fund(50_258, 1)], { feeRate: 1 }, 'ok'],
  ['exact funds', [fund(50_121, 1)], { feeRate: 1 }, 'ok'],
  ['one sat short', [fund(50_120, 1)], { feeRate: 1 }, 'error'],
  ['pay-to-anchor change', [fund(90_000, 1)], { bitcoinChangeAddress: P2A }, 'error'],
  ['unsupported utxo script', [fund(90_000, 1, P2TR)], {}, 'error'],
  [
    'p2sh-p2wpkh utxo',
    [fund(90_000, 1, P2SH)],
    { paymentPublicKey: bytesToHex(publicKey) },
    'ok',
  ],
  ['utxo at its fee is kept', [fund(68, 1), fund(80_000, 2)], { feeRate: 1 }, 'ok'],
  ['utxo below its fee is skipped', [fund(67, 1), fund(80_000, 2)], { feeRate: 1 }, 'ok'],
  [
    'default network',
    [fund(90_000, 1)],
    { network: undefined, bitcoinChangeAddress: MAINNET_ADDRESS },
    'ok',
  ],
  ['p2pkh utxo', [fund(90_000, 1, btc.p2pkh(publicKey, current.REGTEST).address!)], {}, 'error'],
  [
    'p2wsh utxo',
    [fund(90_000, 1, btc.p2wsh(btc.p2pkh(publicKey), current.REGTEST).address!)],
    {},
    'error',
  ],
  [
    'p2sh-p2wsh-p2pkh utxo',
    [fund(90_000, 1, btc.p2sh(btc.p2wsh(btc.p2pkh(publicKey)), current.REGTEST).address!)],
    { paymentPublicKey: bytesToHex(publicKey) },
    'ok',
  ],
  [
    'p2sh-p2ms utxo',
    [fund(90_000, 1, btc.p2sh(btc.p2ms(1, [publicKey]), current.REGTEST).address!)],
    { paymentPublicKey: bytesToHex(publicKey) },
    'ok',
  ],
  [
    'p2sh-p2pkh utxo',
    [fund(90_000, 1, btc.p2sh(btc.p2pkh(publicKey), current.REGTEST).address!)],
    { paymentPublicKey: bytesToHex(publicKey) },
    'ok',
  ],
] as const)('sbtcDepositHelper: %s', (_, utxos, options, outcome) => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  return both(s => deposit(s, [...utxos], options), outcome);
});


test('fee and size helpers', () =>
  both(async s => {
    const utxo = fund(70_000, 9);
    const spendable = await s.switchUtxoToSpendable(utxo, s.DEFAULT_UTXO_TO_SPENDABLE);
    const output = {
      script: btc.OutScript.encode({ type: 'wpkh', hash: new Uint8Array(20) }),
      amount: 1_000n,
    };
    return {
      dust: [s.dustMinimum(68, 1), s.dustMinimum(68, 2.5), s.dustMinimum(141, 13.7)],
      spendable,
      outputBytes: s.outputBytes(output),
      txBytes: s.txBytes([], [output]),
      select: await s.utxoSelect({
        feeRate: 1.7,
        utxos: [utxo],
        utxoToSpendables: s.DEFAULT_UTXO_TO_SPENDABLE,
        outputs: [output],
      }),
      keys: Object.keys(s.DEFAULT_UTXO_TO_SPENDABLE),
    };
  }));

test('inputBytes rejects an unsigned input', () =>
  both(async s => {
    const { input } = await s.switchUtxoToSpendable(fund(70_000, 9), s.DEFAULT_UTXO_TO_SPENDABLE);
    return s.inputBytes(input);
  }, 'error'));

test('wrapLazyProxy', () =>
  both(async s => {
    let n = 0;
    const o = s.wrapLazyProxy({ a: 1 } as Record<string, unknown>, 'tx', () => ++n);
    return ['tx' in o, 'b' in o, await o.tx, await o.tx, n, o.a];
  }));

// a non-integer value fails the witnessUtxo variants, which leaves the nonWitnessUtxo ones
test.each([
  ['uncompressed key', pubECDSA(privateKey, false), btc.p2wpkh(publicKey), 70_000, 'ok'],
  ['p2sh-p2ms', publicKey, btc.p2ms(1, [publicKey]), 1.5, 'ok'],
  ['p2sh-p2pkh', publicKey, btc.p2pkh(publicKey), 1.5, 'ok'],
  ['no variant', publicKey, btc.p2wpkh(publicKey), 1.5, 'error'],
] as const)('shUtxoToSpendable: %s', (_, key, script, value, outcome) =>
  both(s => {
    const utxo = fund(70_000, 9, btc.p2sh(script, s.REGTEST).address!);
    const sh = s.shUtxoToSpendable.bind(null, s.REGTEST, bytesToHex(key));
    return s.switchUtxoToSpendable({ ...utxo, value }, { sh });
  }, outcome)
);

test('wrapLazyProxy retries after a rejection', () =>
  both(async s => {
    let n = 0;
    const o = s.wrapLazyProxy({} as Record<string, unknown>, 'tx', async () => {
      if (++n === 1) throw new Error('once');
      return n;
    });
    return [await settle(() => o.tx), await o.tx, await o.tx, n];
  }));

test('SbtcApiClient requests and results', async () => {
  const run = async (s: Sbtc) => {
    const calls: unknown[] = [];
    const balances = ['0x0701' + '2a'.padStart(32, '0'), '0x09'];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push([url, init?.method, init?.headers && { ...init.headers }, init?.body]);
      if (url.endsWith('/utxo'))
        return Response.json([{ txid: 'aa'.repeat(32), vout: 1, value: 5 }]);
      if (url.endsWith('/hex')) return new Response('deadbeef');
      if (url.endsWith('/v1/fees/recommended'))
        return Response.json({ fastestFee: 3, halfHourFee: 2, hourFee: 1 });
      if (url.includes('get-current-aggregate-pubkey'))
        return Response.json({ okay: true, result: '0x0200000021' + '02' + SIGNERS });
      if (url.includes('get-balance'))
        return Response.json({ okay: true, result: balances.shift() });
      if (url.includes('/address/'))
        return Response.json({ chain_stats: { funded_txo_sum: 9, spent_txo_sum: 4 } });
      if (init?.method === 'POST' && url.endsWith('/tx')) return new Response('txid');
      return Response.json({ status: 'pending' });
    });
    const client = new s.SbtcApiClientDevenv();
    const unsigned = s.buildSbtcDepositTx({
      network: s.REGTEST,
      amountSats: 1_000,
      stacksAddress: STACKS[1],
      signersPublicKey: SIGNERS,
      maxSignerFee: 1,
      reclaimLockTime: 5,
      reclaimPublicKey: RECLAIM,
    });
    const pending = await helper(s, [fund(90_000, 1)]);
    const signed = await deposit(s, [fund(90_000, 1)]);
    const utxos = await client.fetchUtxos(ADDRESS);
    const results = [
      utxos.map(u => ({ ...u })),
      'tx' in utxos[0],
      await utxos[0].tx,
      await client.fetchTxHex('bb'.repeat(32)),
      await client.fetchFeeRates(),
      await client.fetchFeeRate('low'),
      await client.fetchFeeRate('medium'),
      await client.fetchFeeRate('high'),
      await client.broadcastTx(unsigned.transaction),
      await client.notifySbtc(unsigned),
      await settle(() => client.notifySbtc(pending)),
      await settle(() => client.notifySbtc({ ...pending, transaction: pending.transaction.hex })),
      await client.notifySbtc({ ...signed, vout: 3, transaction: signed.hex }),
      await client.fetchSignersPublicKey(),
      await client.fetchSignersAddress('SP000000000000000000002Q6VF78'),
      await client.fetchBalance(ADDRESS),
      await client.fetchSbtcBalance(STACKS[1]),
      await client.fetchSbtcBalance(STACKS[0]),
      await client.fetchDeposit('cc'.repeat(32)),
      await client.fetchDeposit({ txid: 'cc'.repeat(32), vout: 2 }),
    ];
    return { calls, results };
  };
  const result = await run(current);
  expect(result).toStrictEqual(await run(published as unknown as Sbtc));
  expect(result.results[10]).toHaveProperty('error');
  expect(result.results[11]).toHaveProperty('error');
});

test.each([
  ['status 500', () => new Response('nope', { status: 500 })],
  ['okay false', () => Response.json({ okay: false, cause: 'x' })],
  ['fetch throws', () => Promise.reject(new TypeError('fetch failed'))],
] as const)('SbtcApiClient failure: %s', (_, respond) =>
  both(s => {
    vi.stubGlobal('fetch', async () => respond());
    const client = new s.SbtcApiClientDevenv();
    const unsigned = s.buildSbtcDepositTx({
      network: s.REGTEST,
      amountSats: 1_000,
      stacksAddress: STACKS[1],
      signersPublicKey: SIGNERS,
      maxSignerFee: 1,
      reclaimLockTime: 5,
      reclaimPublicKey: RECLAIM,
    });
    // a TypeError message of the minified UMD build names other variables, so only the outcome is compared
    return Promise.all(
      [
        () => client.fetchUtxos(ADDRESS),
        () => client.fetchTxHex(TXID),
        () => client.fetchFeeRates(),
        () => client.fetchFeeRate('low'),
        () => client.broadcastTx(unsigned.transaction),
        () => client.notifySbtc(unsigned),
        () => client.fetchSignersPublicKey(),
        () => client.fetchSignersAddress(),
        () => client.fetchCallReadOnly({ contractAddress: CONTRACT, functionName: 'f' }),
        () => client.fetchBalance(ADDRESS),
        () => client.fetchSbtcBalance(STACKS[1]),
        () => client.fetchDeposit(TXID),
      ].map(fn => settle(fn).then(result => ('ok' in result ? result : 'error')))
    );
  })
);
