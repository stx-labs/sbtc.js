import * as btc from '@scure/btc-signer';
import { Cl } from '@stacks/transactions';
import { afterEach, expect, test, vi } from 'vitest';
import {
  REGTEST,
  SbtcApiClient,
  SbtcApiClientDevenv,
  SbtcApiClientMainnet,
  SbtcApiClientTestnet,
  buildSbtcDepositTx,
} from '../src';

const SIGNERS = '14c515722f2b61f9bc8bfbcd48422988533007602c74f3145616817f27302237';

afterEach(() => vi.restoreAllMocks());

function respond(body: unknown) {
  return vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(
      async () => new Response(typeof body === 'string' ? body : JSON.stringify(body))
    );
}

test('default client configs', () => {
  expect(new SbtcApiClientMainnet().config).toEqual({
    btcApiUrl: 'https://mempool.space/api',
    stxApiUrl: 'https://api.hiro.so',
    sbtcApiUrl: 'https://sbtc-emily.com',
    sbtcContract: 'SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4',
  });
  expect(new SbtcApiClientTestnet().config).toEqual({
    btcApiUrl: 'https://beta.sbtc-mempool.tech/api/proxy',
    stxApiUrl: 'https://api.testnet.hiro.so',
    sbtcApiUrl: 'https://beta.sbtc-emily.com',
    sbtcContract: 'SNGWPN3XDAQE673MXYXF81016M50NHF5X5PWWM70',
  });
  // Pins the sbtc 0.3.2 default until the devenv endpoint is verified.
  expect(new SbtcApiClientDevenv().config).toEqual({
    btcApiUrl: 'http://localhost:3010/api/proxy',
    stxApiUrl: 'http://localhost:3999',
    sbtcApiUrl: 'http://localhost:3031',
    sbtcContract: 'SN3R84XZYA63QS28932XQF3G1J8R9PC3W76P9CSQS',
  });
});

test('fetchSignersPublicKey reads sbtc-registry and drops the key prefix', async () => {
  const fetch = respond({ okay: true, result: `0x0200000021${'02' + SIGNERS}` });

  expect(await new SbtcApiClientMainnet().fetchSignersPublicKey()).toBe(SIGNERS);
  expect(fetch).toHaveBeenCalledWith(
    'https://api.hiro.so/v2/contracts/call-read/SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4/sbtc-registry/get-current-aggregate-pubkey',
    expect.objectContaining({ method: 'POST' })
  );
});

const SIGNERS_ADDRESS_CLIENTS = [
  ['mainnet', () => new SbtcApiClientMainnet(), btc.NETWORK],
  ['testnet', () => new SbtcApiClientTestnet(), REGTEST],
  ['devenv', () => new SbtcApiClientDevenv(), REGTEST],
  ['base', () => new SbtcApiClient(new SbtcApiClientMainnet().config), REGTEST],
] as const;
test.each(SIGNERS_ADDRESS_CLIENTS)(
  '%s fetchSignersAddress uses its Bitcoin network',
  async (_, create, network) => {
    const fetch = respond({ okay: true, result: `0x0200000021${'02' + SIGNERS}` });
    const client = create();

    expect(await client.fetchSignersAddress()).toBe(btc.p2tr(SIGNERS, undefined, network).address);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      `${client.config.stxApiUrl}/v2/contracts/call-read/${client.config.sbtcContract}/sbtc-registry/get-current-aggregate-pubkey`,
      expect.objectContaining({ method: 'POST' })
    );
  }
);

test('mainnet fetchSignersAddress preserves custom API and contract overrides', async () => {
  const fetch = respond({ okay: true, result: `0x0200000021${'02' + SIGNERS}` });
  const client = new SbtcApiClientMainnet({
    btcApiUrl: 'http://btc',
    stxApiUrl: 'http://stx',
    sbtcContract: 'SP000000000000000000002Q6VF78',
  });

  expect(await client.fetchSignersAddress('SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4')).toBe(
    btc.p2tr(SIGNERS, undefined, btc.NETWORK).address
  );
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    'http://stx/v2/contracts/call-read/SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4/sbtc-registry/get-current-aggregate-pubkey',
    expect.objectContaining({ method: 'POST' })
  );
});

test('fetchCallReadOnly posts serialized args to the contract path', async () => {
  const fetch = respond({ okay: true, result: Cl.serialize(Cl.uint(7)) });

  const result = await new SbtcApiClientMainnet().fetchCallReadOnly({
    contractAddress: 'SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token',
    functionName: 'get-balance',
    args: [Cl.principal('SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4')],
  });

  expect(result).toEqual(Cl.uint(7));
  expect(fetch).toHaveBeenCalledWith(
    'https://api.hiro.so/v2/contracts/call-read/SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4/sbtc-token/get-balance',
    expect.objectContaining({
      body: JSON.stringify({
        sender: 'ST000000000000000000002AMW42H',
        arguments: [Cl.serialize(Cl.principal('SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4'))],
      }),
    })
  );
});

