import * as btc from '@scure/btc-signer';
import { bytesToHex, hexToBytes } from '@stacks/common';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInThisContext } from 'node:vm';
import * as published from 'sbtc-0.3.2';
import { describe, expect, test } from 'vitest';
import * as source from '../src';
import { RECORD, useFixtures } from './helpers/fixtures';

/**
 * Recorded Core 25.2 acceptance vectors, not a fresh node proof or signer/mint test.
 * Capture 7771ef9e-b4cd-4d82-a617-4a2bd1693555, 2026-12-08 21:35–21:41 UTC;
 * isolated sBTC environment source pin 3c1bc00e7ffa075a445a5d683c0fe318f61d2f33.
 * Capturing SDK ESM SHA256: c5cb9b556c87ef7ce175b325215bf18991ad4afd1d317833deec823f2660bd5c.
 * The whole capture is preserved byte-for-byte; its digest is checked below.
 * Recapture requires separately reviewed external tooling, not supplied in this repository.
 */
if (RECORD) throw new Error('Replay only; the separately reviewed recorder is not included here');
const FIXTURE_SHA256 = 'd27b7b50ff4e22d9246b218ae0d962ab3b889f946fcda2d46c1fb224f45a3570';
expect(
  createHash('sha256')
    .update(readFileSync(new URL('./fixtures/bitcoin-current-reclaim.json', import.meta.url)))
    .digest('hex')
).toBe(FIXTURE_SHA256);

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

const { record, phase } = useFixtures('bitcoin-current-reclaim');
const key = hexToBytes('ececb833a2ea96720cf7a10bc14ce053672c4d8af35376ea90541f8408ce40bd');
const wallet = btc.getAddress('wpkh', key, current.REGTEST)!;
const publicKey = bytesToHex(btc.utils.pubSchnorr(key));
const recipient = 'STGSJA8EMYDBAJDX6Z4ED8CWW071B6NB97SRAM1E';
const walletScript = btc.OutScript.encode(btc.Address(current.REGTEST).decode(wallet));
const dev = new current.SbtcApiClientDevenv({ btcApiUrl: 'http://127.0.0.1:13002' });
const fundingIds = new Set<string>();

// These are recorded exchanges, including the write-named methods; never native RPC.
async function rpcFixture(method: string, ...params: unknown[]) {
  const { status, body } = await record(
    `127.0.0.1:28442/wallet/depositor#${method}:${JSON.stringify(params)}`,
    async () => {
      throw new Error('Live RPC is forbidden in acceptance-vector replay');
    }
  );
  const response = JSON.parse(body);
  expect(status).toBe(200);
  expect(response.id).toBe(method);
  expect(response.error).toBeNull();
  expect(Object.hasOwn(response, 'result')).toBe(true);
  return response.result;
}

async function readTip(name: string) {
  phase(name);
  const info = await rpcFixture('getblockchaininfo');
  expect(info.chain).toBe('regtest');
  expect(Number.isSafeInteger(info.blocks) && info.blocks >= 0).toBe(true);
  expect(info.bestblockhash).toMatch(/^[a-f0-9]{64}$/);
  expect(await rpcFixture('getblockhash', info.blocks)).toBe(info.bestblockhash);
  return { height: info.blocks as number, hash: info.bestblockhash as string };
}

function sats(amount: number) {
  const value = Math.round(amount * 1e8);
  expect(typeof amount === 'number' && Number.isSafeInteger(value)).toBe(true);
  expect(Math.abs(amount * 1e8 - value)).toBeLessThan(0.0001);
  return value;
}

const sha = (value: Uint8Array) => createHash('sha256').update(value).digest();
const witnessId = (tx: btc.Transaction) =>
  sha(sha(hexToBytes(tx.hex)))
    .reverse()
    .toString('hex');
