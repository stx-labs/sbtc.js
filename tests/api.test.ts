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
import { INVALID_CONTRACT_REFERENCES } from './helpers/contract-references';

const SIGNERS = '14c515722f2b61f9bc8bfbcd48422988533007602c74f3145616817f27302237';

afterEach(() => vi.restoreAllMocks());

function respond(body: unknown) {
  return vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(
      async () => new Response(typeof body === 'string' ? body : JSON.stringify(body))
    );
}

test('signer lookup rejects an extra configured contract component before fetch', async () => {
  const fetch = respond({ okay: true, result: `0x0200000021${'02' + SIGNERS}` });
  const client = new SbtcApiClientMainnet({
    sbtcContract: 'ST000000000000000000002AMW42H.sbtc-token.extra',
  });
  await expect(client.fetchSignersPublicKey()).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});

const INVALID_CONTRACT_LOOKUPS = INVALID_CONTRACT_REFERENCES.flatMap(reference =>
  (
    [
      'signer-config',
      'signer-override',
      'address-config',
      'address-override',
      'balance',
      'read-only',
    ] as const
  ).map(method => ({ reference, method }))
);
test.each(INVALID_CONTRACT_LOOKUPS)(
  '$method rejects malformed reference $reference without HTTP',
  async ({ reference, method }) => {
    const fetch = respond({ okay: true, result: `0x0200000021${'02' + SIGNERS}` });
    const client = new SbtcApiClientMainnet({
      sbtcContract:
        method.endsWith('config') || method === 'balance'
          ? reference
          : 'ST000000000000000000002AMW42H',
    });
    const config = { ...client.config };
    const actions = {
      'signer-config': () => client.fetchSignersPublicKey(),
      'signer-override': () => client.fetchSignersPublicKey(reference),
      'address-config': () => client.fetchSignersAddress(),
      'address-override': () => client.fetchSignersAddress(reference),
      balance: () => client.fetchSbtcBalance('ST000000000000000000002AMW42H'),
      'read-only': () =>
        client.fetchCallReadOnly({ contractAddress: reference, functionName: 'get-name' }),
    };
    await expect(actions[method]()).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    expect(client.config).toStrictEqual(config);
  }
);

test('fetchCallReadOnly requires a qualified contract before HTTP', async () => {
  const fetch = respond({ okay: true, result: Cl.serialize(Cl.uint(7)) });
  await expect(
    new SbtcApiClientMainnet().fetchCallReadOnly({
      contractAddress: 'ST000000000000000000002AMW42H',
      functionName: 'get-name',
    })
  ).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});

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

const SBTC_CONTRACT_FORMS = [
  'SP000000000000000000002Q6VF78',
  'SP000000000000000000002Q6VF78.sbtc-token',
  'SP000000000000000000002Q6VF78.custom-token',
] as const;
test.each(SBTC_CONTRACT_FORMS)(
  'signer lookups accept configured contract %s without changing config',
  async sbtcContract => {
    const fetch = respond({ okay: true, result: `0x0200000021${'02' + SIGNERS}` });
    const client = new SbtcApiClientMainnet({ stxApiUrl: 'http://stx', sbtcContract });
    const config = { ...client.config };

    expect(await client.fetchSignersPublicKey()).toBe(SIGNERS);
    expect(await client.fetchSignersAddress()).toBe(
      btc.p2tr(SIGNERS, undefined, btc.NETWORK).address
    );
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const [url] of fetch.mock.calls) {
      expect(url).toBe(
        'http://stx/v2/contracts/call-read/SP000000000000000000002Q6VF78/sbtc-registry/get-current-aggregate-pubkey'
      );
    }
    expect(client.config).toStrictEqual(config);
  }
);

const SIGNER_CONTRACT_OVERRIDES = [
  'SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4',
  'SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-registry',
  'SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token',
] as const;
test.each(SIGNER_CONTRACT_OVERRIDES)(
  'signer lookups accept explicit contract %s instead of config',
  async contractAddress => {
    const fetch = respond({ okay: true, result: `0x0200000021${'02' + SIGNERS}` });
    const client = new SbtcApiClientMainnet({
      stxApiUrl: 'http://stx',
      sbtcContract: 'SP000000000000000000002Q6VF78.custom-token',
    });

    expect(await client.fetchSignersPublicKey(contractAddress)).toBe(SIGNERS);
    expect(await client.fetchSignersAddress(contractAddress)).toBe(
      btc.p2tr(SIGNERS, undefined, btc.NETWORK).address
    );
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const [url] of fetch.mock.calls) {
      expect(url).toBe(
        'http://stx/v2/contracts/call-read/SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4/sbtc-registry/get-current-aggregate-pubkey'
      );
    }
  }
);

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

const DEPOSIT_HTTP_ERRORS = [
  ['not found, string overload', 404, '{"message":"Resource not found"}', undefined],
  ['not found, object overload', 404, '{"message":"Resource not found"}', 2],
  ['invalid request', 400, '{"message":"Invalid request body"}', 0],
  ['method not allowed', 405, '{"message":"Method not allowed"}', 1],
  ['server error', 500, '{"message":"Internal server error"}', 0],
  ['non-JSON server error', 500, '<html>Bad gateway</html>', 3],
  ['empty not-found response', 404, '', 0],
] as const;
test.each(DEPOSIT_HTTP_ERRORS)(
  'fetchDeposit rejects %s before decoding',
  async (_, status, body, vout) => {
    const response = new Response(body, { status });
    const json = vi.spyOn(response, 'json');
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);
    const client = new SbtcApiClientTestnet({ sbtcApiUrl: 'http://emily' });
    const txid = 'ab'.repeat(32);
    const result =
      vout === undefined ? client.fetchDeposit(txid) : client.fetchDeposit({ txid, vout });

    await expect(result).rejects.toThrow(new Error(`Failed to fetch deposit: HTTP ${status}`));
    expect(json).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledExactlyOnceWith(`http://emily/deposit/${txid}/${vout ?? 0}`);
  }
);

