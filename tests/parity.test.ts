import { bech32, bech32m } from '@scure/base';
import * as btc from '@scure/btc-signer';
import { pubECDSA, pubSchnorr, sha256x2 } from '@scure/btc-signer/utils.js';
import { bytesToHex, hexToBytes } from '@stacks/common';
import { Cl } from '@stacks/transactions';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInThisContext } from 'node:vm';
import * as published from 'sbtc-0.3.2';
import { afterEach, describe, expect, test, vi } from 'vitest';
import * as source from '../src';
import { INVALID_CONTRACT_REFERENCES } from './helpers/contract-references';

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

const V2_EXPORTS = [
  'buildSbtcDepositAddressV2',
  'buildSbtcDepositScriptV2',
  'buildSbtcDepositTrV2',
  'buildSbtcDepositTxV2',
  'buildSbtcReclaimTxV2',
];
test('all published exports plus exactly the named V2 additions', () => {
  expect(Object.keys(current).sort()).toStrictEqual(
    [...Object.keys(published), ...V2_EXPORTS].sort()
  );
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

const LOCK_TIME_CASES = [1, 16, 17, 50, 950, 65_535] as const;
describe.each(LOCK_TIME_CASES)('lock time %i', reclaimLockTime => {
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
});

const UNCHANGED_RECLAIM_TX_CASES = ([17, 50, 950, 65_535] as const).flatMap(reclaimLockTime =>
  networks.map(network => ({ reclaimLockTime, network }))
);
test.each(UNCHANGED_RECLAIM_TX_CASES)(
  'reclaim tx with lock time $reclaimLockTime on $network matches sbtc@0.3.2',
  ({ reclaimLockTime, network }) =>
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

const SHORT_LOCK_RECLAIM_FEE_CASES = [
  [1, 'MAINNET', 378n, 375n],
  [1, 'TESTNET', 378n, 375n],
  [1, 'REGTEST', 378n, 375n],
  [16, 'MAINNET', 378n, 375n],
  [16, 'TESTNET', 378n, 375n],
  [16, 'REGTEST', 378n, 375n],
] as const;
test.each(SHORT_LOCK_RECLAIM_FEE_CASES)(
  'reclaim fee at lock time %i on %s',
  (reclaimLockTime, network, legacyFee, correctedFee) => {
    const build = (s: Sbtc) =>
      s.buildSbtcReclaimTx({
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
    expectReclaimFeeChange(
      build(current),
      () => build(published as unknown as Sbtc),
      100_000n,
      legacyFee,
      correctedFee
    );
  }
);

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

function expectInvalidReclaimLockTime(build: () => unknown) {
  expect(build).toThrowError(RangeError);
  expect(build).toThrowError(
    /^Reclaim lock time must be an integer between 0 and 65535 Bitcoin blocks$/
  );
}

function expectReclaimFeeChange(
  tx: ReturnType<Sbtc['buildSbtcReclaimTx']>,
  buildPublished: () => ReturnType<Sbtc['buildSbtcReclaimTx']>,
  amountSats: bigint,
  legacyFee: bigint,
  correctedFee: bigint
) {
  expect(buildPublished().fee).toBe(legacyFee);
  expect(tx.fee).toBe(correctedFee);
  // Backwards compatibility: all non-fee transaction fields must still match published 0.3.2.
  const expected = buildPublished();
  expected.updateOutput(0, { amount: amountSats - correctedFee });
  expect(bytesToHex(tx.toPSBT())).toBe(bytesToHex(expected.toPSBT()));
  return expected;
}

function signedReclaim(tx: ReturnType<Sbtc['buildSbtcReclaimTx']>) {
  tx.sign(privateKey, undefined, new Uint8Array(32));
  tx.finalize();
  return { hex: tx.hex, id: tx.id, vsize: tx.vsize, weight: tx.weight, fee: tx.fee };
}

test.each([
  ['to p2wpkh', {}],
  ['fee equal to amount', { amountSats: 378 }],
])('signed reclaim tx: %s', (_, override) =>
  both(s => {
    const tx = reclaim(s, override);
    tx.sign(privateKey, undefined, new Uint8Array(32));
    tx.finalize();
    return tx.hex;
  })
);

const SIGNED_RECLAIM_FEE_CASES = [
  ['to p2tr', { bitcoinAddress: P2TR }, 378n, 414n, 550, 138],
  ['to p2sh', { bitcoinAddress: P2SH }, 378n, 381n, 506, 127],
] as const;
test.each(SIGNED_RECLAIM_FEE_CASES)(
  'signed reclaim fee: %s',
  (_, override, legacyFee, correctedFee, weight, vsize) => {
    const tx = reclaim(current, override);
    const expected = expectReclaimFeeChange(
      tx,
      () => reclaim(published as unknown as Sbtc, override),
      100_000n,
      legacyFee,
      correctedFee
    );
    const result = signedReclaim(tx);
    expect(result).toStrictEqual(signedReclaim(expected));
    expect(result).toMatchObject({ weight, vsize, fee: correctedFee });
  }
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
  ['p2sh-p2wpkh utxo', [fund(90_000, 1, P2SH)], { paymentPublicKey: bytesToHex(publicKey) }, 'ok'],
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
    const calls: [string, unknown, unknown, unknown][] = [];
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
  const expected = await run(published as unknown as Sbtc);
  // Only the two balance URLs intentionally differ: sbtc 0.3.2 omitted sbtc-token.
  const legacyBalanceUrl =
    'http://localhost:3999/v2/contracts/call-read/SN3R84XZYA63QS28932XQF3G1J8R9PC3W76P9CSQS/get-balance';
  const balanceUrl =
    'http://localhost:3999/v2/contracts/call-read/SN3R84XZYA63QS28932XQF3G1J8R9PC3W76P9CSQS/sbtc-token/get-balance';
  expect(expected.calls[13][0]).toBe(legacyBalanceUrl);
  expect(expected.calls[14][0]).toBe(legacyBalanceUrl);
  expected.calls[13][0] = balanceUrl;
  expected.calls[14][0] = balanceUrl;
  expect(result).toStrictEqual(expected);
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

const LOCK_TIME_BOUNDARY_CASES = [127, 128, 255, 256, 32_767, 32_768] as const;
test.each(LOCK_TIME_BOUNDARY_CASES)('lock time boundary %i', reclaimLockTime =>
  both(s => {
    const tr = s.buildSbtcDepositTr({
      network: s.REGTEST,
      stacksAddress: STACKS[1],
      signersPublicKey: SIGNERS,
      maxSignerFee: s.DEFAULT_MAX_SIGNER_FEE,
      reclaimLockTime,
      reclaimPublicKey: bytesToHex(pubSchnorr(privateKey)),
    });
    const tx = reclaim(s, { reclaimLockTime });
    const psbt = bytesToHex(tx.toPSBT());
    tx.sign(privateKey, undefined, new Uint8Array(32));
    tx.finalize();
    return {
      address: tr.trOut.address,
      script: bytesToHex(tr.trOut.script),
      reclaimScript: tr.reclaimScript,
      psbt,
      hex: tx.hex,
    };
  })
);

const LOCK_TIME_FEE_BOUNDARY_CASES = [[0, 378n, 375n, 500, 125]] as const;
test.each(LOCK_TIME_FEE_BOUNDARY_CASES)(
  'lock time fee boundary %i',
  (reclaimLockTime, legacyFee, correctedFee, weight, vsize) => {
    const opts = {
      network: current.REGTEST,
      stacksAddress: STACKS[1],
      signersPublicKey: SIGNERS,
      maxSignerFee: current.DEFAULT_MAX_SIGNER_FEE,
      reclaimLockTime,
      reclaimPublicKey: bytesToHex(pubSchnorr(privateKey)),
    };
    const tr = current.buildSbtcDepositTr(opts);
    const legacyTr = published.buildSbtcDepositTr(opts);
    expect(tr.trOut.address).toBe(legacyTr.trOut.address);
    expect(tr.trOut.script).toStrictEqual(legacyTr.trOut.script);
    expect(tr.reclaimScript).toBe(legacyTr.reclaimScript);
    const tx = reclaim(current, { reclaimLockTime });
    const expected = expectReclaimFeeChange(
      tx,
      () => reclaim(published as unknown as Sbtc, { reclaimLockTime }),
      100_000n,
      legacyFee,
      correctedFee
    );
    const result = signedReclaim(tx);
    expect(result).toStrictEqual(signedReclaim(expected));
    expect(result).toMatchObject({ weight, vsize, fee: correctedFee });
  }
);

const LEGACY_LOCK_TIME_CASES = [
  {
    reclaimLockTime: 65_536,
    prefix: '03000001',
    address: 'bcrt1ptlh67xx4jp5n5020flys5tzw33jusgtpd2qnf5sz4t7emh56l2cq9w8hen',
    psbtHash: '500bfa74ac03358ac290dae5b15bfab230bd4b252f68ac307e5d2e8e6c06bbcb',
    signedHash: '41e3fb3ed16e3da904d300562df927003dcac995feb84a164f6e1affb3b80f4d',
    weight: 503,
    vsize: 126,
  },
  {
    reclaimLockTime: 8_388_607,
    prefix: '03ffff7f',
    address: 'bcrt1p7ttgccq54k7rynkhapnmm6j7thm8znh53txe0xnttxhp6hmq3j4stfeqh0',
    psbtHash: '979c20f7d1dcb97261b94acb3531feefbda035f77ae9c2c151043be7258dbc20',
    signedHash: 'e6c9f375400b0384086cd75f19ad5fcfdec946b5ac0ac44064628746c5f3f883',
    weight: 503,
    vsize: 126,
  },
  {
    reclaimLockTime: 8_388_608,
    prefix: '0400008000',
    address: 'bcrt1prysnal9ly9eeafd3eyl4dyyqt2j9m7w2x0z5vqapwd3sp456uw5q4n7d3n',
    psbtHash: '9b21b693f2dbfecd17d5cf61c67237d65972e2a96d31c680a139addb11df54c5',
    signedHash: '1f7e67cb060be3d7cee8c4a737320fd7c1157ef4717665adc46582f1c99d6d4d',
    weight: 504,
    vsize: 126,
  },
  {
    reclaimLockTime: 2 ** 31 - 1,
    prefix: '04ffffff7f',
    address: 'bcrt1ptm8rn0hcqx03su934wle64qhht304sspg8lfm8wv9lp9d9nz8l7qxpvcdj',
    psbtHash: '017f1b071721e3c4c45f5e7388b5d6005889f2bd20c1523a9e7fb0f0b0d52c84',
    signedHash: '89f4ff232312c01b5735e588a35aa3acf006961709e71d109b2b2123d81b9a1d',
    weight: 504,
    vsize: 126,
  },
  {
    reclaimLockTime: 2 ** 31,
    prefix: '050000008000',
    address: 'bcrt1p8w7wls6h85ngl4jy2szyyyp59p6cxtl0wgp95mugdzzrc4f86g3s7f6w78',
    psbtHash: '3a4bfa18e06a31d5c9d687169b8da6910ebdf298be452b44071b29725152308c',
    signedHash: '1f0c0501e471d3334e54844b693d7ed52a4e2d41e6d55383fb0df4d092ebb536',
    weight: 505,
    vsize: 127,
  },
  {
    reclaimLockTime: 2 ** 32 - 1,
    prefix: '05ffffffff00',
    address: 'bcrt1peatxwn5g65pmvuempkctu0777tvh7vq842g96tu3m6thdu60ascsavps8t',
    psbtHash: '0e6d2a7a57d640ff4c2a753b8ed12094094d8e1b3c1be22101b99dc22b3f96d3',
    signedHash: '101902e651137f27b0cea5861d7cf27bcab29542d8be755aa7dd0b7b305aaf7b',
    weight: 505,
    vsize: 127,
  },
] as const;
test.each(LEGACY_LOCK_TIME_CASES)(
  'reclaims legacy lock time $reclaimLockTime',
  ({ reclaimLockTime, prefix, address, psbtHash, signedHash, weight, vsize }) => {
    const opts = {
      network: current.REGTEST,
      stacksAddress: STACKS[1],
      signersPublicKey: SIGNERS,
      maxSignerFee: current.DEFAULT_MAX_SIGNER_FEE,
      reclaimLockTime,
      reclaimPublicKey: bytesToHex(pubSchnorr(privateKey)),
      amountSats: 100_000,
      bitcoinAddress: ADDRESS,
      txid: TXID,
      feeRate: 3,
    };
    const tr = published.buildSbtcDepositTr(opts);
    expect(tr.reclaimScript).toBe(`${prefix}b27520${opts.reclaimPublicKey}ac`);
    expect(tr.trOut.address).toBe(address);
    expect(tr.trOut.script).toStrictEqual(
      btc.OutScript.encode(btc.Address(current.REGTEST).decode(address))
    );
    const legacy = reclaim(published as unknown as Sbtc, { reclaimLockTime });
    expect(bytesToHex(sha256x2(legacy.toPSBT()))).toBe(psbtHash);
    legacy.sign(privateKey, undefined, new Uint8Array(32));
    legacy.finalize();
    expect(bytesToHex(sha256x2(hexToBytes(legacy.hex)))).toBe(signedHash);
    expect(legacy.getInput(0).sequence).toBe(reclaimLockTime);
    expect(legacy.getOutput(0).amount).toBe(99_622n);
    expect(legacy.fee).toBe(378n);
    expect(legacy.weight).toBe(weight);
    expect(legacy.vsize).toBe(vsize);

    // New deposits are strict, but existing deposits must stay reclaimable.
    expectInvalidReclaimLockTime(() => current.buildSbtcReclaimScript(opts));
    expectInvalidReclaimLockTime(() => current.buildSbtcDepositTr(opts));
    expectInvalidReclaimLockTime(() => current.buildSbtcDepositAddress(opts));
    expectInvalidReclaimLockTime(() => current.buildSbtcDepositTx(opts));
    const tx = reclaim(current, { reclaimLockTime });
    const expected = expectReclaimFeeChange(
      tx,
      () => reclaim(published as unknown as Sbtc, { reclaimLockTime }),
      100_000n,
      378n,
      BigInt(vsize * 3)
    );
    expect(tx.getInput(0).sequence).toBe(reclaimLockTime);
    expect(signedReclaim(tx)).toStrictEqual(signedReclaim(expected));
    expect(tx.weight).toBe(weight);
  }
);

const LEGACY_RECLAIM_SCRIPT_CASES = [
  [-1, '0181'],
  [1.5, '51'],
] as const;
test.each(LEGACY_RECLAIM_SCRIPT_CASES)(
  'published lock time %s encodes as %s, current rejects',
  (reclaimLockTime, prefix) => {
    const opts = {
      network: current.REGTEST,
      stacksAddress: STACKS[1],
      signersPublicKey: SIGNERS,
      maxSignerFee: current.DEFAULT_MAX_SIGNER_FEE,
      reclaimLockTime,
      reclaimPublicKey: bytesToHex(pubSchnorr(privateKey)),
    };
    const script = `${prefix}b27520${opts.reclaimPublicKey}ac`;
    expect(bytesToHex(published.buildSbtcReclaimScript(opts))).toBe(script);
    expect(published.buildSbtcDepositAddress(opts).reclaimScript).toBe(script);
    expectInvalidReclaimLockTime(() => current.buildSbtcReclaimScript(opts));
    expectInvalidReclaimLockTime(() => current.buildSbtcDepositAddress(opts));
  }
);

const depositTx = (s: Sbtc, override: object) =>
  s.buildSbtcDepositTx({
    network: s.REGTEST,
    amountSats: 1_000,
    stacksAddress: STACKS[1],
    signersPublicKey: SIGNERS,
    maxSignerFee: 80_000,
    reclaimLockTime: 950,
    reclaimPublicKey: RECLAIM,
    ...override,
  });

const DEPOSIT_TX_CASES = [
  ['max signer fee 0', { maxSignerFee: 0 }],
  ['max signer fee 2^32', { maxSignerFee: 2 ** 32 }],
  ['max signer fee 2^53 - 1', { maxSignerFee: Number.MAX_SAFE_INTEGER }],
  ['max signer fee as bigint', { maxSignerFee: 2n ** 64n - 1n }],
  ['amount 0', { amountSats: 0 }],
  ['amount 1', { amountSats: 1 }],
  ['amount 1 as bigint', { amountSats: 1n }],
  ['amount of all bitcoin', { amountSats: 2_100_000_000_000_000 }],
  ['amount 2^63 - 1', { amountSats: 2n ** 63n - 1n }],
  [
    'uppercase keys',
    { signersPublicKey: SIGNERS.toUpperCase(), reclaimPublicKey: RECLAIM.toUpperCase() },
  ],
  // @stacks/common pads odd-length hex with a leading zero
  ['odd-length signers key', { signersPublicKey: SIGNERS.replace('b', '0').slice(1) }],
  ['0x keys', { signersPublicKey: '0x' + SIGNERS, reclaimPublicKey: '0x' + RECLAIM }],
  ['mainnet multisig recipient', { stacksAddress: 'SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4' }],
  ['testnet multisig recipient', { stacksAddress: 'SNGWPN3XDAQE673MXYXF81016M50NHF5X5PWWM70' }],
  ['contract name of 40 bytes', { stacksAddress: `${STACKS[1]}.${'a'.repeat(40)}` }],
  ['recipient with empty contract name', { stacksAddress: `${STACKS[1]}.` }],
  ['recipient with two dots', { stacksAddress: `${STACKS[1]}.a.b` }],
  ['custom network', { network: { bech32: 'tb', pubKeyHash: 1, scriptHash: 2, wif: 3 } }],
] as const;
test.each(DEPOSIT_TX_CASES)('deposit tx: %s', (_, override) =>
  both(s => {
    const { transaction, address, depositScript, reclaimScript } = depositTx(s, override);
    return { address, depositScript, reclaimScript, psbt: bytesToHex(transaction.toPSBT()) };
  })
);

const DEPOSIT_TX_ERROR_CASES = [
  ['signers key of 31 bytes', { signersPublicKey: SIGNERS.slice(2) }],
  ['empty reclaim key', { reclaimPublicKey: '' }],
  ['multi-byte contract name above 40 bytes', { stacksAddress: `${STACKS[1]}.${'é'.repeat(21)}` }],
  ['empty recipient', { stacksAddress: '' }],
  ['lowercase recipient', { stacksAddress: STACKS[1].toLowerCase() }],
  ['fractional amount', { amountSats: 1.5 }],
] as const;
test.each(DEPOSIT_TX_ERROR_CASES)('deposit tx error: %s', (_, override) =>
  both(s => bytesToHex(depositTx(s, override).transaction.toPSBT()), 'error')
);

const SDK_CASES = [
  ['current', current],
  ['published', published as unknown as Sbtc],
] as const;

const DEPOSIT_TX_THROW_CASES = [
  ['max signer fee 2^64', { maxSignerFee: 2n ** 64n }],
  ['negative amount', { amountSats: -1 }],
  ['amount 2^63', { amountSats: 2n ** 63n }],
  ['network without bech32', { network: {} }],
] as const;
const DEPOSIT_TX_THROW_SDK_CASES = DEPOSIT_TX_THROW_CASES.flatMap(([name, override]) =>
  SDK_CASES.map(([implementation, s]) => [name, implementation, s, override] as const)
);
test.each(DEPOSIT_TX_THROW_SDK_CASES)(
  'deposit tx throws: %s (%s)',
  (_, _implementation, s, override) =>
    expect(() => depositTx(s, override).transaction.toPSBT()).toThrow()
);

const destinations = (network: Sbtc['REGTEST']) => ({
  p2pkh: btc.p2pkh(publicKey, network).address!,
  p2sh: btc.p2sh(btc.p2wpkh(publicKey, network), network).address!,
  p2wpkh: btc.p2wpkh(publicKey, network).address!,
  p2wsh: btc.p2wsh(btc.p2pkh(publicKey, network), network).address!,
  p2tr: btc.p2tr(pubSchnorr(privateKey), undefined, network).address!,
});
const DESTINATION_CASES = networks.flatMap(network =>
  Object.keys(destinations(current.REGTEST)).map(type => [network, type] as const)
);

test.each(DESTINATION_CASES.filter(([, type]) => type === 'p2wpkh'))(
  'signed reclaim tx on %s to %s',
  (network, type) =>
    both(s => {
      const bitcoinAddress = destinations(s[network])[type as 'p2tr'];
      const tx = reclaim(s, { network: s[network], bitcoinAddress, amountSats: 546n, feeRate: 1 });
      tx.sign(privateKey, undefined, new Uint8Array(32));
      tx.finalize();
      return { hex: tx.hex, id: tx.id, vsize: tx.vsize, weight: tx.weight, fee: tx.fee };
    })
);

const RECLAIM_DESTINATION_FEE_CASES = networks.flatMap(network =>
  (
    [
      ['p2pkh', 126n, 129n, 514, 129],
      ['p2sh', 126n, 127n, 506, 127],
      ['p2wsh', 126n, 138n, 550, 138],
      ['p2tr', 126n, 138n, 550, 138],
    ] as const
  ).map(
    ([type, legacyFee, correctedFee, weight, vsize]) =>
      [network, type, legacyFee, correctedFee, weight, vsize] as const
  )
);
test.each(RECLAIM_DESTINATION_FEE_CASES)(
  'signed reclaim fee on %s to %s',
  (network, type, legacyFee, correctedFee, weight, vsize) => {
    const override = {
      network: current[network],
      bitcoinAddress: destinations(current[network])[type],
      amountSats: 546n,
      feeRate: 1,
    };
    const tx = reclaim(current, override);
    const expected = expectReclaimFeeChange(
      tx,
      () => reclaim(published as unknown as Sbtc, override),
      546n,
      legacyFee,
      correctedFee
    );
    const result = signedReclaim(tx);
    expect(result).toStrictEqual(signedReclaim(expected));
    expect(result).toMatchObject({ weight, vsize, fee: correctedFee });
  }
);

test.each(DESTINATION_CASES)('sbtcDepositHelper on %s with %s change', (network, type) =>
  both(async s => {
    const bitcoinChangeAddress = destinations(s[network])[type as 'p2tr'];
    const { transaction } = await helper(s, [fund(90_000, 1)], {
      network: s[network],
      bitcoinChangeAddress,
    });
    const psbt = bytesToHex(transaction.toPSBT());
    transaction.sign(privateKey);
    transaction.finalize();
    const { hex, id, vsize, weight, fee } = transaction;
    return { psbt, hex, id, vsize, weight, fee };
  })
);

const RECLAIM_TX_CASES = [
  ['uppercase txid', { txid: TXID.toUpperCase() }],
  ['uppercase bech32 address', { bitcoinAddress: ADDRESS.toUpperCase() }],
  ['fee rate 0', { feeRate: 0 }],
  ['negative fee rate', { feeRate: -1 }],
  ['vout 2^32 - 1', { vout: 2 ** 32 - 1 }],
  ['amount as bigint', { amountSats: 100_000n }],
] as const;
test.each(RECLAIM_TX_CASES)('reclaim tx: %s', (_, override) =>
  both(s => bytesToHex(reclaim(s, override).toPSBT()))
);

test('reclaim fee: testnet address on regtest', () => {
  const override = { bitcoinAddress: btc.p2pkh(publicKey, current.TESTNET).address! };
  expectReclaimFeeChange(
    reclaim(current, override),
    () => reclaim(published as unknown as Sbtc, override),
    100_000n,
    378n,
    387n
  );
});

const RECLAIM_TX_THROW_CASES = [
  ['0x txid', { txid: '0x' + TXID }],
  ['txid of 31 bytes', { txid: TXID.slice(2) }],
  ['mixed-case bech32 address', { bitcoinAddress: 'BCRT1' + ADDRESS.slice(5) }],
  [
    'bech32 address with a bad checksum',
    { bitcoinAddress: ADDRESS.slice(0, -1) + (ADDRESS.endsWith('q') ? 'p' : 'q') },
  ],
  [
    'witness version 0 as bech32m',
    { bitcoinAddress: bech32m.encode('bcrt', [0, ...bech32m.toWords(new Uint8Array(20))]) },
  ],
  [
    'witness version 1 as bech32',
    { bitcoinAddress: bech32.encode('bcrt', [1, ...bech32.toWords(new Uint8Array(32).fill(2))]) },
  ],
  [
    'witness version 2',
    { bitcoinAddress: bech32m.encode('bcrt', [2, ...bech32m.toWords(new Uint8Array(32).fill(2))]) },
  ],
  [
    'p2tr address with an x coordinate off the curve',
    {
      bitcoinAddress: bech32m.encode('bcrt', [
        1,
        ...bech32m.toWords(new Uint8Array(32).fill(0xff)),
      ]),
    },
  ],
  ['empty address', { bitcoinAddress: '' }],
  ['fee rate NaN', { feeRate: NaN }],
  ['fractional vout', { vout: 0.5 }],
  ['vout 2^32', { vout: 2 ** 32 }],
  ['fractional amount', { amountSats: 1000.5 }],
] as const;
const RECLAIM_TX_THROW_SDK_CASES = RECLAIM_TX_THROW_CASES.flatMap(([name, override]) =>
  SDK_CASES.map(([implementation, s]) => [name, implementation, s, override] as const)
);
test.each(RECLAIM_TX_THROW_SDK_CASES)(
  'reclaim tx throws: %s (%s)',
  (_, _implementation, s, override) => expect(() => reclaim(s, override)).toThrow()
);

test.each(SDK_CASES)('unsigned reclaim tx does not finalize (%s)', (_, s) => {
  const tx = reclaim(s, {});
  expect(() => tx.finalize()).toThrow();
});

test.each(SDK_CASES)('reclaim tx rejects signing with another key (%s)', (_, s) => {
  const tx = reclaim(s, {});
  expect(() => tx.sign(new Uint8Array(32).fill(3))).toThrow();
});

function fundSegwit(address = ADDRESS) {
  const tx = new btc.Transaction();
  tx.addInput({
    txid: new Uint8Array(32).fill(7),
    index: 0,
    witnessUtxo: { script: btc.p2wpkh(publicKey).script, amount: 200_000n },
  });
  tx.addOutputAddress(P2TR, 1_000n, current.REGTEST);
  tx.addOutputAddress(address, 90_000n, current.REGTEST);
  tx.sign(privateKey);
  tx.finalize();
  return { txid: tx.id, vout: 1, value: 90_000, tx: tx.hex };
}
const P2SH_P2PKH = btc.p2sh(btc.p2pkh(publicKey), current.REGTEST).address!;
const sh = { paymentPublicKey: bytesToHex(publicKey) };
const many = (n: number, value: number) => Array.from({ length: n }, (_, i) => fund(value, i + 1));

const DEPOSIT_HELPER_CASES = [
  ['segwit funding tx, second output', [fundSegwit()], {}, 'ok'],
  ['segwit funding tx, p2sh-p2wpkh', [fundSegwit(P2SH)], sh, 'ok'],
  ['segwit funding tx, p2sh-p2pkh', [fundSegwit(P2SH_P2PKH)], sh, 'ok'],
  [
    'uppercase funding tx hex',
    [{ ...fund(90_000, 1), tx: fund(90_000, 1).tx.toUpperCase() }],
    {},
    'ok',
  ],
  [
    'uppercase utxo txid',
    [{ ...fund(90_000, 1), txid: fund(90_000, 1).txid.toUpperCase() }],
    {},
    'ok',
  ],
  ['40 equal utxos, all needed', many(40, 1_350), { feeRate: 1 }, 'ok'],
  ['40 equal utxos, first ones taken', many(40, 30_000), {}, 'ok'],
  ['ascending utxos', [fund(10_000, 1), fund(20_000, 2), fund(40_000, 3)], {}, 'ok'],
  ['descending utxos', [fund(40_000, 3), fund(20_000, 2), fund(10_000, 1)], {}, 'ok'],
  [
    'unspendable utxo between spendable ones',
    [fund(30_000, 1), fund(90_000, 2, P2TR), fund(30_000, 3)],
    {},
    'ok',
  ],
  [
    'mixed p2wpkh and p2sh utxos',
    [fund(30_000, 1), fund(30_000, 2, P2SH), fund(30_000, 3, P2SH_P2PKH)],
    sh,
    'ok',
  ],
  ['fee rate 0', [fund(50_000, 1)], { feeRate: 0 }, 'ok'],
  ['fee rate 1000', [fund(900_000, 1)], { feeRate: 1_000 }, 'ok'],
  ['amount 0', [fund(90_000, 1)], { amountSats: 0 }, 'ok'],
  ['amount 1', [fund(90_000, 1)], { amountSats: 1 }, 'ok'],
  ['amount as bigint', [fund(90_000, 1)], { amountSats: 50_000n }, 'ok'],
  [
    'max signer fee and lock time',
    [fund(90_000, 1)],
    { maxSignerFee: 1, reclaimLockTime: 144 },
    'ok',
  ],
  ['utxo value below the real output', [{ ...fund(90_000, 1), value: 60_000 }], {}, 'ok'],
  ['no utxos', [], {}, 'error'],
  ['legacy builder accepts duplicate outpoints', [fund(30_000, 1), fund(30_000, 1)], {}, 'ok'],
  ['utxo vout out of range', [{ ...fund(90_000, 1), vout: 1 }], {}, 'error'],
  [
    'legacy builder accepts mismatched funding txid',
    [{ ...fund(90_000, 1, P2SH_P2PKH), txid: TXID }],
    sh,
    'ok',
  ],
  ['funding tx is not hex', [{ ...fund(90_000, 1), tx: 'zz' }], {}, 'error'],
  [
    'x-only payment key',
    [fund(90_000, 1, P2SH)],
    { paymentPublicKey: bytesToHex(pubSchnorr(privateKey)) },
    'error',
  ],
  [
    'payment key off the curve',
    [fund(90_000, 1, P2SH)],
    { paymentPublicKey: '02' + 'ff'.repeat(32) },
    'error',
  ],
  [
    'payment key of another wallet',
    [fund(90_000, 1, P2SH)],
    { paymentPublicKey: bytesToHex(pubECDSA(new Uint8Array(32).fill(3))) },
    'error',
  ],
] as const;
test.each(DEPOSIT_HELPER_CASES)('sbtcDepositHelper: %s', (name, utxos, options, outcome) => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  return both(async s => {
    vi.mocked(console.warn).mockClear();
    const { transaction } = await helper(s, [...utxos] as ReturnType<typeof fund>[], options);
    if (name === '40 equal utxos, all needed') expect(transaction.inputsLength).toBe(40);
    const psbt = bytesToHex(transaction.toPSBT());
    transaction.sign(privateKey);
    transaction.finalize();
    const { hex, id, vsize, weight, fee } = transaction;
    return {
      psbt,
      hex,
      id,
      vsize,
      weight,
      fee,
      warnings: vi.mocked(console.warn).mock.calls.length,
    };
  }, outcome);
});

test.each(SDK_CASES)(
  'sbtcDepositHelper throws: change address of another network (%s)',
  async (_, s) => {
    const utxos = [fund(90_000, 1)];
    await expect(helper(s, utxos, { bitcoinChangeAddress: MAINNET_ADDRESS })).rejects.toThrow();
  }
);

test('sbtcDepositHelper awaits a lazy funding tx and skips one that fails to load', () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  return both(s =>
    deposit(s, [], {
      utxos: [
        { ...fund(90_000, 1), tx: Promise.reject(new Error('offline')) },
        s.wrapLazyProxy(
          { ...fund(90_000, 2), tx: undefined },
          'tx',
          async () => fund(90_000, 2).tx
        ),
      ],
    })
  );
});

// sbtc 0.3.2 writes the bound `sh` function into the shared default object
test('paymentPublicKey stays on DEFAULT_UTXO_TO_SPENDABLE for later calls', () =>
  both(async s => {
    const previous = s.DEFAULT_UTXO_TO_SPENDABLE.sh;
    delete s.DEFAULT_UTXO_TO_SPENDABLE.sh;
    try {
      await deposit(s, [fund(90_000, 1, P2SH)], sh);
      const later = await deposit(s, [fund(90_000, 2, P2SH)]);
      return [later, Object.keys(s.DEFAULT_UTXO_TO_SPENDABLE)];
    } finally {
      if (previous) s.DEFAULT_UTXO_TO_SPENDABLE.sh = previous;
      else delete s.DEFAULT_UTXO_TO_SPENDABLE.sh;
    }
  }));

test('helpers that the deposit helper calls, called directly', () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  return both(async s => {
    const utxo = fund(70_000, 9);
    const tx = btc.Transaction.fromRaw(hexToBytes(utxo.tx), { allowUnknownInputs: true });
    const output = tx.getOutput(0);
    const opts = {
      tx,
      txHex: utxo.tx,
      utxo,
      output,
      spendScript: btc.OutScript.decode(output.script!),
    };
    const { transaction } = s.buildSbtcDepositTx({
      network: s.REGTEST,
      amountSats: 1_000,
      stacksAddress: STACKS[1],
      signersPublicKey: SIGNERS,
      maxSignerFee: 1,
      reclaimLockTime: 5,
      reclaimPublicKey: RECLAIM,
    });
    const signed = await helper(s, [utxo]);
    signed.transaction.sign(privateKey);
    signed.transaction.finalize();
    const finalInput = signed.transaction.getInput(0);
    const scripts = [
      btc.p2pkh(publicKey).script,
      btc.p2sh(btc.p2wpkh(publicKey)).script,
      btc.p2wsh(btc.p2pkh(publicKey)).script,
      btc.p2tr(pubSchnorr(privateKey)).script,
      btc.Script.encode(['RETURN', new Uint8Array(80)]),
    ];
    return {
      wpkh: s.wpkhUtxoToSpendable(opts as never),
      wpkhNoScript: await settle(() => s.wpkhUtxoToSpendable({ ...opts, output: {} } as never)),
      shNoScript: await settle(() =>
        s.shUtxoToSpendable(s.REGTEST, bytesToHex(publicKey), { ...opts, output: {} } as never)
      ),
      voutOutOfRange:
        'error' in
        (await settle(() =>
          s.switchUtxoToSpendable({ ...utxo, vout: 1 }, s.DEFAULT_UTXO_TO_SPENDABLE)
        )),
      noHandler: await settle(() => s.switchUtxoToSpendable(utxo, {})),
      payment: await s.paymentInfo({
        tx: transaction,
        feeRate: 2,
        utxos: [utxo],
        utxoToSpendable: { wpkh: s.wpkhUtxoToSpendable },
      }),
      inputBytes: s.inputBytes(finalInput),
      txBytes: s.txBytes(
        [finalInput, finalInput],
        scripts.map(script => ({ script, amount: 1n }))
      ),
      outputBytes: scripts.map(script => s.outputBytes({ script, amount: 1n })),
      // Omit `vsize` to exercise @scure/btc-signer's size fallback.
      selectByInputBytes: await s.utxoSelect({
        feeRate: 1.5,
        utxos: [utxo],
        utxoToSpendables: { wpkh: () => ({ input: finalInput }) },
        outputs: [{ script: scripts[0], amount: 1_000n }],
      }),
      selectWithoutAmount:
        'error' in
        (await settle(() =>
          s.utxoSelect({
            feeRate: 1,
            utxos: [utxo],
            utxoToSpendables: s.DEFAULT_UTXO_TO_SPENDABLE,
            outputs: [{ script: scripts[0] }],
          })
        )),
      sleep: await s.sleep(0),
    };
  });
});

const API_CLIENT_CASES = [
  ['SbtcApiClient', 'http://stx/v2/contracts/call-read/SP000000000000000000002Q6VF78'],
  [
    'SbtcApiClientMainnet',
    'https://api.hiro.so/v2/contracts/call-read/SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4',
  ],
  [
    'SbtcApiClientTestnet',
    'https://api.testnet.hiro.so/v2/contracts/call-read/SNGWPN3XDAQE673MXYXF81016M50NHF5X5PWWM70',
  ],
] as const;
test.each(API_CLIENT_CASES)('%s requests', async (name, balanceContractUrl) => {
  const run = async (s: Sbtc) => {
    const calls: [string, unknown, unknown, unknown][] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push([url, init?.method, init?.headers && { ...init.headers }, init?.body]);
      if (url.includes('/v2/contracts/call-read/'))
        return Response.json({ okay: true, result: '0x0200000021' + '02' + SIGNERS });
      return Response.json({
        fastestFee: 3,
        chain_stats: { funded_txo_sum: 9, spent_txo_sum: 4 },
      });
    });
    const client = new s[name]({
      sbtcContract: 'SP000000000000000000002Q6VF78',
      btcApiUrl: 'http://btc',
      stxApiUrl: 'http://stx',
      sbtcApiUrl: 'http://sbtc',
      ...(name === 'SbtcApiClient' ? {} : { stxApiUrl: undefined, btcApiUrl: undefined }),
    } as never);
    const defaults = name === 'SbtcApiClient' ? client : new s[name](undefined as never);
    const results = [
      client.config,
      await client.fetchCallReadOnly({
        contractAddress: CONTRACT,
        functionName: 'get-thing?',
        args: [Cl.uint(1), Cl.principal(STACKS[1])],
        sender: STACKS[0],
      }),
      await client.fetchSignersPublicKey(STACKS[0]),
      await client.fetchSignersAddress(),
      await defaults.fetchFeeRate('high'),
      await defaults.fetchBalance(MAINNET_ADDRESS),
      await defaults.fetchSbtcBalance(CONTRACT),
      await defaults.fetchDeposit({ txid: TXID, vout: 7 }),
      await defaults.fetchDeposit({ txid: TXID } as never),
    ];
    return { calls, results };
  };
  const actual = await run(current);
  const expected = await run(published as unknown as Sbtc);
  // Published 0.3.2 omitted the token contract name, so this URL intentionally differs.
  expect(expected.calls[5][0]).toBe(`${balanceContractUrl}/get-balance`);
  expected.calls[5][0] = `${balanceContractUrl}/sbtc-token/get-balance`;
  expect(actual).toStrictEqual(expected);
});

const DEPOSIT_HTTP_ERROR_STATUSES = [400, 404, 405, 500] as const;
test.each(DEPOSIT_HTTP_ERROR_STATUSES)(
  'fetchDeposit intentionally rejects HTTP %s instead of returning the error body',
  async status => {
    const body = { message: status === 404 ? 'Resource not found' : 'Request failed' };
    vi.stubGlobal('fetch', async () => Response.json(body, { status }));

    expect(await new published.SbtcApiClientDevenv().fetchDeposit(TXID)).toStrictEqual(body);
    await expect(new current.SbtcApiClientDevenv().fetchDeposit(TXID)).rejects.toThrow(
      new Error(`Failed to fetch deposit: HTTP ${status}`)
    );
  }
);

const ERROR_BODY_CANCELLATIONS = ['fulfilled', 'rejected', 'pending'] as const;
test.each(ERROR_BODY_CANCELLATIONS)(
  'fetchDeposit initiates %s cancellation without reading the error body',
  { timeout: 1_000 },
  async mode => {
    const read = vi.fn();
    const cancel = vi.fn(() => {
      if (mode === 'rejected') return Promise.reject(new Error('Cancellation failed'));
      if (mode === 'pending') return new Promise<void>(() => {});
      return Promise.resolve();
    });
    const body = new ReadableStream<Uint8Array>({ pull: read, cancel }, { highWaterMark: 0 });
    const response = new Response(body, { status: 503 });
    const json = vi.spyOn(response, 'json');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => response)
    );

    await expect(new current.SbtcApiClientDevenv().fetchDeposit(TXID)).rejects.toThrow(
      new Error('Failed to fetch deposit: HTTP 503')
    );
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(response.bodyUsed).toBe(true);
    expect(read).not.toHaveBeenCalled();
    expect(json).not.toHaveBeenCalled();
  }
);

