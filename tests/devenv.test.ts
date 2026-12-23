import * as btc from '@scure/btc-signer';
import { bytesToHex, hexToBytes } from '@stacks/common';
import { Cl, ResponseOkCV, UIntCV } from '@stacks/transactions';
import { spawnSync } from 'node:child_process';
import * as sbtc032 from 'sbtc-0.3.2';
import { beforeAll, describe, expect, test } from 'vitest';
import { REGTEST, SbtcApiClientDevenv, buildSbtcReclaimTx } from '../src';
import { RECORD, useFixtures } from './helpers/fixtures';

const { record, phase } = useFixtures('devenv');

const dev = new SbtcApiClientDevenv({ btcApiUrl: 'http://127.0.0.1:3002' });
const dev032 = new sbtc032.SbtcApiClientDevenv();
const key = hexToBytes('ececb833a2ea96720cf7a10bc14ce053672c4d8af35376ea90541f8408ce40bd');
const wallet = btc.getAddress('wpkh', key, REGTEST)!;
const publicKey = bytesToHex(btc.utils.pubSchnorr(key));
const miner = 'bcrt1qezfmjvnaeu66wm52h7885mccjfh9lmh2v4kf8n';
const recipient = 'STGSJA8EMYDBAJDX6Z4ED8CWW071B6NB97SRAM1E';

async function cli(...args: string[]) {
  const { body } = await record(`demo-cli ${args.join(' ')}`, async () => {
    // demo-cli prints the signed tx before broadcasting it; its fixed 153 sat fee can fail the broadcast.
    const { stdout, stderr, error } = spawnSync(
      'cargo',
      ['run', '-q', '-p', 'signer', '--bin', 'demo-cli', ...args],
      {
        cwd: '../sbtc-core',
        encoding: 'utf8',
      }
    );
    if (error || !stdout) throw error ?? new Error(stderr);
    return { status: 0, body: stdout };
  });
  return (label: string) => new RegExp(`${label}: (\\S+)`).exec(body)![1];
}

async function rpc(method: string, ...params: unknown[]) {
  const res = await fetch('http://127.0.0.1:18442/wallet/depositor', {
    method: 'POST',
    headers: { Authorization: `Basic ${btoa('devnet:devnet')}` },
    body: JSON.stringify({ method, params }),
  }).then(r => r.json());
  if (res.error) throw new Error(res.error.message);
  return res.result;
}

async function until<T>(fn: () => Promise<T>, done: (value: T) => boolean) {
  for (let i = 0; i < 120; i++) {
    const value = await fn();
    if (done(value)) return value;
    if (RECORD) await new Promise(resolve => setTimeout(resolve, 5_000));
  }
  throw new Error('Timed out');
}

async function fund(sats: number) {
  const txid: string = await rpc('sendtoaddress', wallet, sats / 1e8);
  await rpc('generatetoaddress', 1, miner);
  const utxos = await until(
    () => dev.fetchUtxos(wallet),
    utxos => utxos.some(u => u.txid === txid && u.status?.confirmed)
  );
  return utxos.filter(u => u.txid === txid);
}

async function signedDeposit(opts: Parameters<typeof sbtc032.sbtcDepositHelper>[0]) {
  const { transaction, ...scripts } = await sbtc032.sbtcDepositHelper(opts);
  transaction.sign(key);
  transaction.finalize();
  return { ...scripts, transaction: btc.Transaction.fromRaw(hexToBytes(transaction.hex)) };
}

async function sbtcBalance(principal: string) {
  const balance = (await dev.fetchCallReadOnly({
    contractAddress: `${dev.config.sbtcContract}.sbtc-token`,
    functionName: 'get-balance',
    args: [Cl.principal(principal)],
  })) as ResponseOkCV<UIntCV>;
  return BigInt(balance.value.value);
}

