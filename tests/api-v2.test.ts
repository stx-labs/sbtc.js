import * as btc from '@scure/btc-signer';
import { hexToBytes } from '@stacks/common';
import { Cl } from '@stacks/transactions';
import { afterEach, expect, test, vi } from 'vitest';
import { sbtc } from './helpers/library';

const { SbtcApiClientMainnet, MAINNET, REGTEST, buildSbtcDepositTrV2 } = sbtc;

const IDENTITY_KEYS = [
  '031b84c5567b126440995d3ed5aaba0565d71e1834604819ff9c17f5e9d5dd078f',
  '024d4b6cd1361032ca9bd2aeb9d900aa4d45d9ead80ac9423374c451a7254d0766',
  '02531fe6068134503d2723133227c867ac8fa6c83c537e9a44c3c5bdbdcb1fe337',
];

afterEach(() => vi.restoreAllMocks());

function finalizedV2Notification() {
  const key = new Uint8Array(32).fill(1);
  const deposit = buildSbtcDepositTrV2({
    network: MAINNET,
    stacksAddress: 'SP000000000000000000002Q6VF78',
    maxSignerFee: 0,
    signerIdentityKeys: IDENTITY_KEYS,
    signaturesRequired: 2,
    reclaimLockTime: 950,
    reclaimPublicKey: IDENTITY_KEYS[0].slice(2),
  });
  const payer = btc.p2tr(btc.utils.pubSchnorr(key), undefined, MAINNET);
  const transaction = new btc.Transaction();
  transaction.addInput({
    txid: new Uint8Array(32),
    index: 0,
    witnessUtxo: { script: payer.script, amount: 200_000n },
    tapInternalKey: payer.tapInternalKey,
  });
  transaction.addOutputAddress(payer.address!, 50_000n, MAINNET);
  transaction.addOutputAddress(deposit.trOut.address!, 100_000n, MAINNET);
  transaction.sign(key);
  transaction.finalize();
  return { ...deposit, transaction, vout: 1 };
}

test('broadcastTx rejects an HTTP error instead of returning its text as the transaction ID', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('RPC error', { status: 400 }));
  const { transaction } = finalizedV2Notification();
  await expect(new SbtcApiClientMainnet().broadcastTx(transaction)).rejects.toThrow(
    'Failed to broadcast transaction: HTTP 400 RPC error'
  );
});

const V2_NOTIFICATION_FAILURE_STATUSES = [400, 503];
test.each(V2_NOTIFICATION_FAILURE_STATUSES)(
  'notifySbtc rejects V2 HTTP %i and releases the response body',
  async status => {
    const response = Response.json({ message: 'Rejected deposit' }, { status });
    const cancel = vi.spyOn(response.body!, 'cancel');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);
    await expect(new SbtcApiClientMainnet().notifySbtc(finalizedV2Notification())).rejects.toThrow(
      `V2 deposit notification failed: HTTP ${status}`
    );
    expect(cancel).toHaveBeenCalledOnce();
  }
);

test('notifySbtc preserves the V2 HTTP status when body cancellation fails', async () => {
  const response = Response.json({ message: 'Unavailable' }, { status: 503 });
  vi.spyOn(response.body!, 'cancel').mockRejectedValue(new Error('Body cleanup failed'));
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);
  await expect(new SbtcApiClientMainnet().notifySbtc(finalizedV2Notification())).rejects.toThrow(
    'V2 deposit notification failed: HTTP 503'
  );
});

test('notifySbtc rejects V2 HTTP errors before deferred body cancellation settles', async () => {
  let releaseCancellation!: () => void;
  const cancellation = new Promise<void>(resolve => {
    releaseCancellation = resolve;
  });
  const response = Response.json({ message: 'Unavailable' }, { status: 503 });
  const cancel = vi.spyOn(response.body!, 'cancel').mockReturnValue(cancellation);
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);
  const outcome = new SbtcApiClientMainnet().notifySbtc(finalizedV2Notification()).then(
    () => ({ status: 'resolved' }),
    (error: unknown) => ({ status: 'rejected', error })
  );
  try {
    const observed = await Promise.race([
      outcome,
      new Promise(resolve => setImmediate(() => resolve({ status: 'pending' }))),
    ]);
    expect(observed).toMatchObject({
      status: 'rejected',
      error: { message: 'V2 deposit notification failed: HTTP 503' },
    });
    expect(cancel).toHaveBeenCalledOnce();
  } finally {
    releaseCancellation();
    await outcome;
  }
});

