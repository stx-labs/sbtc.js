import * as btc from '@scure/btc-signer';
import { pubECDSA } from '@scure/btc-signer/utils.js';
import { bytesToHex } from '@stacks/common';
import { expect, test } from 'vitest';
import { sbtc } from './helpers/library';
import { V2_IDENTITY_KEYS } from './fixtures/deposit-v2-vectors';

const {
  MAINNET,
  TESTNET,
  REGTEST,
  buildSbtcDepositScriptV2,
  buildSbtcDepositTrV2,
  buildSbtcDepositAddressV2,
  buildSbtcDepositTxV2,
  buildSbtcReclaimTxV2,
} = sbtc;

const IDENTITY_KEYS = V2_IDENTITY_KEYS.slice(0, 3);

// stacks-sbtc/sbtc@3c1bc00e7ffa075a445a5d683c0fe318f61d2f33:
// sbtc/src/deposits.rs, v2_deposit_commitment_is_stable and v2_deposit_script_pubkey_is_stable.
const SIGNING_KEYS = [
  '374bfe83198f423d763ddcad92837229b219117750cf8eee106f59f09ebac157',
  'b08d2faade97ce5b7159fc49ed3a98ebfde9dcfe70ba6aaa614da225f4fcf8a6',
  'c4a51ca195d4b7fe6307de43a6dc7758eb60475fabe82862bc4299350c09c21c',
];
const DEPOSIT_SCRIPT =
  '82012088a820605806257b04557450ba77a3c9b09ea07dd3f20dd54f357851e3894fc7a1809f88' +
  '20374bfe83198f423d763ddcad92837229b219117750cf8eee106f59f09ebac157ac' +
  '20b08d2faade97ce5b7159fc49ed3a98ebfde9dcfe70ba6aaa614da225f4fcf8a6ba' +
  '20c4a51ca195d4b7fe6307de43a6dc7758eb60475fabe82862bc4299350c09c21cba529c';

test('V2 deposit leaf matches the pinned Rust contract-principal vector', () => {
  expect(
    bytesToHex(
      buildSbtcDepositScriptV2({
        stacksAddress: 'SP000000000000000000002Q6VF78.my-contract',
        maxSignerFee: 123_456,
        signerIdentityKeys: IDENTITY_KEYS,
        signaturesRequired: 2,
      })
    )
  ).toBe(DEPOSIT_SCRIPT);
});

// Bitcoin Core 32.1 derives the pinned V2 addresses from
// tr(NUMS_V2,{and_v(v:sha256(<commitment>),multi_a(<threshold>,<signing keys>)),and_v(v:older(950),pk(<reclaim key>))}).
test('V2 Taproot output matches the pinned Bitcoin Core address', () => {
  const deposit = buildSbtcDepositTrV2({
    network: MAINNET,
    stacksAddress: 'SP000000000000000000002Q6VF78.my-contract',
    maxSignerFee: 123_456,
    signerIdentityKeys: IDENTITY_KEYS,
    signaturesRequired: 2,
    reclaimLockTime: 950,
    reclaimPublicKey: '1b84c5567b126440995d3ed5aaba0565d71e1834604819ff9c17f5e9d5dd078f',
  });
  expect(deposit.depositScript).toBe(DEPOSIT_SCRIPT);
  expect(deposit.reclaimScript).toBe(
    '02b603b269201b84c5567b126440995d3ed5aaba0565d71e1834604819ff9c17f5e9d5dd078fac'
  );
  expect(bytesToHex(deposit.trOut.script)).toBe(
    '5120491aac7c48c084e806440f6786797e050e48192beca9bc126bf68dc4509da603'
  );
  expect(deposit.trOut.address).toBe(
    'bc1pfyd2clzgczzwspjypancv7t7q58ysxftaj5mcynt76xug5ya5cpsrmcne7'
  );
  expect(bytesToHex(deposit.trOut.tapInternalKey!)).toBe(
    '4a30b2e461b280c0b13a03799096ab1256589153fc4b9c8cead16dc0b6420697'
  );
});

