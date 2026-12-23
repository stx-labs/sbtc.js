import * as btc from '@scure/btc-signer';
import { hexToBytes } from '@stacks/common';
import * as P from 'micro-packed';
import { BitcoinNetwork, MAINNET } from '../constants';
import { stacksAddressBytes } from '../utils';

const SCHNORR_SIGNATURE_SIZE = 64;

export const DEFAULT_RECLAIM_LOCK_TIME = 950;
export const DEFAULT_MAX_SIGNER_FEE = 80_000;

/** Taken from [bip-0341.mediawiki](https://github.com/bitcoin/bips/blob/master/bip-0341.mediawiki#user-content-Constructing_and_spending_Taproot_outputs) and [sbtc](https://github.com/stacks-network/sbtc/blob/a3a927f759871440962d8f8066108e5b0af696a0/sbtc/src/lib.rs#L28) */
export const UNSPENDABLE_PUB = new Uint8Array([
  0x50, 0x92, 0x9b, 0x74, 0xc1, 0xa0, 0x49, 0x54, 0xb7, 0x8b, 0x4b, 0x60, 0x35, 0xe9, 0x7a, 0x5e,
  0x07, 0x8a, 0x5a, 0x0f, 0x28, 0xec, 0x96, 0xd5, 0x47, 0xbf, 0xee, 0x9a, 0xce, 0x80, 0x3a, 0xc0,
]);

/** @internal Rebuilds an existing V1 deposit script for `buildSbtcReclaimTx`. */
function buildSbtcDepositScript(opts: {
  maxSignerFee: number;
  stacksAddress: string;
  signersPublicKey: string;
}) {
  const maxSignerFeeBytes = P.U64BE.encode(BigInt(opts.maxSignerFee));
  const recipientBytes = stacksAddressBytes(opts.stacksAddress);
  const signersPublicKeyBytes = hexToBytes(opts.signersPublicKey);

  if (signersPublicKeyBytes.length !== 32) {
    throw new Error('Signers public key must be 32 bytes (schnorr)');
  }

  return btc.Script.encode([
    P.utils.concatBytes(maxSignerFeeBytes, recipientBytes),
    'DROP',
    signersPublicKeyBytes,
    'CHECKSIG',
  ]);
}

/** @internal Rebuilds an existing V1 reclaim script for `buildSbtcReclaimTx`. */
function encodeReclaimScript(opts: { reclaimLockTime: number; reclaimPublicKey: string }) {
  const reclaimLockTime =
    opts.reclaimLockTime <= 16
      ? opts.reclaimLockTime // number if can be encoded as a OP_<n>
      : btc.ScriptNum().encode(BigInt(opts.reclaimLockTime));
  const publicKeyBytes = hexToBytes(opts.reclaimPublicKey);

  if (publicKeyBytes.length !== 32) throw new Error('Public key must be 32 bytes (schnorr)');

  return btc.Script.encode([
    reclaimLockTime,
    'CHECKSEQUENCEVERIFY',
    'DROP',
    publicKeyBytes,
    'CHECKSIG',
  ]);
}

/** @internal Rebuilds an existing V1 deposit for `buildSbtcReclaimTx`. */
function buildSbtcDepositTr(opts: {
  network: BitcoinNetwork;
  stacksAddress: string;
  signersPublicKey: string;
  maxSignerFee: number;
  reclaimLockTime: number;
  reclaimPublicKey: string;
}) {
  const deposit = buildSbtcDepositScript(opts);
  const reclaim = encodeReclaimScript(opts);

  return btc.p2tr(
    UNSPENDABLE_PUB,
    [{ script: deposit }, { script: reclaim }],
    opts.network,
    true // allow custom scripts
  );
}

/** @deprecated For V2 deposits, use `buildSbtcReclaimTxV2`. Retain this builder for existing V1 deposits. */
export function buildSbtcReclaimTx({
  network = MAINNET,
  amountSats,
  bitcoinAddress,
  stacksAddress,
  signersPublicKey,
  maxSignerFee = DEFAULT_MAX_SIGNER_FEE,
  reclaimLockTime = DEFAULT_RECLAIM_LOCK_TIME,
  reclaimPublicKey,
  txid,
  vout = 0,
  feeRate,
}: {
  network?: BitcoinNetwork;
  amountSats: number | bigint;
  bitcoinAddress: string;

  /** The deposit recipient Stacks address (needed to reconstruct the deposit tx) */
  stacksAddress: string;
  /** The signers public key (aggregated schnorr) from the original deposit script, not the registry */
  signersPublicKey: string;
  /** The max signer fee (needed to reconstruct the deposit tx), defaults to 80_000 */
  maxSignerFee?: number;
  /**
   * Relative reclaim delay in Bitcoin blocks, an unsigned 32-bit integer (default: 950).
   * Must match the original deposit; sbtc <0.3.2 used other defaults.
   */
  reclaimLockTime?: number;
  /** Reclaim public key (32-byte x-only Schnorr key); must match the original deposit. */
  reclaimPublicKey: string;

  txid: string;
  vout?: number;

  /** Fee rate in sat/vbyte for the reclaim tx */
  feeRate: number;
}) {
  const tx = new btc.Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true });
  if (tx.version !== 2) throw new Error('Transaction version must be == 2');

  // sbtc <=0.3.2 committed any unsigned 32-bit CSV operand; reproduce it exactly.
  if (!Number.isInteger(reclaimLockTime) || reclaimLockTime < 0 || reclaimLockTime > 0xffff_ffff) {
    throw new RangeError('Reclaim lock time must be an unsigned 32-bit integer');
  }
  const deposit = buildSbtcDepositTr({
    network,
    stacksAddress,
    signersPublicKey,
    maxSignerFee,
    reclaimLockTime,
    reclaimPublicKey,
  });

  if (deposit.tapLeafScript?.length !== 2) throw new Error('Failed to build deposit taproot');

  const reclaimTapLeaf = deposit.tapLeafScript[1];

  if (!reclaimTapLeaf[0] || !reclaimTapLeaf[1]) throw new Error('Failed to build reclaim taproot');

  tx.addInput({
    txid,
    index: vout,
    witnessUtxo: {
      script: deposit.script,
      amount: BigInt(amountSats),
    },
    sequence: reclaimLockTime,
    tapLeafScript: [reclaimTapLeaf],
  });

  // Backwards compatibility: sbtc <=0.3.2 rejected pay-to-anchor
  const { type } = btc.Address(network).decode(bitcoinAddress);
  if (type === 'p2a') throw new Error('Unknown witness program');
  tx.addOutputAddress(bitcoinAddress, BigInt(amountSats), network);

  const witness = btc.RawWitness.encode([
    new Uint8Array(SCHNORR_SIGNATURE_SIZE), // SIGHASH_DEFAULT: no sighash byte.
    reclaimTapLeaf[1].slice(0, -1), // Exclude the leaf-version byte.
    btc.TaprootControlBlock.encode(reclaimTapLeaf[0]),
  ]);
  const weight = tx.unsignedTx.length * 4 + 2 + witness.length;
  const vsize = Math.ceil(weight / 4);
  const fee = BigInt(Math.ceil(vsize * feeRate));
  if (fee > BigInt(amountSats)) throw new Error('Fee is higher than reclaim amount');

  tx.updateOutput(0, { amount: BigInt(amountSats) - fee });

  return tx;
}