test('fetchDeposit preserves HTTP status with a null response body', async () => {
  const response = new Response(null, { status: 503 });
  const json = vi.spyOn(response, 'json');
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => response)
  );
  await expect(new current.SbtcApiClientDevenv().fetchDeposit(TXID)).rejects.toThrow(
    new Error('Failed to fetch deposit: HTTP 503')
  );
  expect(json).not.toHaveBeenCalled();
});

test('fetchSbtcBalance preserves an already qualified custom contract', () =>
  both(async s => {
    const calls: unknown[] = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      calls.push([url, init]);
      return Response.json({ okay: true, result: Cl.serialize(Cl.ok(Cl.uint(9))) });
    });
    const client = new s.SbtcApiClientMainnet({
      stxApiUrl: 'http://stx',
      sbtcContract: 'SP000000000000000000002Q6VF78.sbtc-token',
    });
    return { balance: await client.fetchSbtcBalance(STACKS[1]), calls, config: client.config };
  }));

const CONTRACT_FORM_CLIENTS = [
  'SbtcApiClient',
  'SbtcApiClientMainnet',
  'SbtcApiClientTestnet',
  'SbtcApiClientDevenv',
] as const;
test.each(CONTRACT_FORM_CLIENTS)('%s accepts both contract config forms', async name => {
  for (const suffix of ['', '.sbtc-token', '.custom-token', `.${'a'.repeat(128)}`]) {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      calls.push(url);
      return Response.json({
        okay: true,
        result: url.endsWith('/get-balance')
          ? Cl.serialize(Cl.ok(Cl.uint(9)))
          : `0x0200000021${'02' + SIGNERS}`,
      });
    });
    const deployer = 'SP000000000000000000002Q6VF78';
    const client = new current[name]({
      stxApiUrl: 'http://stx',
      btcApiUrl: 'http://btc',
      sbtcApiUrl: 'http://emily',
      sbtcContract: `${deployer}${suffix}`,
    });
    const config = { ...client.config };
    const network = current.REGTEST;

    expect(await client.fetchSbtcBalance(STACKS[1])).toBe(9n);
    expect(await client.fetchSignersPublicKey()).toBe(SIGNERS);
    expect(await client.fetchSignersAddress()).toBe(btc.p2tr(SIGNERS, undefined, network).address);
    expect(await client.fetchSignersPublicKey(`${STACKS[0]}${suffix}`)).toBe(SIGNERS);
    expect(await client.fetchSignersAddress(`${STACKS[0]}${suffix}`)).toBe(
      btc.p2tr(SIGNERS, undefined, network).address
    );
    const token = suffix ? suffix.slice(1) : 'sbtc-token';
    expect(
      await client.fetchCallReadOnly({
        contractAddress: `${deployer}.${token}`,
        functionName: 'get-balance',
      })
    ).toEqual(Cl.ok(Cl.uint(9)));
    const base = 'http://stx/v2/contracts/call-read';
    const registry = 'sbtc-registry/get-current-aggregate-pubkey';
    expect(calls).toStrictEqual([
      `${base}/${deployer}/${suffix ? suffix.slice(1) : 'sbtc-token'}/get-balance`,
      `${base}/${deployer}/${registry}`,
      `${base}/${deployer}/${registry}`,
      `${base}/${STACKS[0]}/${registry}`,
      `${base}/${STACKS[0]}/${registry}`,
      `${base}/${deployer}/${token}/get-balance`,
    ]);
    expect(client.config).toStrictEqual(config);
  }
});