test('fetchFeeRate maps low, medium and high to the mempool estimates', async () => {
  const fetch = respond({ fastestFee: 3, halfHourFee: 2, hourFee: 1 });
  const client = new SbtcApiClientMainnet();

  expect(await client.fetchFeeRate('low')).toBe(1);
  expect(await client.fetchFeeRate('medium')).toBe(2);
  expect(await client.fetchFeeRate('high')).toBe(3);
  expect(fetch).toHaveBeenCalledWith('https://mempool.space/api/v1/fees/recommended');
});

test('fetchFeeRates uses the testnet proxy without duplicating v1', async () => {
  const url = 'https://beta.sbtc-mempool.tech/api/proxy/fees/recommended';
  const estimates = { fastestFee: 3, halfHourFee: 2, hourFee: 1 };
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async input =>
      input === url
        ? Response.json(estimates)
        : new Response('Cannot GET /api/v1/v1/fees/recommended', { status: 404 })
    );

  expect(await new SbtcApiClientTestnet().fetchFeeRates()).toEqual(estimates);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(url);
});

const FEE_API_CLIENTS = [
  ['mainnet', () => new SbtcApiClientMainnet(), 'https://mempool.space/api/v1/fees/recommended'],
  [
    'devenv',
    () => new SbtcApiClientDevenv(),
    'http://localhost:3010/api/proxy/v1/fees/recommended',
  ],
  [
    'custom testnet',
    () => new SbtcApiClientTestnet({ btcApiUrl: 'http://btc' }),
    'http://btc/v1/fees/recommended',
  ],
  [
    'base',
    () => new SbtcApiClient(new SbtcApiClientMainnet().config),
    'https://mempool.space/api/v1/fees/recommended',
  ],
] as const;
test.each(FEE_API_CLIENTS)(
  '%s fetchFeeRates preserves the mempool fee path',
  async (_, create, url) => {
    const estimates = { fastestFee: 3, halfHourFee: 2, hourFee: 1 };
    const fetch = respond(estimates);

    expect(await create().fetchFeeRates()).toEqual(estimates);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(url);
  }
);

test('fetchDeposit reads the deposit at txid and vout', async () => {
  const fetch = respond({ status: 'confirmed' });
  const txid = 'ab'.repeat(32);

  expect(await new SbtcApiClientMainnet().fetchDeposit({ txid, vout: 1 })).toEqual({
    status: 'confirmed',
  });
  expect(fetch).toHaveBeenCalledWith(`https://sbtc-emily.com/deposit/${txid}/1`);
});

test('fetchSbtcBalance calls the deployer address without a contract name', async () => {
  const fetch = respond('No such file or directory');

  // Pins sbtc 0.3.2, which calls the wrong contract and parses the 404 page.
  await expect(
    new SbtcApiClientMainnet().fetchSbtcBalance('SP000000000000000000002Q6VF78')
  ).rejects.toThrow(SyntaxError);
  expect(fetch).toHaveBeenCalledWith(
    'https://api.hiro.so/v2/contracts/call-read/SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4/get-balance',
    expect.anything()
  );
});

test.each([
  [undefined, 0],
  [1, 1],
])('notifySbtc with vout %s posts the signed deposit to Emily', async (vout, index) => {
  const fetch = respond({ status: 'pending' });
  const key = new Uint8Array(32).fill(1);
  const { transaction, depositScript, reclaimScript } = buildSbtcDepositTx({
    network: REGTEST,
    amountSats: 100_000,
    stacksAddress: 'ST3497E9JFQ7KB9VEHAZRWYKF3296WQZEXBPXG193',
    signersPublicKey: SIGNERS,
    maxSignerFee: 20_000,
    reclaimLockTime: 50,
    reclaimPublicKey: SIGNERS,
  });
  const payer = btc.p2tr(btc.utils.pubSchnorr(key));
  transaction.addInput({
    txid: new Uint8Array(32),
    index: 0,
    witnessUtxo: { script: payer.script, amount: 200_000n },
    tapInternalKey: payer.tapInternalKey,
  });
  transaction.sign(key);
  transaction.finalize();

  await new SbtcApiClientTestnet().notifySbtc({
    transaction: transaction.hex,
    depositScript,
    reclaimScript,
    vout,
  });

  expect(fetch).toHaveBeenCalledWith('https://beta.sbtc-emily.com/deposit', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      bitcoinTxid: transaction.id,
      bitcoinTxOutputIndex: index,
      depositScript,
      reclaimScript,
      transactionHex: transaction.hex,
    }),
  });
});