const V2_NOTIFICATION_SUCCESS_STATUSES = [200, 201];
test.each(V2_NOTIFICATION_SUCCESS_STATUSES)(
  'notifySbtc accepts V2 HTTP %i with the wallet deposit output index',
  async status => {
    const response = { version: 'v2', status: 'pending' };
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json(response, { status }));
    const deposit = finalizedV2Notification();
    await expect(new SbtcApiClientMainnet().notifySbtc(deposit)).resolves.toEqual(response);
    const body = JSON.parse(fetch.mock.calls[0][1]!.body as string);
    expect(body.bitcoinTxOutputIndex).toBe(1);
    expect(body.bitcoinTxid).toBe(deposit.transaction.id);
  }
);

test('notifySbtc retains legacy V1 JSON error-response behavior', async () => {
  const response = { message: 'Legacy rejection' };
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(response, { status: 400 }));
  const deposit = finalizedV2Notification();
  const legacy = sbtc.buildSbtcDepositTr({
    network: MAINNET,
    stacksAddress: 'SP000000000000000000002Q6VF78',
    signersPublicKey: IDENTITY_KEYS[0].slice(2),
    reclaimLockTime: 950,
    reclaimPublicKey: IDENTITY_KEYS[0].slice(2),
    maxSignerFee: 0,
  });
  await expect(
    new SbtcApiClientMainnet().notifySbtc({ ...legacy, transaction: deposit.transaction })
  ).resolves.toEqual(response);
});

const REGISTRY_AGGREGATE_KEYS = [IDENTITY_KEYS[0], `ff${'2a'.repeat(32)}`];
test.each(REGISTRY_AGGREGATE_KEYS)(
  'fetchSignerKeySet reads V2 signer data independently of aggregate key %s',
  async aggregateKey => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        okay: true,
        result: Cl.serialize(
          Cl.tuple({
            'current-aggregate-pubkey': Cl.buffer(hexToBytes(aggregateKey)),
            'current-signer-set': Cl.list(
              [...IDENTITY_KEYS, IDENTITY_KEYS[0]].map(key => Cl.buffer(hexToBytes(key)))
            ),
            'current-signature-threshold': Cl.uint(2),
          })
        ),
      })
    );
    expect(await new SbtcApiClientMainnet().fetchSignerKeySet()).toEqual({
      signerIdentityKeys: IDENTITY_KEYS,
      signaturesRequired: 2,
    });
    expect(fetch).toHaveBeenCalledWith(
      'https://api.hiro.so/v2/contracts/call-read/SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4/sbtc-registry/get-current-signer-data',
      expect.objectContaining({ method: 'POST' })
    );
  }
);

test('fetchSignersPublicKey rejects the V2 block-hash marker instead of dropping 0xff', async () => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    Response.json({
      okay: true,
      result: Cl.serialize(Cl.buffer(hexToBytes(`ff${'2a'.repeat(32)}`))),
    })
  );
  await expect(new SbtcApiClientMainnet().fetchSignersPublicKey()).rejects.toThrow(
    'Registry contains a V2 marker, not a V1 aggregate public key'
  );
});