const DEPOSIT_SUCCESS_INPUTS = [undefined, 0, 2] as const;
test.each(DEPOSIT_SUCCESS_INPUTS)(
  'fetchDeposit with vout %s preserves a successful body',
  async vout => {
    const body = {
      bitcoinTxid: 'ab'.repeat(32),
      bitcoinTxOutputIndex: vout ?? 0,
      status: 'pending',
    };
    const fetch = respond(body);
    const client = new SbtcApiClientMainnet({ sbtcApiUrl: 'http://emily' });

    const result =
      vout === undefined
        ? await client.fetchDeposit(body.bitcoinTxid)
        : await client.fetchDeposit({ txid: body.bitcoinTxid, vout });

    expect(result).toStrictEqual(body);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      `http://emily/deposit/${body.bitcoinTxid}/${vout ?? 0}`
    );
  }
);

test('fetchDeposit preserves transport errors', async () => {
  const error = new TypeError('fetch failed');
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(error);

  await expect(new SbtcApiClientMainnet().fetchDeposit('ab'.repeat(32))).rejects.toBe(error);
});

test('fetchDeposit preserves JSON errors on successful responses', async () => {
  respond('not JSON');

  await expect(new SbtcApiClientMainnet().fetchDeposit('ab'.repeat(32))).rejects.toThrow(
    SyntaxError
  );
});

test('fetchSbtcBalance calls sbtc-token and decodes its response', async () => {
  const url =
    'https://api.hiro.so/v2/contracts/call-read/SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4/sbtc-token/get-balance';
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async input =>
      input === url
        ? Response.json({ okay: true, result: '0x070100000000000000000000000000000748' })
        : new Response('No such file or directory', { status: 404 })
    );

  expect(await new SbtcApiClientMainnet().fetchSbtcBalance('SP000000000000000000002Q6VF78')).toBe(
    1864n
  );
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    url,
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({
        sender: 'ST000000000000000000002AMW42H',
        arguments: [Cl.serialize(Cl.principal('SP000000000000000000002Q6VF78'))],
      }),
    })
  );
});

const SBTC_BALANCE_CLIENTS = [
  [
    'testnet',
    () => new SbtcApiClientTestnet(),
    'https://api.testnet.hiro.so/v2/contracts/call-read/SNGWPN3XDAQE673MXYXF81016M50NHF5X5PWWM70/sbtc-token/get-balance',
    0n,
  ],
  [
    'devenv',
    () => new SbtcApiClientDevenv(),
    'http://localhost:3999/v2/contracts/call-read/SN3R84XZYA63QS28932XQF3G1J8R9PC3W76P9CSQS/sbtc-token/get-balance',
    42n,
  ],
  [
    'custom mainnet',
    () =>
      new SbtcApiClientMainnet({
        stxApiUrl: 'http://stx',
        sbtcContract: 'SP000000000000000000002Q6VF78',
      }),
    'http://stx/v2/contracts/call-read/SP000000000000000000002Q6VF78/sbtc-token/get-balance',
    9007199254740993n,
  ],
  [
    'base',
    () =>
      new SbtcApiClient({
        stxApiUrl: 'http://custom-stx',
        sbtcContract: 'ST000000000000000000002AMW42H',
        btcApiUrl: 'http://btc',
        sbtcApiUrl: 'http://emily',
      }),
    'http://custom-stx/v2/contracts/call-read/ST000000000000000000002AMW42H/sbtc-token/get-balance',
    7n,
  ],
  [
    'already qualified custom contract',
    () =>
      new SbtcApiClientMainnet({
        stxApiUrl: 'http://stx',
        sbtcContract: 'SP000000000000000000002Q6VF78.sbtc-token',
      }),
    'http://stx/v2/contracts/call-read/SP000000000000000000002Q6VF78/sbtc-token/get-balance',
    9n,
  ],
  [
    'explicit custom token name',
    () =>
      new SbtcApiClientMainnet({
        stxApiUrl: 'http://stx',
        sbtcContract: 'SP000000000000000000002Q6VF78.custom-token',
      }),
    'http://stx/v2/contracts/call-read/SP000000000000000000002Q6VF78/custom-token/get-balance',
    11n,
  ],
] as const;
test.each(SBTC_BALANCE_CLIENTS)(
  '%s fetchSbtcBalance preserves client settings and bigint amounts',
  async (_, create, url, amount) => {
    const fetch = respond({ okay: true, result: Cl.serialize(Cl.ok(Cl.uint(amount))) });
    const address = 'ST3497E9JFQ7KB9VEHAZRWYKF3296WQZEXBPXG193';
    const client = create();
    const config = { ...client.config };

    expect(await client.fetchSbtcBalance(address)).toBe(amount);
    expect(client.config).toStrictEqual(config);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      url,
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          sender: 'ST000000000000000000002AMW42H',
          arguments: [Cl.serialize(Cl.address(address))],
        }),
      })
    );
  }
);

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
