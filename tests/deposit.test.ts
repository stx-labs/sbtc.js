import * as btc from '@scure/btc-signer';
import { pubECDSA } from '@scure/btc-signer/utils.js';
import { bytesToHex } from '@stacks/common';
import { expect, test } from 'vitest';
import { MAINNET, REGTEST, TESTNET, buildSbtcReclaimTx } from '../src';

const key = new Uint8Array(32).fill(1);
const publicKey = bytesToHex(btc.utils.pubSchnorr(key));
const signersPublicKey = '14c515722f2b61f9bc8bfbcd48422988533007602c74f3145616817f27302237';

const LOCK_TIME_OPTIONS = {
  network: REGTEST,
  stacksAddress: 'STGSJA8EMYDBAJDX6Z4ED8CWW071B6NB97SRAM1E',
  signersPublicKey,
  reclaimPublicKey: publicKey,
  maxSignerFee: 20_000,
  amountSats: 100_000,
  bitcoinAddress: btc.p2tr(publicKey, undefined, REGTEST).address!,
  txid: '00'.repeat(32),
  feeRate: 1,
};

const reclaimTx = (reclaimLockTime: number) =>
  buildSbtcReclaimTx({ ...LOCK_TIME_OPTIONS, reclaimLockTime });

const INVALID_RECLAIM_TX_LOCK_TIME_CASES = [
  -1,
  -0.5,
  0.5,
  1.5,
  16.5,
  NaN,
  Infinity,
  -Infinity,
  2 ** 32,
] as const;
test.each(INVALID_RECLAIM_TX_LOCK_TIME_CASES)(
  'buildSbtcReclaimTx rejects lock time %s',
  reclaimLockTime => {
    expect(() => reclaimTx(reclaimLockTime)).toThrowError(RangeError);
    expect(() => reclaimTx(reclaimLockTime)).toThrowError(
      'Reclaim lock time must be an unsigned 32-bit integer'
    );
  }
);

// sbtc <=0.3.2 deposits may commit to any unsigned 32-bit CSV operand.
const RECLAIM_TX_LOCK_TIME_CASES = [
  [0, '00'],
  [1, '51'],
  [3, '53'],
  [16, '60'],
  [17, '0111'],
  [950, '02b603'],
  [65_535, '03ffff00'],
  [65_536, '03000001'],
  [65_537, '03010001'],
  [2 ** 22, '03000040'],
  [2 ** 31, '050000008000'],
  [2 ** 32 - 1, '05ffffffff00'],
] as const;
test.each(RECLAIM_TX_LOCK_TIME_CASES)(
  'buildSbtcReclaimTx reproduces lock time %i as %s',
  (reclaimLockTime, prefix) => {
    const input = reclaimTx(reclaimLockTime).getInput(0);
    expect(input.sequence).toBe(reclaimLockTime);
    expect(bytesToHex(input.tapLeafScript![0][1])).toBe(`${prefix}b27520${publicKey}acc0`);
  }
);

const RECLAIM_DESTINATION_CASES = (
  [
    ['p2pkh', btc.p2pkh(pubECDSA(key), REGTEST).address!, 514, 129],
    ['p2sh', btc.p2sh(btc.p2wpkh(pubECDSA(key), REGTEST), REGTEST).address!, 506, 127],
    ['p2wpkh', btc.p2wpkh(pubECDSA(key), REGTEST).address!, 502, 126],
    ['p2wsh', btc.p2wsh(btc.p2pkh(pubECDSA(key), REGTEST), REGTEST).address!, 550, 138],
    ['p2tr', btc.p2tr(publicKey, undefined, REGTEST).address!, 550, 138],
  ] as const
).flatMap(([type, address, weight, vsize]) =>
  [1, 1.01, 2.5].map(feeRate => ({ type, address, weight, vsize, feeRate }))
);
test.each(RECLAIM_DESTINATION_CASES)(
  'reclaim to $type pays $feeRate sat/vB',
  ({ address, weight, vsize, feeRate }) => {
    const tx = buildSbtcReclaimTx({
      network: REGTEST,
      amountSats: 100_000,
      bitcoinAddress: address,
      stacksAddress: 'STGSJA8EMYDBAJDX6Z4ED8CWW071B6NB97SRAM1E',
      signersPublicKey,
      reclaimPublicKey: publicKey,
      txid: '00'.repeat(32),
      feeRate,
    });
    expect(tx.isFinal).toBe(false);
    expect(tx.getInput(0).finalScriptWitness).toBeUndefined();
    expect(tx.getInput(0).tapScriptSig).toBeUndefined();
    tx.sign(key, undefined, new Uint8Array(32));
    tx.finalize();

    expect(tx.weight).toBe(weight);
    expect(tx.vsize).toBe(vsize);
    expect(tx.toBytes(true, false).length * 3 + tx.toBytes(true, true).length).toBe(weight);
    expect(tx.getInput(0).finalScriptWitness!.map(item => item.length)).toEqual([64, 39, 65]);
    const fee = BigInt(Math.ceil(vsize * feeRate));
    expect(tx.fee).toBe(fee);
    expect(tx.getOutput(0).amount).toBe(100_000n - fee);
  }
);