const RETURNED_TAPROOT_KEYS = [
  [
    'internal key',
    (deposit: ReturnType<typeof buildSbtcDepositTrV2>) => deposit.trOut.tapInternalKey!,
  ],
  [
    'control-block key',
    (deposit: ReturnType<typeof buildSbtcDepositTrV2>) =>
      deposit.trOut.tapLeafScript![0][0].internalKey,
  ],
] as const;
test.each(RETURNED_TAPROOT_KEYS)(
  'mutating a returned V2 %s cannot contaminate later deposits or reclaims',
  (_, returnedKey) => {
    const opts = {
      network: REGTEST,
      stacksAddress: 'ST000000000000000000002AMW42H',
      maxSignerFee: 20_000,
      signerIdentityKeys: IDENTITY_KEYS,
      signaturesRequired: 2,
      reclaimLockTime: 950,
      reclaimPublicKey: IDENTITY_KEYS[0].slice(2),
    };
    const original = buildSbtcDepositTrV2(opts);
    const expectedScript = original.trOut.script.slice();
    const key = returnedKey(original);
    const originalKey = key.slice();
    try {
      key.set(btc.utils.pubSchnorr(new Uint8Array(32).fill(2)));
      const next = buildSbtcDepositTrV2(opts);
      expect(next.trOut.address).toBe(original.trOut.address);
      expect(next.trOut.tapInternalKey).not.toBe(key);
      const reclaim = buildSbtcReclaimTxV2({
        network: REGTEST,
        amountSats: 100_000,
        bitcoinAddress: btc.p2wpkh(pubECDSA(new Uint8Array(32).fill(1)), REGTEST).address!,
        depositScript: original.depositScript,
        reclaimScript: original.reclaimScript,
        txid: 'ab'.repeat(32),
        feeRate: 1,
      });
      expect(reclaim.getInput(0).witnessUtxo!.script).toEqual(expectedScript);
    } finally {
      key.set(originalKey);
    }
  }
);

test('V2 sorting and duplicate collapse match Rust BTreeSet semantics', () => {
  const opts = {
    stacksAddress: 'SP000000000000000000002Q6VF78.my-contract',
    maxSignerFee: 123_456,
    signaturesRequired: 2,
  };
  const original = [...IDENTITY_KEYS];
  const reordered = [
    IDENTITY_KEYS[2],
    IDENTITY_KEYS[0].toUpperCase(),
    IDENTITY_KEYS[1],
    IDENTITY_KEYS[0],
  ];
  expect(bytesToHex(buildSbtcDepositScriptV2({ ...opts, signerIdentityKeys: reordered }))).toBe(
    DEPOSIT_SCRIPT
  );
  expect(IDENTITY_KEYS).toEqual(original);
});

test('V2 single-signer standard-principal deposit matches the pinned Bitcoin Core address', () => {
  const deposit = buildSbtcDepositTrV2({
    network: MAINNET,
    stacksAddress: 'SP000000000000000000002Q6VF78',
    maxSignerFee: 80_000,
    signerIdentityKeys: ['026c44dfe47941b0271c642c549d9a763afce7c6b0495c72f1a32c2f09898ea3df'],
    signaturesRequired: 1,
    reclaimLockTime: 950,
    reclaimPublicKey: '6c44dfe47941b0271c642c549d9a763afce7c6b0495c72f1a32c2f09898ea3df',
  });
  expect(deposit.depositScript).toBe(
    '82012088a820bc94e3d783ea495b3e32378c650a0d3ebcf1db9289b9457d8fdd49e069e3539288' +
      '2067b65731c55d6561b0530377187f9147d6808dac379332eb8950420d7335abfcac519c'
  );
  expect(deposit.trOut.address).toBe(
    'bc1ppxft3nplyar3j7v98rruc58usdn4v0xs8ph0z742nejp3a7zagxqa9crhh'
  );
});