const INVALID_CONTRACT_CLIENT_CASES = [
  'SbtcApiClient',
  'SbtcApiClientMainnet',
  'SbtcApiClientTestnet',
  'SbtcApiClientDevenv',
] as const;
test.each(INVALID_CONTRACT_CLIENT_CASES)('%s rejects invalid references', async name => {
  const fetch = vi.fn(async () => {
    throw new Error('HTTP must not be attempted');
  });
  vi.stubGlobal('fetch', fetch);
  for (const reference of INVALID_CONTRACT_REFERENCES) {
    const client = new current[name]({
      ...new current.SbtcApiClientMainnet().config,
      sbtcContract: reference,
    });
    const config = { ...client.config };
    await expect(client.fetchSignersPublicKey()).rejects.toThrow();
    await expect(client.fetchSignersAddress()).rejects.toThrow();
    await expect(client.fetchSbtcBalance(STACKS[1])).rejects.toThrow();
    const explicit = new current[name]({
      ...config,
      sbtcContract: 'ST000000000000000000002AMW42H',
    });
    await expect(explicit.fetchSignersPublicKey(reference)).rejects.toThrow();
    await expect(explicit.fetchSignersAddress(reference)).rejects.toThrow();
    await expect(
      client.fetchCallReadOnly({ contractAddress: reference, functionName: 'get-name' })
    ).rejects.toThrow();
    expect(client.config).toStrictEqual(config);
  }
  const client = new current[name](new current.SbtcApiClientMainnet().config);
  await expect(
    client.fetchCallReadOnly({
      contractAddress: 'ST000000000000000000002AMW42H',
      functionName: 'get-name',
    })
  ).rejects.toThrow('Expected a qualified Stacks contract identifier');
  expect(fetch).not.toHaveBeenCalled();
});