const RECLAIM_LOCK_TIME_CASES = [
  [0, 548, 137],
  [1, 548, 137],
  [16, 548, 137],
  [17, 549, 138],
  [127, 549, 138],
  [128, 550, 138],
  [255, 550, 138],
  [256, 550, 138],
  [32_767, 550, 138],
  [32_768, 551, 138],
  [65_535, 551, 138],
] as const;
test.each(RECLAIM_LOCK_TIME_CASES)(
  'reclaim fee includes script-number size at lock time %i',
  (reclaimLockTime, weight, vsize) => {
    const tx = buildSbtcReclaimTx({
      network: REGTEST,
      amountSats: 100_000n,
      bitcoinAddress: btc.p2tr(publicKey, undefined, REGTEST).address!,
      stacksAddress: 'STGSJA8EMYDBAJDX6Z4ED8CWW071B6NB97SRAM1E',
      signersPublicKey,
      reclaimLockTime,
      reclaimPublicKey: publicKey,
      txid: '00'.repeat(32),
      feeRate: 2.5,
    });
    tx.sign(key, undefined, new Uint8Array(32));
    tx.finalize();

    expect(tx.getInput(0).sequence).toBe(reclaimLockTime);
    expect(tx.weight).toBe(weight);
    expect(tx.vsize).toBe(vsize);
    expect(tx.fee).toBe(BigInt(Math.ceil(vsize * 2.5)));
  }
);

const RECLAIM_NETWORK_CASES = [
  ['mainnet', MAINNET, 100_000],
  ['testnet', TESTNET, 100_000n],
  ['regtest', REGTEST, 100_000],
  ['custom', { ...TESTNET, bech32: 'custom', pubKeyHash: 1, scriptHash: 2, wif: 3 }, 100_000n],
] as const;
test.each(RECLAIM_NETWORK_CASES)('reclaim fee on %s', (_, network, amountSats) => {
  const tx = buildSbtcReclaimTx({
    network,
    amountSats,
    bitcoinAddress: btc.p2tr(publicKey, undefined, network).address!,
    stacksAddress: 'STGSJA8EMYDBAJDX6Z4ED8CWW071B6NB97SRAM1E',
    signersPublicKey,
    reclaimPublicKey: publicKey,
    txid: '00'.repeat(32),
    feeRate: 1.01,
  });
  tx.sign(key, undefined, new Uint8Array(32));
  tx.finalize();

  expect(tx.vsize).toBe(138);
  expect(tx.fee).toBe(140n);
  expect(tx.getOutput(0).amount).toBe(BigInt(amountSats) - 140n);
});

const RECLAIM_AMOUNT_CASES = [
  [140, false],
  [140n, false],
  [139, true],
  [139n, true],
] as const;
test.each(RECLAIM_AMOUNT_CASES)(
  'reclaim amount %s, fee exceeds amount: %s',
  (amountSats, throws) => {
    const build = () =>
      buildSbtcReclaimTx({
        network: REGTEST,
        amountSats,
        bitcoinAddress: btc.p2tr(publicKey, undefined, REGTEST).address!,
        stacksAddress: 'STGSJA8EMYDBAJDX6Z4ED8CWW071B6NB97SRAM1E',
        signersPublicKey,
        reclaimPublicKey: publicKey,
        txid: '00'.repeat(32),
        feeRate: 1.01,
      });
    if (throws) {
      expect(build).toThrow('Fee is higher than reclaim amount');
      return;
    }
    const tx = build();
    tx.sign(key, undefined, new Uint8Array(32));
    tx.finalize();
    expect(tx.fee).toBe(140n);
    expect(tx.getOutput(0).amount).toBe(0n);
  }
);