const EMILY_METADATA_CASES = [
  ['SP000000000000000000002Q6VF78', 0, '05160000000000000000000000000000000000000000', MAINNET],
  [
    'SP000000000000000000002Q6VF78.my-contract',
    123_456,
    '061600000000000000000000000000000000000000000b6d792d636f6e7472616374',
    MAINNET,
  ],
  [
    `ST000000000000000000002AMW42H.${'a'.repeat(40)}`,
    25_000,
    `061a${'00'.repeat(20)}28${'61'.repeat(40)}`,
    REGTEST,
  ],
] as const;
test.each(EMILY_METADATA_CASES)(
  'notifySbtc sends V2 consensus recipient %s and maxFee %i',
  async (stacksAddress, maxSignerFee, recipient, network) => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json({ status: 'pending' }));
    const key = new Uint8Array(32).fill(1);
    const deposit = buildSbtcDepositTrV2({
      network,
      stacksAddress,
      maxSignerFee,
      signerIdentityKeys: [IDENTITY_KEYS[0]],
      signaturesRequired: 1,
      reclaimLockTime: 950,
      reclaimPublicKey: IDENTITY_KEYS[0].slice(2),
    });
    const transaction = new btc.Transaction();
    const payer = btc.p2tr(btc.utils.pubSchnorr(key), undefined, network);
    transaction.addInput({
      txid: new Uint8Array(32),
      index: 0,
      witnessUtxo: { script: payer.script, amount: 200_000n },
      tapInternalKey: payer.tapInternalKey,
    });
    transaction.addOutputAddress(deposit.trOut.address!, 100_000n, network);
    transaction.sign(key);
    transaction.finalize();
    await new SbtcApiClientMainnet().notifySbtc({ ...deposit, transaction });
    expect(fetch).toHaveBeenCalledWith(
      'https://sbtc-emily.com/deposit',
      expect.objectContaining({
        body: JSON.stringify({
          bitcoinTxid: transaction.id,
          bitcoinTxOutputIndex: 0,
          depositScript: deposit.depositScript,
          reclaimScript: deposit.reclaimScript,
          transactionHex: transaction.hex,
          recipient,
          maxFee: maxSignerFee,
        }),
      })
    );
  }
);

const MISSING_V2_METADATA = [
  {},
  { stacksAddress: 'SP000000000000000000002Q6VF78' },
  { maxSignerFee: 0 },
];
test.each(MISSING_V2_METADATA)(
  'notifySbtc rejects missing V2 metadata %j before submission',
  async metadata => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    await expect(
      new SbtcApiClientMainnet().notifySbtc({
        transaction: new btc.Transaction(),
        depositScript: '82',
        reclaimScript: '00',
        ...metadata,
      })
    ).rejects.toThrow('V2 deposits require stacksAddress and maxSignerFee metadata');
    expect(fetch).not.toHaveBeenCalled();
  }
);

const INVALID_REGISTRY_SIGNER_DATA = [
  ['non-tuple response', Cl.uint(1)],
  ['missing fields', Cl.tuple({})],
  [
    'empty signer set',
    Cl.tuple({
      'current-signer-set': Cl.list([]),
      'current-signature-threshold': Cl.uint(0),
    }),
  ],
  [
    'non-buffer signer',
    Cl.tuple({
      'current-signer-set': Cl.list([Cl.uint(1)]),
      'current-signature-threshold': Cl.uint(1),
    }),
  ],
  [
    'invalid curve point',
    Cl.tuple({
      'current-signer-set': Cl.list([Cl.buffer(hexToBytes(`02${'00'.repeat(32)}`))]),
      'current-signature-threshold': Cl.uint(1),
    }),
  ],
  [
    'x-only identity key',
    Cl.tuple({
      'current-signer-set': Cl.list([Cl.buffer(hexToBytes(IDENTITY_KEYS[0].slice(2)))]),
      'current-signature-threshold': Cl.uint(1),
    }),
  ],
  [
    'threshold exceeds distinct signer count',
    Cl.tuple({
      'current-signer-set': Cl.list([
        Cl.buffer(hexToBytes(IDENTITY_KEYS[0])),
        Cl.buffer(hexToBytes(IDENTITY_KEYS[0])),
      ]),
      'current-signature-threshold': Cl.uint(2),
    }),
  ],
  [
    'threshold exceeds safe integer',
    Cl.tuple({
      'current-signer-set': Cl.list([Cl.buffer(hexToBytes(IDENTITY_KEYS[0]))]),
      'current-signature-threshold': Cl.uint(2n ** 64n),
    }),
  ],
] as const;
test.each(INVALID_REGISTRY_SIGNER_DATA)('fetchSignerKeySet rejects %s', async (_, signerData) => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    Response.json({ okay: true, result: Cl.serialize(signerData) })
  );
  await expect(new SbtcApiClientMainnet().fetchSignerKeySet()).rejects.toThrow();
});