const SIXTEEN_SIGNER_VECTORS = [
  [12, '5c', 'bcrt1pjjnkg5dth3fq8fy0mmpydsg4js3mmcfmcgjjcu0r9slra7lsjgvs6d7vu9'],
  [16, '60', 'bcrt1p5zlsa9w8r3hjfjh2pezvt8sg4xm98dguxhr2hkqwr5y9a7qmgz2sfulxtj'],
] as const;
test.each(SIXTEEN_SIGNER_VECTORS)(
  'V2 %i-of-16 deposit matches the pinned Bitcoin Core address',
  (signaturesRequired, thresholdOpcode, address) => {
    const deposit = buildSbtcDepositTrV2({
      network: REGTEST,
      stacksAddress: 'ST000000000000000000002AMW42H',
      maxSignerFee: 1,
      signerIdentityKeys: V2_IDENTITY_KEYS,
      signaturesRequired,
      reclaimLockTime: 950,
      reclaimPublicKey: '1b84c5567b126440995d3ed5aaba0565d71e1834604819ff9c17f5e9d5dd078f',
    });
    expect(deposit.depositScript).toHaveLength(2 * (39 + 34 * 16 + 2));
    expect(deposit.depositScript.slice(0, 78)).toBe(
      '82012088a8206fe7396c40c285ee8ef142fe128407552319d283394789d93eeaed3b1270129b88'
    );
    expect(deposit.depositScript.slice(-4)).toBe(`${thresholdOpcode}9c`);
    expect(deposit.trOut.address).toBe(address);
  }
);

test('V2 signer script has the expected bytes for every threshold and signer count', () => {
  const signerScript = (signers: string[], signaturesRequired: number) =>
    bytesToHex(
      buildSbtcDepositScriptV2({
        stacksAddress: 'SP000000000000000000002Q6VF78',
        maxSignerFee: 1,
        signerIdentityKeys: signers,
        signaturesRequired,
      })
    ).slice(78);
  const signingKeys = V2_IDENTITY_KEYS.map(key => signerScript([key], 1).slice(2, 66));
  for (let threshold = 1; threshold <= 16; threshold++) {
    for (const count of [threshold, 16]) {
      const [first, ...rest] = signingKeys.slice(0, count).sort();
      const checksigAdds = rest.map(key => `20${key}ba`).join('');
      expect(signerScript(V2_IDENTITY_KEYS.slice(0, count), threshold)).toBe(
        `20${first}ac${checksigAdds}${(0x50 + threshold).toString(16)}9c`
      );
    }
  }
});

const INVALID_THRESHOLDS = [0, -1, 4, 1.5, NaN, Infinity];
test.each(INVALID_THRESHOLDS)('V2 rejects invalid signature threshold %s', signaturesRequired => {
  expect(() =>
    buildSbtcDepositScriptV2({
      stacksAddress: 'SP000000000000000000002Q6VF78',
      maxSignerFee: 1,
      signerIdentityKeys: IDENTITY_KEYS,
      signaturesRequired,
    })
  ).toThrow('Signature threshold');
});

const INVALID_SIGNER_SETS = [
  [],
  [IDENTITY_KEYS[0], IDENTITY_KEYS[0]],
  [...V2_IDENTITY_KEYS, '026c44dfe47941b0271c642c549d9a763afce7c6b0495c72f1a32c2f09898ea3df'],
];
test.each(INVALID_SIGNER_SETS.map(signerIdentityKeys => [signerIdentityKeys]))(
  'V2 rejects an empty, insufficiently distinct, or oversized signer set %j',
  signerIdentityKeys => {
    expect(() =>
      buildSbtcDepositScriptV2({
        stacksAddress: 'SP000000000000000000002Q6VF78',
        maxSignerFee: 1,
        signerIdentityKeys,
        signaturesRequired: 2,
      })
    ).toThrow();
  }
);

const INVALID_SIGNER_IDENTITY_KEYS = [
  '00'.repeat(32),
  'ff'.repeat(32),
  SIGNING_KEYS[0].slice(2),
  `02${'00'.repeat(32)}`,
  `04${SIGNING_KEYS[0]}${SIGNING_KEYS[1]}`,
  'gg'.repeat(32),
];
test.each(INVALID_SIGNER_IDENTITY_KEYS)('V2 rejects invalid compressed identity key %s', key => {
  expect(() =>
    buildSbtcDepositScriptV2({
      stacksAddress: 'SP000000000000000000002Q6VF78',
      maxSignerFee: 1,
      signerIdentityKeys: [key],
      signaturesRequired: 1,
    })
  ).toThrow();
});