// Recorded against a fresh devenv of sBTC core v1.3.6 (v1 deposits) in ../sbtc-core: `RECORD=1 npx vitest run tests/devenv.test.ts`.
// Restart the devenv before each recording: the reclaim tests mine blocks in bursts, which stalls its Stacks node.
describe('devenv', { timeout: RECORD ? 900_000 : 5_000 }, () => {
  // The signers need a UTXO of their own before they sweep a deposit.
  beforeAll(async () => {
    await rpc('sendtoaddress', await dev032.fetchSignersAddress(), 0.1);
  });

  test('reclaim rebuilds the deposit of demo-cli deposit', async () => {
    const out = await cli(
      'deposit',
      '--amount',
      '42000',
      '--max-fee',
      '20000',
      '--lock-time',
      '50'
    );

    const tx = btc.Transaction.fromRaw(hexToBytes(out('Signed transaction')));
    const input = buildSbtcReclaimTx({
      network: REGTEST,
      stacksAddress: 'ST3497E9JFQ7KB9VEHAZRWYKF3296WQZEXBPXG193',
      signersPublicKey: await dev032.fetchSignersPublicKey(),
      maxSignerFee: 20_000,
      reclaimLockTime: 50,
      reclaimPublicKey: '6c44dfe47941b0271c642c549d9a763afce7c6b0495c72f1a32c2f09898ea3df',
      amountSats: 42_000,
      bitcoinAddress: wallet,
      txid: tx.id,
      feeRate: 1,
    }).getInput(0);

    expect(bytesToHex(input.tapLeafScript![0][1])).toBe(`${out('reclaim script')}c0`);
    expect(tx.getOutput(0)).toMatchObject(input.witnessUtxo!);
  });

  test('fetchCallReadOnly reads sbtc-token', async () => {
    expect(
      await dev.fetchCallReadOnly({
        contractAddress: `${dev.config.sbtcContract}.sbtc-token`,
        functionName: 'get-name',
      })
    ).toEqual(Cl.ok(Cl.stringAscii('sBTC')));
  });

  test.each([recipient, `${recipient}.sbtc-deposit-test`])(
    'deposit to %s mints sBTC',
    async stacksAddress => {
      phase(`deposit ${stacksAddress}`);
      const before = await sbtcBalance(stacksAddress);
      const utxos = await fund(200_000);
      expect(await dev.fetchBalance(wallet)).toBeGreaterThanOrEqual(200_000);
      const { transaction, depositScript, reclaimScript } = await signedDeposit({
        network: REGTEST,
        amountSats: 100_000,
        stacksAddress,
        signersPublicKey: await dev032.fetchSignersPublicKey(),
        reclaimPublicKey: publicKey,
        maxSignerFee: 20_000,
        bitcoinChangeAddress: wallet,
        feeRate: 1,
        utxos,
      });

      expect(await dev.broadcastTx(transaction)).toBe(transaction.id);

      expect(await dev.notifySbtc({ transaction, depositScript, reclaimScript })).toMatchObject({
        bitcoinTxid: transaction.id,
        bitcoinTxOutputIndex: 0,
        status: 'pending',
        depositScript,
        reclaimScript,
      });

      await until(
        () => dev.fetchDeposit(transaction.id),
        deposit => deposit.status === 'confirmed'
      );
      phase(`deposit ${stacksAddress} after`);
      expect((await sbtcBalance(stacksAddress)) - before).toBeGreaterThanOrEqual(80_000n);
    }
  );

  test('Emily rejects swapped scripts and unknown deposits', async () => {
    phase('emily');
    const { transaction, depositScript, reclaimScript } = await signedDeposit({
      network: REGTEST,
      amountSats: 50_000,
      stacksAddress: recipient,
      signersPublicKey: await dev032.fetchSignersPublicKey(),
      reclaimPublicKey: publicKey,
      bitcoinChangeAddress: wallet,
      feeRate: 1,
      utxos: await fund(100_000),
    });

    expect(
      await dev.notifySbtc({
        transaction,
        depositScript: reclaimScript,
        reclaimScript: depositScript,
      })
    ).toEqual({
      message:
        'HTTP request failed with status code 400 Bad Request: script is invalid, it is too short',
    });
    await expect(dev.fetchDeposit(transaction.id)).rejects.toThrow(
      'Failed to fetch deposit: HTTP 404'
    );
  });

  const SBTC_032_RECLAIM_CASES = [3, 16] as const;
  test.skipIf(RECORD).each(SBTC_032_RECLAIM_CASES)(
    'sbtc@0.3.2 reclaim replay with lock time %i',
    async reclaimLockTime => {
      phase(`reclaim ${reclaimLockTime}`);
      const deposit = {
        network: REGTEST,
        stacksAddress: recipient,
        signersPublicKey: publicKey,
        maxSignerFee: 20_000,
        reclaimLockTime,
        reclaimPublicKey: publicKey,
      };
      const { transaction } = await signedDeposit({
        ...deposit,
        amountSats: 50_000,
        bitcoinChangeAddress: wallet,
        feeRate: 1,
        utxos: await fund(100_000),
      });
      expect(await dev.broadcastTx(transaction)).toBe(transaction.id);

      const reclaim = sbtc032.buildSbtcReclaimTx({
        // Backwards compatibility: frozen RPC keys use sbtc@0.3.2.
        ...deposit,
        amountSats: 50_000,
        bitcoinAddress: wallet,
        txid: transaction.id,
        feeRate: 1,
      });
      reclaim.sign(key, undefined, new Uint8Array(32));
      reclaim.finalize();
      expect(reclaim.fee).toBe(126n);
      expect(reclaim.getOutput(0).amount).toBe(49_874n);

      const [early] = await rpc('testmempoolaccept', [reclaim.hex]);
      expect(early).toMatchObject({ allowed: false, 'reject-reason': 'non-BIP68-final' });
      await rpc('generatetoaddress', reclaimLockTime, miner);
      phase(`reclaim ${reclaimLockTime} after`);
      expect(await dev.broadcastTx(reclaim as unknown as btc.Transaction)).toBe(reclaim.id);
    }
  );

  const CURRENT_RECLAIM_CASES = [17, 950] as const;
  test.each(CURRENT_RECLAIM_CASES)('current reclaim with lock time %i', async reclaimLockTime => {
    phase(`reclaim ${reclaimLockTime}`);
    const deposit = {
      network: REGTEST,
      stacksAddress: recipient,
      signersPublicKey: publicKey,
      maxSignerFee: 20_000,
      reclaimLockTime,
      reclaimPublicKey: publicKey,
    };
    const { transaction } = await signedDeposit({
      ...deposit,
      amountSats: 50_000,
      bitcoinChangeAddress: wallet,
      feeRate: 1,
      utxos: await fund(100_000),
    });
    expect(await dev.broadcastTx(transaction)).toBe(transaction.id);

    const reclaim = buildSbtcReclaimTx({
      ...deposit,
      amountSats: 50_000,
      bitcoinAddress: wallet,
      txid: transaction.id,
      feeRate: 1,
    });
    reclaim.sign(key, undefined, new Uint8Array(32));
    reclaim.finalize();

    const [early] = await rpc('testmempoolaccept', [reclaim.hex]);
    expect(early).toMatchObject({ allowed: false, 'reject-reason': 'non-BIP68-final' });
    if (reclaimLockTime > 17) return;

    await rpc('generatetoaddress', reclaimLockTime, miner);
    phase(`reclaim ${reclaimLockTime} after`);
    expect(await dev.broadcastTx(reclaim)).toBe(reclaim.id);
  });
});