const REGISTRY_CONTRACT_CASES = [
  {
    name: 'default plain address',
    config: {},
    override: undefined,
    contract: 'SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4/sbtc-registry',
  },
  {
    name: 'configured plain address',
    config: { sbtcContract: 'ST000000000000000000002AMW42H' },
    override: undefined,
    contract: 'ST000000000000000000002AMW42H/sbtc-registry',
  },
  {
    name: 'explicit plain address',
    config: { sbtcContract: 'ST000000000000000000002AMW42H.custom-registry' },
    override: 'SN3R84XZYA63QS28932XQF3G1J8R9PC3W76P9CSQS',
    contract: 'SN3R84XZYA63QS28932XQF3G1J8R9PC3W76P9CSQS/sbtc-registry',
  },
  {
    name: 'configured token identifier',
    config: { sbtcContract: 'ST000000000000000000002AMW42H.sbtc-token' },
    override: undefined,
    contract: 'ST000000000000000000002AMW42H/sbtc-registry',
  },
  {
    name: 'configured custom token identifier',
    config: { sbtcContract: 'ST000000000000000000002AMW42H.custom-token' },
    override: undefined,
    contract: 'ST000000000000000000002AMW42H/sbtc-registry',
  },
  {
    name: 'configured registry suffix is not an override',
    config: { sbtcContract: 'ST000000000000000000002AMW42H.custom-registry' },
    override: undefined,
    contract: 'ST000000000000000000002AMW42H/sbtc-registry',
  },
  {
    name: 'qualified override registry',
    config: { sbtcContract: 'ST000000000000000000002AMW42H.custom-registry' },
    override: 'SN3R84XZYA63QS28932XQF3G1J8R9PC3W76P9CSQS.override-registry',
    contract: 'SN3R84XZYA63QS28932XQF3G1J8R9PC3W76P9CSQS/override-registry',
  },
].flatMap(entry =>
  (
    [
      'SbtcApiClient',
      'SbtcApiClientMainnet',
      'SbtcApiClientTestnet',
      'SbtcApiClientDevenv',
    ] as const
  ).map(client => ({ ...entry, client }))
);
test.each(REGISTRY_CONTRACT_CASES)(
  '$client fetchSignerKeySet resolves $name',
  async ({ config, override, contract, client }) => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        okay: true,
        result: Cl.serialize(
          Cl.tuple({
            'current-signer-set': Cl.list([Cl.buffer(hexToBytes(IDENTITY_KEYS[0]))]),
            'current-signature-threshold': Cl.uint(1),
          })
        ),
      })
    );
    const api = new sbtc[client]({
      ...new SbtcApiClientMainnet().config,
      ...config,
      stxApiUrl: 'http://stx',
    });
    expect(await api.fetchSignerKeySet(override)).toEqual({
      signerIdentityKeys: [IDENTITY_KEYS[0]],
      signaturesRequired: 1,
    });
    expect(fetch).toHaveBeenCalledWith(
      `http://stx/v2/contracts/call-read/${contract}/get-current-signer-data`,
      expect.objectContaining({ method: 'POST' })
    );
  }
);

const INVALID_REGISTRY_CONTRACT_CASES = [
  ['configured empty issuer', '', undefined],
  ['configured empty qualified issuer', '.registry', undefined],
  ['configured empty registry name', 'ST000000000000000000002AMW42H.', undefined],
  ['configured extra component', 'ST000000000000000000002AMW42H.registry.extra', undefined],
  ['override empty issuer', 'ST000000000000000000002AMW42H', ''],
  ['override empty qualified issuer', 'ST000000000000000000002AMW42H', '.registry'],
  [
    'override empty registry name',
    'ST000000000000000000002AMW42H',
    'ST000000000000000000002AMW42H.',
  ],
  [
    'override extra component',
    'ST000000000000000000002AMW42H',
    'ST000000000000000000002AMW42H.registry.extra',
  ],
] as const;
test.each(INVALID_REGISTRY_CONTRACT_CASES)(
  'fetchSignerKeySet rejects %s without fetch',
  async (_, sbtcContract, override) => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        okay: true,
        result: Cl.serialize(
          Cl.tuple({
            'current-signer-set': Cl.list([Cl.buffer(hexToBytes(IDENTITY_KEYS[0]))]),
            'current-signature-threshold': Cl.uint(1),
          })
        ),
      })
    );
    await expect(
      new SbtcApiClientMainnet({ sbtcContract }).fetchSignerKeySet(override)
    ).rejects.toThrow('Expected a valid Stacks principal');
    expect(fetch).not.toHaveBeenCalled();
  }
);