const INVALID_MAX_SIGNER_FEES = [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity];
test.each(INVALID_MAX_SIGNER_FEES)('V2 rejects an unsafe maximum signer fee %s', maxSignerFee => {
  expect(() =>
    buildSbtcDepositScriptV2({
      stacksAddress: 'SP000000000000000000002Q6VF78',
      maxSignerFee,
      signerIdentityKeys: IDENTITY_KEYS,
      signaturesRequired: 2,
    })
  ).toThrow('Maximum signer fee');
});

test('V2 reclaim spends original OP_DROP scripts without registry signer data', () => {
  const reclaimKey = new Uint8Array(32).fill(1);
  const reclaimScript =
    '02b603b275201b84c5567b126440995d3ed5aaba0565d71e1834604819ff9c17f5e9d5dd078fac';
  const destination = btc.p2tr(btc.utils.pubSchnorr(reclaimKey), undefined, REGTEST).address!;
  const tx = buildSbtcReclaimTxV2({
    network: REGTEST,
    amountSats: 100_000,
    bitcoinAddress: destination,
    depositScript: DEPOSIT_SCRIPT,
    reclaimScript,
    txid: 'ab'.repeat(32),
    vout: 2,
    feeRate: 1.5,
  });
  expect(tx.getInput(0).sequence).toBe(950);
  expect(bytesToHex(tx.getInput(0).witnessUtxo!.script)).toBe(
    '51201c7da221d03a975094a5b500a0a853d7dbe34dd17a768c34b8130212a9f2f997'
  );
  tx.sign(reclaimKey, undefined, new Uint8Array(32));
  tx.finalize();
  expect(tx.getOutput(0).amount).toBe(100_000n - BigInt(Math.ceil(tx.vsize * 1.5)));
  expect(tx.getInput(0).finalScriptWitness).toEqual([
    expect.any(Uint8Array),
    expect.any(Uint8Array),
    expect.any(Uint8Array),
  ]);
  expect(bytesToHex(tx.getInput(0).finalScriptWitness![1])).toBe(reclaimScript);
});

test('V2 reclaim rejects an anyone-spendable pay-to-anchor destination', () => {
  expect(() =>
    buildSbtcReclaimTxV2({
      network: REGTEST,
      amountSats: 100_000,
      bitcoinAddress: 'bcrt1pfeesnyr2tx',
      depositScript: DEPOSIT_SCRIPT,
      reclaimScript: bytesToHex(
        sbtc.buildSbtcReclaimScript({
          reclaimLockTime: 950,
          reclaimPublicKey: IDENTITY_KEYS[0].slice(2),
        })
      ),
      txid: 'ab'.repeat(32),
      feeRate: 1,
    })
  ).toThrow('Pay-to-anchor is not a wallet reclaim destination');
});

const NONCANONICAL_RECLAIM_SCRIPTS = [
  ['six-byte CSV operand', `06010000000000b27520${IDENTITY_KEYS[0].slice(2)}ac`],
  ['opcode other than OP_VERIFY or OP_DROP', `02b603b26120${IDENTITY_KEYS[0].slice(2)}ac`],
  ['nonminimal number', `020100b27520${IDENTITY_KEYS[0].slice(2)}ac`],
  ['nonminimal number push', `4c0101b27520${IDENTITY_KEYS[0].slice(2)}ac`],
  ['nonminimal public-key push', `51b2754c20${IDENTITY_KEYS[0].slice(2)}ac`],
] as const;
test.each(NONCANONICAL_RECLAIM_SCRIPTS)('V2 reclaim rejects %s', (_, reclaimScript) => {
  expect(() =>
    buildSbtcReclaimTxV2({
      network: REGTEST,
      amountSats: 100_000,
      bitcoinAddress: btc.p2wpkh(pubECDSA(new Uint8Array(32).fill(1)), REGTEST).address!,
      depositScript: DEPOSIT_SCRIPT,
      reclaimScript,
      txid: 'ab'.repeat(32),
      feeRate: 1,
    })
  ).toThrow('Expected the original standard reclaim script');
});

const INVALID_PRINCIPAL_SUFFIXES = [
  '.',
  '.first.second',
  '.123',
  '.bad name',
  `.${'a'.repeat(41)}`,
];
test.each(INVALID_PRINCIPAL_SUFFIXES)(
  'V2 rejects unsupported principal suffix %s rather than committing to a different recipient',
  suffix => {
    expect(() =>
      buildSbtcDepositScriptV2({
        stacksAddress: `SP000000000000000000002Q6VF78${suffix}`,
        maxSignerFee: 1,
        signerIdentityKeys: IDENTITY_KEYS,
        signaturesRequired: 2,
      })
    ).toThrow('Stacks principal');
  }
);