test('contract reference parser is not part of the public SDK exports', () => {
  expect(current).not.toHaveProperty('parseContractReference');
});

describe('@scure/btc-signer changes described in the 0.4.0 release notes', () => {
  const legacy = published as unknown as Sbtc;

  test('toPSBT(2) adds two global fields and reverses input txids', () => {
    const txid = '0123456789abcdef'.repeat(4);
    const psbtV2 = (s: Sbtc) => {
      const { transaction } = depositTx(s, {});
      transaction.addInput({ txid, index: 0 });
      return bytesToHex(transaction.toPSBT(2));
    };
    const globals = '01040101' + '01050101'; // input count, output count
    const version = '01fb0402000000';
    expect(psbtV2(legacy)).toContain(`${globals}${version}`);
    expect(psbtV2(legacy)).toContain(`010e20${txid}`);
    // fallback locktime 0 before the counts, modifiable flags after them
    expect(psbtV2(current)).toMatch(new RegExp(`01030400000000${globals}010601..${version}`));
    expect(psbtV2(current)).toContain(`010e20${bytesToHex(hexToBytes(txid).reverse())}`);
  });

  test.each([
    ['P2WPKH', ADDRESS, false],
    ['P2SH', P2SH, true],
  ])(
    'a transaction with a %s input has an id before it is finalized',
    async (_, address, changes) => {
      const options = { paymentPublicKey: bytesToHex(publicKey) };
      const unsigned = await helper(legacy, [fund(90_000, 1, address)], options);
      expect(() => unsigned.transaction.id).toThrow('Transaction is not finalized');

      const { transaction } = await helper(current, [fund(90_000, 1, address)], options);
      const { id, hash } = transaction;
      transaction.sign(privateKey);
      transaction.finalize();
      expect(transaction.id !== id).toBe(changes);
      expect(transaction.hash !== hash).toBe(changes);
    }
  );

  test.each([
    ['pay-to-public-key', `2102${'ff'.repeat(32)}ac`],
    ['bare multisig', `512102${'ff'.repeat(32)}51ae`],
    ['Taproot', `5120${'ff'.repeat(32)}`],
  ])('a UTXO next to a %s output with an invalid public key is accepted', async (_, script) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const funding = btc.RawTx.decode(hexToBytes(fund(90_000, 1).tx));
    funding.outputs.push({ amount: 1_000n, script: hexToBytes(script) });
    const raw = btc.RawTx.encode(funding);
    const utxo = {
      txid: bytesToHex(sha256x2(raw).reverse()),
      vout: 0,
      value: 90_000,
      tx: bytesToHex(raw),
    };
    await expect(helper(legacy, [utxo])).rejects.toThrow('Not enough funds');
    expect((await helper(current, [utxo])).transaction.inputsLength).toBe(1);
  });
});