const REGISTRY_ISSUER = 'ST000000000000000000002AMW42H';
const INVALID_REGISTRY_CONTENT_CASES = [
  ['configured', 'trailing TAB', `${REGISTRY_ISSUER}.registry\t`],
  ['override', 'trailing TAB', `${REGISTRY_ISSUER}.registry\t`],
  ['configured', 'trailing CR', `${REGISTRY_ISSUER}.registry\r`],
  ['override', 'trailing CR', `${REGISTRY_ISSUER}.registry\r`],
  ['configured', 'trailing LF', `${REGISTRY_ISSUER}.registry\n`],
  ['override', 'trailing LF', `${REGISTRY_ISSUER}.registry\n`],
  ['configured', 'leading whitespace', ` ${REGISTRY_ISSUER}.registry`],
  ['override', 'leading whitespace', ` ${REGISTRY_ISSUER}.registry`],
  ['configured', 'trailing whitespace', `${REGISTRY_ISSUER}.registry `],
  ['override', 'trailing whitespace', `${REGISTRY_ISSUER}.registry `],
  ['configured', 'control character', `${REGISTRY_ISSUER}.reg\0istry`],
  ['override', 'control character', `${REGISTRY_ISSUER}.reg\0istry`],
  ['configured', 'slash', `${REGISTRY_ISSUER}.registry/other`],
  ['override', 'slash', `${REGISTRY_ISSUER}.registry/other`],
  ['configured', 'query', `${REGISTRY_ISSUER}.registry?other`],
  ['override', 'query', `${REGISTRY_ISSUER}.registry?other`],
  ['configured', 'hash', `${REGISTRY_ISSUER}.registry#other`],
  ['override', 'hash', `${REGISTRY_ISSUER}.registry#other`],
  ['configured', 'percent escape', `${REGISTRY_ISSUER}.reg%69stry`],
  ['override', 'percent escape', `${REGISTRY_ISSUER}.reg%69stry`],
  ['configured', 'invalid address checksum', 'ST000000000000000000002AMW42J.registry'],
  ['override', 'invalid address checksum', 'ST000000000000000000002AMW42J.registry'],
  ['configured', 'invalid issuer', 'not-an-issuer.registry'],
  ['override', 'invalid issuer', 'not-an-issuer.registry'],
  ['configured', 'invalid contract name', `${REGISTRY_ISSUER}.123`],
  ['override', 'invalid contract name', `${REGISTRY_ISSUER}.123`],
  ['configured', 'non-ASCII contract name', `${REGISTRY_ISSUER}.régistry`],
  ['override', 'non-ASCII contract name', `${REGISTRY_ISSUER}.régistry`],
  ['configured', '129-byte contract name', `${REGISTRY_ISSUER}.${'a'.repeat(129)}`],
  ['override', '129-byte contract name', `${REGISTRY_ISSUER}.${'a'.repeat(129)}`],
] as const;
test.each(INVALID_REGISTRY_CONTENT_CASES)(
  'fetchSignerKeySet rejects %s %s before fetch',
  async (source, _, reference) => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        okay: true,
        result: Cl.serialize(
          Cl.tuple({
            'current-signer-set': Cl.list([Cl.buffer(hexToBytes(IDENTITY_KEYS[0]))]),
            'current-signature-threshold': Cl.uint(1),
          })
        ),
      })
    );
    const client = new SbtcApiClientMainnet({
      sbtcContract: source === 'configured' ? reference : REGISTRY_ISSUER,
    });
    await expect(
      client.fetchSignerKeySet(source === 'override' ? reference : undefined)
    ).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  }
);