const INVALID_RECLAIM_LOCK_TIMES = [-1, 0, 3, 4.5, 65_536, 1 << 22, 2 ** 31, NaN, Infinity];
test.each(INVALID_RECLAIM_LOCK_TIMES)(
  'V2 rejects unsupported reclaim lock time %s',
  reclaimLockTime => {
    expect(() =>
      buildSbtcDepositTrV2({
        network: MAINNET,
        stacksAddress: 'SP000000000000000000002Q6VF78',
        maxSignerFee: 1,
        signerIdentityKeys: IDENTITY_KEYS,
        signaturesRequired: 2,
        reclaimLockTime,
        reclaimPublicKey: SIGNING_KEYS[0],
      })
    ).toThrow('Reclaim lock time');
  }
);

test('V2 validates the reclaim curve point before constructing a deposit', () => {
  expect(() =>
    buildSbtcDepositTrV2({
      network: MAINNET,
      stacksAddress: 'SP000000000000000000002Q6VF78',
      maxSignerFee: 1,
      signerIdentityKeys: IDENTITY_KEYS,
      signaturesRequired: 2,
      reclaimLockTime: 950,
      reclaimPublicKey: '00'.repeat(32),
    })
  ).toThrow();
});

test('V2 reclaim rejects a V1 deposit leaf instead of silently changing its internal key', () => {
  expect(() =>
    buildSbtcReclaimTxV2({
      amountSats: 100_000,
      bitcoinAddress: btc.p2tr(SIGNING_KEYS[0]).address!,
      depositScript: `1e${'00'.repeat(30)}7520${SIGNING_KEYS[0]}ac`,
      reclaimScript: `53b27520${SIGNING_KEYS[0]}ac`,
      txid: 'ab'.repeat(32),
      feeRate: 1,
    })
  ).toThrow('Expected an original V2 deposit script');
});

test('V2 address and output-only transaction retain effective Emily metadata and original scripts', () => {
  const opts = {
    stacksAddress: 'SP000000000000000000002Q6VF78',
    signerIdentityKeys: IDENTITY_KEYS,
    signaturesRequired: 2,
    reclaimPublicKey: IDENTITY_KEYS[0].slice(2),
  };
  const deposit = buildSbtcDepositAddressV2(opts);
  const output = buildSbtcDepositTxV2({ ...opts, amountSats: 100_000n });
  expect(deposit.address).toMatch(/^bc1p/);
  expect(deposit.maxSignerFee).toBe(80_000);
  expect(deposit.stacksAddress).toBe(opts.stacksAddress);
  expect(deposit.reclaimScript).toBe(`02b603b26920${IDENTITY_KEYS[0].slice(2)}ac`);
  expect(output.address).toBe(deposit.address);
  expect(output.depositScript).toBe(deposit.depositScript);
  expect(output.reclaimScript).toBe(deposit.reclaimScript);
  expect(output.maxSignerFee).toBe(deposit.maxSignerFee);
  expect(output.transaction.inputsLength).toBe(0);
  expect(output.transaction.outputsLength).toBe(1);
  expect(output.transaction.getOutput(0)).toEqual({
    amount: 100_000n,
    script: deposit.trOut.script,
  });
});

