import * as btc from '@scure/btc-signer';
import { hexToBytes } from '@stacks/common';
import { SbtcApiClientTestnet as LegacySbtcApiClientTestnet } from 'sbtc-0.3.2';
import { expect, test } from 'vitest';
import { SbtcApiClientTestnet } from '../src';
import { useFixtures } from './helpers/fixtures';

useFixtures('testnet');

const tnet = new SbtcApiClientTestnet();
const proxy = 'https://beta.sbtc-mempool.tech/api/proxy';
const address = 'bcrt1q3tj2fr9scwmcw3rq5m6jslva65f2rqjxfrjz47';

test('fetchUtxos and fetchBalance of an empty address', async () => {
  expect(await tnet.fetchUtxos(address)).toEqual([]);
  expect(fetch).toHaveBeenLastCalledWith(`${proxy}/address/${address}/utxo`, expect.anything());

  expect(await tnet.fetchBalance(address)).toBe(0);
  expect(fetch).toHaveBeenLastCalledWith(`${proxy}/address/${address}`);
});

test('fetchTxHex returns the raw tx', async () => {
  const txid = 'bc86107885f01c7e61317a26b494d3498488ad68e4bf0395a8f237f2e4680f35';

  const hex = await tnet.fetchTxHex(txid);
  expect(fetch).toHaveBeenLastCalledWith(`${proxy}/tx/${txid}/hex`, expect.anything());
  expect(btc.Transaction.fromRaw(hexToBytes(hex), { allowUnknownOutputs: true }).id).toBe(txid);
});

test('fetchUtxos throws on the proxy error for a base58 address', async () => {
  // Pins sbtc 0.3.2, which parses error responses as UTXOs.
  await expect(tnet.fetchUtxos('n2Zv3JcAXY5GyRnH5iej9v1f9XsBpXmNTp')).rejects.toThrow(
    'utxos.map is not a function'
  );
});

test('sbtc 0.3.2 fetchFeeRate throws on the recorded 404 page of the proxy', async () => {
  // Keep the captured legacy failure; api.test.ts verifies the corrected route without live I/O.
  await expect(new LegacySbtcApiClientTestnet().fetchFeeRate('high')).rejects.toThrow(SyntaxError);
  expect(fetch).toHaveBeenLastCalledWith(`${proxy}/v1/fees/recommended`);
});

test('fetchDeposit returns the 404 body as a deposit', async () => {
  const txid = 'a9a451fa6b0a5c387c997e4a229f1625574b56560559cd75d3c89a0c2ee302ac';

  // Pins sbtc 0.3.2, which returns error responses as deposits.
  expect(await tnet.fetchDeposit(txid)).toEqual({ message: 'Resource not found' });
  expect(fetch).toHaveBeenLastCalledWith(`https://beta.sbtc-emily.com/deposit/${txid}/0`);
});

test('fetchSignersPublicKey throws, sbtc-registry is not deployed at the default address', async () => {
  await expect(tnet.fetchSignersPublicKey()).rejects.toThrow('NoSuchContract');
  expect(fetch).toHaveBeenLastCalledWith(
    'https://api.testnet.hiro.so/v2/contracts/call-read/SNGWPN3XDAQE673MXYXF81016M50NHF5X5PWWM70/sbtc-registry/get-current-aggregate-pubkey',
    expect.anything()
  );
});