const NONCANONICAL_REGISTRY_ISSUERS = [
  [
    'configured',
    'STO00000000000000000002AMW42H',
    'Stacks issuer must use its exact canonical spelling',
  ],
  [
    'override',
    'STO00000000000000000002AMW42H',
    'Stacks issuer must use its exact canonical spelling',
  ],
  ['configured', 'ST000000000000000000002amw42h', 'Expected a valid Stacks principal'],
  ['override', 'ST000000000000000000002amw42h', 'Expected a valid Stacks principal'],
] as const;
test.each(NONCANONICAL_REGISTRY_ISSUERS)(
  'fetchSignerKeySet rejects %s normalized issuer %s before fetch',
  async (source, issuer, error) => {
    expect(Cl.standardPrincipal(issuer).value).toBe(REGISTRY_ISSUER);
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        okay: true,
        result: Cl.serialize(
          Cl.tuple({
            'current-signer-set': Cl.list([Cl.buffer(hexToBytes(IDENTITY_KEYS[0]))]),
            'current-signature-threshold': Cl.uint(1),
          })
        ),
      })
    );
    const reference = `${issuer}.registry`;
    const client = new SbtcApiClientMainnet({
      sbtcContract: source === 'configured' ? reference : REGISTRY_ISSUER,
    });
    await expect(
      client.fetchSignerKeySet(source === 'override' ? reference : undefined)
    ).rejects.toThrow(error);
    expect(fetch).not.toHaveBeenCalled();
  }
);

const VALID_REGISTRY_CONTENT_CASES = [
  [
    'configured 128-byte token name without using it as registry',
    `${REGISTRY_ISSUER}.${'a'.repeat(128)}`,
    undefined,
    `${REGISTRY_ISSUER}/sbtc-registry`,
  ],
  [
    'override 128-byte contract name',
    REGISTRY_ISSUER,
    `SN3R84XZYA63QS28932XQF3G1J8R9PC3W76P9CSQS.${'b'.repeat(128)}`,
    `SN3R84XZYA63QS28932XQF3G1J8R9PC3W76P9CSQS/${'b'.repeat(128)}`,
  ],
  [
    'valid override wins over malformed configuration',
    `${REGISTRY_ISSUER}.registry\t`,
    `${REGISTRY_ISSUER}.valid-registry`,
    `${REGISTRY_ISSUER}/valid-registry`,
  ],
] as const;
test.each(VALID_REGISTRY_CONTENT_CASES)(
  'fetchSignerKeySet accepts %s',
  async (_, sbtcContract, override, contract) => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({
        okay: true,
        result: Cl.serialize(
          Cl.tuple({
            'current-signer-set': Cl.list([Cl.buffer(hexToBytes(IDENTITY_KEYS[0]))]),
            'current-signature-threshold': Cl.uint(1),
          })
        ),
      })
    );
    expect(await new SbtcApiClientMainnet({ sbtcContract }).fetchSignerKeySet(override)).toEqual({
      signerIdentityKeys: [IDENTITY_KEYS[0]],
      signaturesRequired: 1,
    });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      `https://api.hiro.so/v2/contracts/call-read/${contract}/get-current-signer-data`,
      expect.objectContaining({ method: 'POST' })
    );
  }
);

const MISMATCHED_V2_METADATA = [
  ['recipient', { stacksAddress: 'SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4' }],
  ['maximum fee', { maxSignerFee: 80_001 }],
  ['zero maximum fee', { maxSignerFee: 0 }],
] as const;
test.each(MISMATCHED_V2_METADATA)(
  'notifySbtc rejects a different original %s before fetch',
  async (_, changed) => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json({ status: 'pending' }));
    const key = new Uint8Array(32).fill(1);
    const deposit = buildSbtcDepositTrV2({
      network: MAINNET,
      stacksAddress: 'SP000000000000000000002Q6VF78',
      maxSignerFee: 80_000,
      signerIdentityKeys: IDENTITY_KEYS,
      signaturesRequired: 2,
      reclaimLockTime: 950,
      reclaimPublicKey: IDENTITY_KEYS[0].slice(2),
    });
    const transaction = new btc.Transaction();
    const payer = btc.p2tr(btc.utils.pubSchnorr(key), undefined, MAINNET);
    transaction.addInput({
      txid: new Uint8Array(32),
      index: 0,
      witnessUtxo: { script: payer.script, amount: 200_000n },
      tapInternalKey: payer.tapInternalKey,
    });
    transaction.addOutputAddress(deposit.trOut.address!, 100_000n, MAINNET);
    transaction.sign(key);
    transaction.finalize();
    await expect(
      new SbtcApiClientMainnet().notifySbtc({
        ...deposit,
        ...changed,
        transaction,
      })
    ).rejects.toThrow('V2 metadata does not match the original deposit script');
    expect(fetch).not.toHaveBeenCalled();
  }
);