const RECLAIM_BOUNDARIES = [
  [4, '54', 'tr'],
  [16, '60', 'wpkh'],
  [17, '0111', 'tr'],
  [128, '028000', 'wpkh'],
  [65_535, '03ffff00', 'tr'],
] as const;
test.each(RECLAIM_BOUNDARIES)(
  'V2 original-script reclaim handles %i blocks (%s) with a %s destination',
  (reclaimLockTime, encodedLockTime, destinationType) => {
    const key = new Uint8Array(32).fill(1);
    const bitcoinAddress =
      destinationType === 'tr'
        ? btc.p2tr(btc.utils.pubSchnorr(key), undefined, REGTEST).address!
        : btc.p2wpkh(pubECDSA(key), REGTEST).address!;
    const deposit = buildSbtcDepositAddressV2({
      network: REGTEST,
      stacksAddress: 'ST000000000000000000002AMW42H',
      signerIdentityKeys: IDENTITY_KEYS,
      signaturesRequired: 2,
      reclaimPublicKey: IDENTITY_KEYS[0].slice(2),
      reclaimLockTime,
    });
    const reclaim = buildSbtcReclaimTxV2({
      ...deposit,
      network: REGTEST,
      amountSats: 100_000,
      bitcoinAddress,
      txid: 'ab'.repeat(32),
      feeRate: 2.25,
    });
    expect(deposit.reclaimScript).toBe(`${encodedLockTime}b26920${IDENTITY_KEYS[0].slice(2)}ac`);
    expect(reclaim.getInput(0).sequence).toBe(reclaimLockTime);
    expect(reclaim.getInput(0).witnessUtxo!.script).toEqual(deposit.trOut.script);
    reclaim.sign(key, undefined, new Uint8Array(32));
    reclaim.finalize();
    expect(reclaim.getOutput(0).amount).toBe(100_000n - BigInt(Math.ceil(reclaim.vsize * 2.25)));
    expect(reclaim.getInput(0).finalScriptWitness![0]).toHaveLength(64);
  }
);

const INVALID_RECLAIM_FEE_RATES = [-1, NaN, Infinity, 100_000];
test.each(INVALID_RECLAIM_FEE_RATES)('V2 rejects unusable reclaim fee rate %s', feeRate => {
  expect(() =>
    buildSbtcReclaimTxV2({
      network: REGTEST,
      amountSats: 100_000,
      bitcoinAddress: btc.p2tr(SIGNING_KEYS[0], undefined, REGTEST).address!,
      depositScript: DEPOSIT_SCRIPT,
      reclaimScript: `53b27520${SIGNING_KEYS[0]}ac`,
      txid: 'ab'.repeat(32),
      feeRate,
    })
  ).toThrow();
});

const INVALID_DEPOSIT_AMOUNTS = [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity];
test.each(INVALID_DEPOSIT_AMOUNTS)('V2 rejects unsafe deposit amount %s', amountSats => {
  expect(() =>
    buildSbtcDepositTxV2({
      amountSats,
      stacksAddress: 'SP000000000000000000002Q6VF78',
      signerIdentityKeys: IDENTITY_KEYS,
      signaturesRequired: 2,
      reclaimPublicKey: IDENTITY_KEYS[0].slice(2),
    })
  ).toThrow();
});

const RECIPIENT_NETWORK_MISMATCHES = [
  [undefined, 'ST000000000000000000002AMW42H'],
  [undefined, 'ST000000000000000000002AMW42H.contract'],
  [undefined, 'SN3R84XZYA63QS28932XQF3G1J8R9PC3W76P9CSQS'],
  [undefined, 'SN3R84XZYA63QS28932XQF3G1J8R9PC3W76P9CSQS.contract'],
  [MAINNET, 'ST000000000000000000002AMW42H'],
  [MAINNET, 'ST000000000000000000002AMW42H.contract'],
  [MAINNET, 'SN3R84XZYA63QS28932XQF3G1J8R9PC3W76P9CSQS'],
  [MAINNET, 'SN3R84XZYA63QS28932XQF3G1J8R9PC3W76P9CSQS.contract'],
  [REGTEST, 'SP000000000000000000002Q6VF78'],
  [REGTEST, 'SP000000000000000000002Q6VF78.contract'],
  [REGTEST, 'SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4'],
  [REGTEST, 'SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.contract'],
  [TESTNET, 'SP000000000000000000002Q6VF78'],
  [TESTNET, 'SP000000000000000000002Q6VF78.contract'],
  [TESTNET, 'SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4'],
  [TESTNET, 'SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.contract'],
] as const;
test.each(RECIPIENT_NETWORK_MISMATCHES)(
  'V2 rejects recipient network mismatch with %j and %s',
  (network, stacksAddress) => {
    expect(() =>
      buildSbtcDepositAddressV2({
        network,
        stacksAddress,
        signerIdentityKeys: IDENTITY_KEYS,
        signaturesRequired: 2,
        reclaimPublicKey: IDENTITY_KEYS[0].slice(2),
      })
    ).toThrow('Recipient network does not match Bitcoin network');
  }
);