function assertIncluded(
  included: { txid: string; hash: string; hex: string },
  signed: btc.Transaction
) {
  expect(included.txid).toBe(signed.id);
  expect(included.hex).toMatch(/^(?:[a-f0-9]{2})+$/i);
  const returned = btc.Transaction.fromRaw(hexToBytes(included.hex));
  expect(returned.toBytes(true, false)).toEqual(signed.toBytes(true, false));
  // Core rpcserialversion=0 strips hex witnesses; its hash must still bind the original.
  expect(included.hash).toBe(witnessId(signed));
  if (returned.hasWitnesses) expect(hexToBytes(included.hex)).toEqual(hexToBytes(signed.hex));
}

describe('current V1 Bitcoin Core acceptance vectors (replay only)', { concurrent: false }, () => {
  const CURRENT_RECLAIM_CASES = [3, 16] as const;
  test.each(CURRENT_RECLAIM_CASES)(
    'replays current CSV%i early rejection, mature admission and inclusion',
    async csv => {
      phase('preflight');
      expect(await rpcFixture('getblockhash', 0)).toBe(
        '0f9188f13cb7b2c71f2a335e3a4fc328bf5beb436012afca590b1a11466e2206'
      );
      const p = `v1 csv${csv}`;
      phase(`${p} funding broadcast`);
      const fundingTxid: string = await rpcFixture('sendtoaddress', wallet, 0.001);
      expect(fundingIds.has(fundingTxid)).toBe(false);
      fundingIds.add(fundingTxid);
      const fundingTip = await readTip(`${p} funding block / tip-after`);
      phase(`${p} funding confirmed`);
      const funding = (await dev.fetchUtxos(wallet)).find(
        u =>
          u.txid === fundingTxid &&
          u.value === 100_000 &&
          u.status?.confirmed &&
          u.status.block_height === fundingTip.height
      )!;
      expect(funding).toBeDefined();
      const fundingHex = (await funding.tx).trim();
      const fundingTx = btc.Transaction.fromRaw(hexToBytes(fundingHex));
      expect(fundingTx.id).toBe(fundingTxid);
      expect(fundingTx.getOutput(funding.vout).amount).toBe(100_000n);
      expect(fundingTx.getOutput(funding.vout).script).toEqual(walletScript);
      const fundingOut = await rpcFixture('gettxout', fundingTxid, funding.vout, true);
      expect(sats(fundingOut.value)).toBe(100_000);
      expect(fundingOut.scriptPubKey.hex).toBe(bytesToHex(walletScript));

      const opts = {
        network: current.REGTEST,
        stacksAddress: recipient,
        signersPublicKey: publicKey,
        reclaimPublicKey: publicKey,
        maxSignerFee: 20_000,
        reclaimLockTime: csv,
      };
      const deposit = await published.sbtcDepositHelper({
        ...opts,
        amountSats: 50_000,
        bitcoinChangeAddress: wallet,
        feeRate: 1,
        utxos: [{ ...funding, tx: fundingHex }],
      });
      deposit.transaction.sign(key);
      deposit.transaction.finalize();
      expect(deposit.transaction.getOutput(0).amount).toBe(50_000n);
      phase(`${p} deposit broadcast`);
      expect(await rpcFixture('sendrawtransaction', deposit.transaction.hex)).toBe(
        deposit.transaction.id
      );
      const depositTip = await readTip(`${p} deposit block / tip-after`);
      phase(`${p} deposit confirmed`);
      const depositNode = await rpcFixture('getrawtransaction', deposit.transaction.id, true);
      assertIncluded(depositNode, deposit.transaction as unknown as btc.Transaction);
      const depositHeader = await rpcFixture('getblockheader', depositNode.blockhash);
      const depositHeight: number = depositHeader.height;
      expect(depositHeight).toBe(depositTip.height);
      expect(depositNode.blockhash).toBe(depositTip.hash);
      expect(depositNode.confirmations).toBe(1);
      expect(depositNode.vin).toHaveLength(1);
      expect(depositNode.vin[0]).toMatchObject({ txid: fundingTxid, vout: funding.vout });
      const unspent = await rpcFixture('gettxout', deposit.transaction.id, 0, true);
      expect(sats(unspent.value)).toBe(50_000);
      expect(unspent.scriptPubKey.hex).toBe(bytesToHex(deposit.trOut.script));

      const reclaim = current.buildSbtcReclaimTx({
        ...opts,
        amountSats: 50_000,
        bitcoinAddress: wallet,
        txid: deposit.transaction.id,
        vout: 0,
        feeRate: 1,
      });
      reclaim.sign(key, undefined, new Uint8Array(32));
      reclaim.finalize();
      expect(reclaim.version).toBe(2);
      expect(reclaim.inputsLength).toBe(1);
      expect(reclaim.getInput(0).sequence).toBe(csv);
      expect(reclaim.getInput(0).finalScriptWitness![0].length).toBe(64);
      expect(reclaim.weight).toBe(500);
      expect(reclaim.vsize).toBe(125);
      expect(reclaim.fee).toBe(125n);
      expect(reclaim.toBytes(true, false).length * 3 + reclaim.toBytes(true, true).length).toBe(
        500
      );
      expect(reclaim.outputsLength).toBe(1);
      expect(reclaim.getOutput(0).amount).toBe(49_875n);
      expect(reclaim.getOutput(0).script).toEqual(walletScript);

      expect(await readTip(`${p} early tip-before`)).toEqual(depositTip);
      phase(`${p} early admission`);
      const earlyRows = await rpcFixture('testmempoolaccept', [reclaim.hex]);
      expect(earlyRows).toHaveLength(1);
      expect(earlyRows[0]).toMatchObject({
        txid: reclaim.id,
        allowed: false,
        'reject-reason': 'non-BIP68-final',
      });
      if (earlyRows[0].wtxid !== undefined) expect(earlyRows[0].wtxid).toBe(witnessId(reclaim));
      expect(await readTip(`${p} early tip-after`)).toEqual(depositTip);
      const matureTip = await readTip(`${p} mature canonical tip`);
      expect(matureTip.height).toBe(depositHeight + csv - 1);
      phase(`${p} mature admission`);
      const matureRows = await rpcFixture('testmempoolaccept', [reclaim.hex]);
      expect(matureRows).toHaveLength(1);
      expect(matureRows[0]).toMatchObject({ txid: reclaim.id, allowed: true, vsize: 125 });
      expect(sats(matureRows[0].fees.base)).toBe(125);
      if (matureRows[0].wtxid !== undefined) expect(matureRows[0].wtxid).toBe(witnessId(reclaim));
      phase(`${p} reclaim broadcast`);
      expect(await rpcFixture('sendrawtransaction', reclaim.hex)).toBe(reclaim.id);

      const inclusionTip = await readTip(`${p} reclaim inclusion block / tip-after`);
      phase(`${p} reclaim included`);
      const included = await rpcFixture('getrawtransaction', reclaim.id, true);
      assertIncluded(included, reclaim);
      expect(included.blockhash).toBe(inclusionTip.hash);
      expect(included.confirmations).toBe(1);
      expect(included.vin).toHaveLength(1);
      expect(included.vin[0]).toMatchObject({
        txid: deposit.transaction.id,
        vout: 0,
        sequence: csv,
      });
      expect(included.vout).toHaveLength(1);
      expect(sats(included.vout[0].value)).toBe(49_875);
      expect(included.vout[0].scriptPubKey.hex).toBe(bytesToHex(walletScript));
      const header = await rpcFixture('getblockheader', included.blockhash);
      expect(header.height).toBe(depositHeight + csv);
      expect(inclusionTip.height).toBe(header.height);
      phase(`${p} confirmed spent and recipient`);
      expect(await rpcFixture('gettxout', deposit.transaction.id, 0, true)).toBeNull();
      const output = await rpcFixture('gettxout', reclaim.id, 0, true);
      expect(sats(output.value)).toBe(49_875);
      expect(output.scriptPubKey.hex).toBe(bytesToHex(walletScript));
      expect(await readTip(`${p} confirmed spent and recipient`)).toEqual(inclusionTip);
    }
  );
});