const MALFORMED_V2_NOTIFY_SCRIPTS = [
  ['depositScript', '820g'],
  ['depositScript', '820'],
  ['depositScript', '0x82'],
  ['reclaimScript', '0g'],
  ['reclaimScript', '0'],
  ['reclaimScript', '0x00'],
] as const;
test.each(MALFORMED_V2_NOTIFY_SCRIPTS)(
  'notifySbtc rejects malformed V2 %s hex %s before fetch',
  async (field, hex) => {
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json({ status: 'pending' }));
    const deposit = buildSbtcDepositTrV2({
      network: MAINNET,
      stacksAddress: 'SP000000000000000000002Q6VF78',
      maxSignerFee: 80_000,
      signerIdentityKeys: IDENTITY_KEYS,
      signaturesRequired: 2,
      reclaimLockTime: 950,
      reclaimPublicKey: IDENTITY_KEYS[0].slice(2),
    });
    await expect(
      new SbtcApiClientMainnet().notifySbtc({
        ...deposit,
        transaction: new btc.Transaction(),
        [field]: hex,
      })
    ).rejects.toThrow('non-empty even-length hexadecimal');
    expect(fetch).not.toHaveBeenCalled();
  }
);

test('notifySbtc restores persisted V2 transaction hex with OP_RETURN and zero-fee metadata', async () => {
  const fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(Response.json({ version: 'v2', status: 'pending' }));
  const key = new Uint8Array(32).fill(1);
  const deposit = buildSbtcDepositTrV2({
    network: MAINNET,
    stacksAddress: 'SP000000000000000000002Q6VF78',
    maxSignerFee: 0,
    signerIdentityKeys: IDENTITY_KEYS,
    signaturesRequired: 2,
    reclaimLockTime: 950,
    reclaimPublicKey: IDENTITY_KEYS[0].slice(2),
  });
  const transaction = new btc.Transaction({ allowUnknownOutputs: true });
  const payer = btc.p2tr(btc.utils.pubSchnorr(key), undefined, MAINNET);
  transaction.addInput({
    txid: new Uint8Array(32),
    index: 0,
    witnessUtxo: { script: payer.script, amount: 200_000n },
    tapInternalKey: payer.tapInternalKey,
  });
  transaction.addOutputAddress(deposit.trOut.address!, 100_000n, MAINNET);
  transaction.addOutput({ script: btc.Script.encode(['RETURN', new Uint8Array(32)]), amount: 0n });
  transaction.sign(key);
  transaction.finalize();
  const persisted = {
    transaction: transaction.hex,
    depositScript: deposit.depositScript,
    reclaimScript: deposit.reclaimScript,
    stacksAddress: deposit.stacksAddress,
    maxSignerFee: deposit.maxSignerFee,
  };
  await expect(new SbtcApiClientMainnet().notifySbtc(persisted)).resolves.toEqual({
    version: 'v2',
    status: 'pending',
  });
  expect(fetch).toHaveBeenCalledWith(
    'https://sbtc-emily.com/deposit',
    expect.objectContaining({
      body: JSON.stringify({
        bitcoinTxid: transaction.id,
        bitcoinTxOutputIndex: 0,
        depositScript: persisted.depositScript,
        reclaimScript: persisted.reclaimScript,
        transactionHex: persisted.transaction,
        recipient: '05160000000000000000000000000000000000000000',
        maxFee: 0,
      }),
    })
  );
});