const INVALID_RECLAIM_KEY_HEX = [
  `0g${'00'.repeat(30)}01`,
  IDENTITY_KEYS[0].slice(3),
  `0x${IDENTITY_KEYS[0].slice(2)}`,
];
test.each(INVALID_RECLAIM_KEY_HEX)('V2 rejects non-exact reclaim key hex %s', reclaimPublicKey => {
  const signerIdentityKeys = [...IDENTITY_KEYS];
  const originalKeys = [...signerIdentityKeys];
  expect(() =>
    buildSbtcDepositAddressV2({
      stacksAddress: 'SP000000000000000000002Q6VF78',
      signerIdentityKeys,
      signaturesRequired: 2,
      reclaimPublicKey,
    })
  ).toThrow('Reclaim public key must be exactly 64 hexadecimal characters');
  expect(signerIdentityKeys).toEqual(originalKeys);
});

const VALID_RECLAIM_KEY_HEX = [IDENTITY_KEYS[0].slice(2), IDENTITY_KEYS[0].slice(2).toUpperCase()];
test.each(VALID_RECLAIM_KEY_HEX)('V2 accepts exact reclaim key hex %s', reclaimPublicKey => {
  const signerIdentityKeys = [...IDENTITY_KEYS];
  const originalKeys = [...signerIdentityKeys];
  const deposit = buildSbtcDepositAddressV2({
    stacksAddress: 'SP000000000000000000002Q6VF78',
    signerIdentityKeys,
    signaturesRequired: 2,
    reclaimPublicKey,
  });
  expect(deposit.reclaimScript).toBe(`02b603b26920${reclaimPublicKey.toLowerCase()}ac`);
  expect(signerIdentityKeys).toEqual(originalKeys);
});

const STRICT_RECLAIM_SCRIPT = `53b27520${SIGNING_KEYS[0]}ac`;
const INVALID_ORIGINAL_SCRIPT_HEX = [
  ['depositScript', `${DEPOSIT_SCRIPT.slice(0, -2)}0g`],
  ['depositScript', DEPOSIT_SCRIPT.slice(0, -1)],
  ['depositScript', `0x${DEPOSIT_SCRIPT}`],
  ['reclaimScript', `${STRICT_RECLAIM_SCRIPT.slice(0, -2)}0g`],
  ['reclaimScript', STRICT_RECLAIM_SCRIPT.slice(0, -1)],
  ['reclaimScript', `0x${STRICT_RECLAIM_SCRIPT}`],
] as const;
test.each(INVALID_ORIGINAL_SCRIPT_HEX)('V2 rejects malformed original %s hex %s', (field, hex) => {
  expect(() =>
    buildSbtcReclaimTxV2({
      network: REGTEST,
      amountSats: 100_000,
      bitcoinAddress: btc.p2tr(SIGNING_KEYS[0], undefined, REGTEST).address!,
      depositScript: DEPOSIT_SCRIPT,
      reclaimScript: STRICT_RECLAIM_SCRIPT,
      txid: 'ab'.repeat(32),
      feeRate: 1,
      [field]: hex,
    })
  ).toThrow('non-empty even-length hexadecimal');
});

test('V2 accepts a 40-byte contract name with an independent commitment', () => {
  // hashlib independently hashes the consensus bytes.
  const script = buildSbtcDepositScriptV2({
    stacksAddress: `ST000000000000000000002AMW42H.${'a'.repeat(40)}`,
    maxSignerFee: 25_000,
    signerIdentityKeys: IDENTITY_KEYS,
    signaturesRequired: 2,
  });
  expect(bytesToHex(script).slice(0, 78)).toBe(
    '82012088a82014a9c2d1435b727c95464eb5012e80d8686aef928ba2af5b8abfcb187aeda62088'
  );
});

