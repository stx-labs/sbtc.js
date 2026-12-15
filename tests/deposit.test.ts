import * as btc from '@scure/btc-signer';
import { bytesToHex } from '@stacks/common';
import { expect, test } from 'vitest';
import {
  REGTEST,
  buildSbtcDepositScript,
  buildSbtcReclaimScript,
  buildSbtcReclaimTx,
  sbtcDepositHelper,
} from '../src';

const key = new Uint8Array(32).fill(1);
const publicKey = bytesToHex(btc.utils.pubSchnorr(key));
const signersPublicKey = '14c515722f2b61f9bc8bfbcd48422988533007602c74f3145616817f27302237';

test('deposit script matches a demo-cli vector', () => {
  // demo-cli deposit --max-fee 20000 --stacks-addr STGSJA8EMYDBAJDX6Z4ED8CWW071B6NB97SRAM1E --signer-key 14c5…2237
  expect(
    bytesToHex(
      buildSbtcDepositScript({
        maxSignerFee: 20_000,
        stacksAddress: 'STGSJA8EMYDBAJDX6Z4ED8CWW071B6NB97SRAM1E',
        signersPublicKey,
      })
    )
  ).toBe(
    '1e0000000000004e20051a2199290ea79ab549bd37c8e6a19ce00e159aab49752014c515722f2b61f9bc8bfbcd48422988533007602c74f3145616817f27302237ac'
  );
});

test.each([
  [3, '53'],
  [16, '60'],
  [17, '0111'],
  [950, '02b603'],
])('reclaim script encodes lock time %i as %s', (reclaimLockTime, lockTime) => {
  expect(bytesToHex(buildSbtcReclaimScript({ reclaimLockTime, reclaimPublicKey: publicKey }))).toBe(
    `${lockTime}b27520${publicKey}ac`
  );
});

test('reclaim tx pays for a fixed 126 vbytes', () => {
  const tx = buildSbtcReclaimTx({
    network: REGTEST,
    amountSats: 100_000,
    bitcoinAddress: btc.p2tr(publicKey, undefined, REGTEST).address!,
    stacksAddress: 'STGSJA8EMYDBAJDX6Z4ED8CWW071B6NB97SRAM1E',
    signersPublicKey,
    reclaimLockTime: 3,
    reclaimPublicKey: publicKey,
    txid: '00'.repeat(32),
    feeRate: 1,
  });
  tx.sign(key, undefined, new Uint8Array(32));
  tx.finalize();

  expect(tx.getOutput(0).amount).toBe(100_000n - 126n);
  // Pins sbtc 0.3.2, which sizes the fee for a p2wpkh destination, so p2tr pays less than `feeRate`.
  expect(tx.vsize).toBe(137);
});

test('deposit helper throws when the utxos cannot pay', async () => {
  const funding = new btc.Transaction();
  funding.addOutputAddress(btc.getAddress('wpkh', key, REGTEST)!, 50_000n, REGTEST);

  await expect(
    sbtcDepositHelper({
      network: REGTEST,
      amountSats: 50_000,
      stacksAddress: 'STGSJA8EMYDBAJDX6Z4ED8CWW071B6NB97SRAM1E',
      signersPublicKey,
      reclaimPublicKey: publicKey,
      bitcoinChangeAddress: btc.getAddress('wpkh', key, REGTEST)!,
      feeRate: 1,
      utxos: [{ txid: '00'.repeat(32), vout: 0, value: 50_000, tx: funding.hex }],
    })
  ).rejects.toThrow('Not enough funds');
});