const VALID_BITCOIN_AMOUNTS = [0n, 0, 2_100_000_000_000_000n, 2_100_000_000_000_000];
test.each(VALID_BITCOIN_AMOUNTS)('V2 accepts Bitcoin monetary boundary %s', amountSats => {
  const deposit = buildSbtcDepositTxV2({
    amountSats,
    stacksAddress: 'SP000000000000000000002Q6VF78',
    signerIdentityKeys: IDENTITY_KEYS,
    signaturesRequired: 2,
    reclaimPublicKey: IDENTITY_KEYS[0].slice(2),
  });
  const reclaim = buildSbtcReclaimTxV2({
    amountSats,
    bitcoinAddress: btc.p2tr(SIGNING_KEYS[0]).address!,
    depositScript: DEPOSIT_SCRIPT,
    reclaimScript: STRICT_RECLAIM_SCRIPT,
    txid: 'ab'.repeat(32),
    feeRate: 0,
  });
  expect(deposit.transaction.getOutput(0).amount).toBe(BigInt(amountSats));
  expect(reclaim.getOutput(0).amount).toBe(BigInt(amountSats));
});

const INVALID_BITCOIN_AMOUNTS = [
  2_100_000_000_000_001n,
  2_100_000_000_000_001,
  -1n,
  '0',
  '1',
  '2100000000000000',
];
test.each(INVALID_BITCOIN_AMOUNTS)(
  'V2 rejects non-Bitcoin amount %s in deposit and reclaim',
  value => {
    const amountSats = value as unknown as bigint;
    expect(() =>
      buildSbtcDepositTxV2({
        amountSats,
        stacksAddress: 'SP000000000000000000002Q6VF78',
        signerIdentityKeys: IDENTITY_KEYS,
        signaturesRequired: 2,
        reclaimPublicKey: IDENTITY_KEYS[0].slice(2),
      })
    ).toThrow();
    expect(() =>
      buildSbtcReclaimTxV2({
        amountSats,
        bitcoinAddress: btc.p2tr(SIGNING_KEYS[0]).address!,
        depositScript: DEPOSIT_SCRIPT,
        reclaimScript: STRICT_RECLAIM_SCRIPT,
        txid: 'ab'.repeat(32),
        feeRate: 0,
      })
    ).toThrow();
  }
);

const MATCHING_RECIPIENT_NETWORKS = [
  [MAINNET, 'SP000000000000000000002Q6VF78'],
  [MAINNET, 'SP000000000000000000002Q6VF78.contract'],
  [MAINNET, 'SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4'],
  [MAINNET, 'SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.contract'],
  [REGTEST, 'ST000000000000000000002AMW42H'],
  [REGTEST, 'ST000000000000000000002AMW42H.contract'],
  [REGTEST, 'SN3R84XZYA63QS28932XQF3G1J8R9PC3W76P9CSQS'],
  [REGTEST, 'SN3R84XZYA63QS28932XQF3G1J8R9PC3W76P9CSQS.contract'],
  [TESTNET, 'ST000000000000000000002AMW42H'],
  [TESTNET, 'ST000000000000000000002AMW42H.contract'],
  [TESTNET, 'SN3R84XZYA63QS28932XQF3G1J8R9PC3W76P9CSQS'],
  [TESTNET, 'SN3R84XZYA63QS28932XQF3G1J8R9PC3W76P9CSQS.contract'],
] as const;
test.each(MATCHING_RECIPIENT_NETWORKS)(
  'V2 accepts matching recipient network %j and %s',
  (network, stacksAddress) => {
    const deposit = buildSbtcDepositAddressV2({
      network,
      stacksAddress,
      signerIdentityKeys: IDENTITY_KEYS,
      signaturesRequired: 2,
      reclaimPublicKey: IDENTITY_KEYS[0].slice(2),
    });
    expect(deposit.address.startsWith(`${network.bech32}1p`)).toBe(true);
  }
);

test('V2 preserves uppercase original script bytes', () => {
  const opts = {
    amountSats: 100_000,
    bitcoinAddress: btc.p2tr(SIGNING_KEYS[0]).address!,
    depositScript: DEPOSIT_SCRIPT,
    reclaimScript: STRICT_RECLAIM_SCRIPT,
    txid: 'ab'.repeat(32),
    feeRate: 1,
  };
  const original = buildSbtcReclaimTxV2(opts);
  const tx = buildSbtcReclaimTxV2({
    ...opts,
    depositScript: opts.depositScript.toUpperCase(),
    reclaimScript: opts.reclaimScript.toUpperCase(),
  });
  expect(bytesToHex(tx.toPSBT())).toBe(bytesToHex(original.toPSBT()));
});
