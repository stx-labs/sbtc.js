import * as btc from '@scure/btc-signer';
import { bytesToHex, hexToBytes } from '@stacks/common';
import * as P from 'micro-packed';
import { UtxoWithTx } from '../api';
import { BitcoinNetwork, MAINNET, VSIZE_INPUT_P2WPKH } from '../constants';
import {
  DEFAULT_UTXO_TO_SPENDABLE,
  SpendableByScriptTypes,
  dustMinimum,
  paymentInfo,
  shUtxoToSpendable,
  stacksAddressBytes,
} from '../utils';
import { isValidReclaimLockTime } from '../internal/reclaim';

const SCHNORR_SIGNATURE_SIZE = 64;

export const DEFAULT_RECLAIM_LOCK_TIME = 950;
export const DEFAULT_MAX_SIGNER_FEE = 80_000;

/** Taken from [bip-0341.mediawiki](https://github.com/bitcoin/bips/blob/master/bip-0341.mediawiki#user-content-Constructing_and_spending_Taproot_outputs) and [sbtc](https://github.com/stacks-network/sbtc/blob/a3a927f759871440962d8f8066108e5b0af696a0/sbtc/src/lib.rs#L28) */
export const UNSPENDABLE_PUB = new Uint8Array([
  0x50, 0x92, 0x9b, 0x74, 0xc1, 0xa0, 0x49, 0x54, 0xb7, 0x8b, 0x4b, 0x60, 0x35, 0xe9, 0x7a, 0x5e,
  0x07, 0x8a, 0x5a, 0x0f, 0x28, 0xec, 0x96, 0xd5, 0x47, 0xbf, 0xee, 0x9a, 0xce, 0x80, 0x3a, 0xc0,
]);

/** @deprecated For new V2 deposits, use `buildSbtcDepositScriptV2`. */
export function buildSbtcDepositScript(opts: {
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

export function buildSbtcReclaimScript(opts: {
  /** Relative reclaim delay in Bitcoin blocks, an integer from 0 to 65_535. */
  reclaimLockTime: number;
  /** Reclaim public key (32-byte x-only Schnorr key). */
  reclaimPublicKey: string;
}) {
  if (!isValidReclaimLockTime(opts.reclaimLockTime)) {
    throw new RangeError('Reclaim lock time must be an integer between 0 and 65535 Bitcoin blocks');
  }

  return encodeReclaimScript(opts);
}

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

function _buildSbtcDepositTr_Opts(
  opts: {
    network: BitcoinNetwork;
    stacksAddress: string;
    signersPublicKey: string;
    maxSignerFee: number;
    reclaimLockTime: number;
    reclaimPublicKey: string;
  },
  buildReclaimScript = buildSbtcReclaimScript
) {
  const deposit = buildSbtcDepositScript(opts);
  const reclaim = buildReclaimScript(opts);

  return {
    depositScript: bytesToHex(deposit),
    reclaimScript: bytesToHex(reclaim),

    trOut: btc.p2tr(
      UNSPENDABLE_PUB,
      [{ script: deposit }, { script: reclaim }],
      opts.network,
      true // allow custom scripts
    ),
  };
}

// function _buildSbtcDepositTr_Raw(opts: {
//   network: BitcoinNetwork;
//   depositScript: string;
//   reclaimScript: string;
// }) {
//   return {
//     depositScript: opts.depositScript,
//     reclaimScript: opts.reclaimScript,

//     trOut: btc.p2tr(
//       UNSPENDABLE_PUB,
//       [{ script: hexToBytes(opts.depositScript) }, { script: hexToBytes(opts.reclaimScript) }],
//       opts.network,
//       true // allow custom scripts
//     ),
//   };
// }

/** @deprecated For new V2 deposits, use `buildSbtcDepositTrV2`. */
export function buildSbtcDepositTr(opts: // | {
//     network: BitcoinNetwork;
//     depositScript: string;
//     reclaimScript: string;
//   }
{
  network: BitcoinNetwork;
  stacksAddress: string;
  signersPublicKey: string;
  maxSignerFee: number;
  /** Relative reclaim delay in Bitcoin blocks, an integer from 0 to 65_535. */
  reclaimLockTime: number;
  /** Reclaim public key (32-byte x-only Schnorr key). */
  reclaimPublicKey: string;
}): {
  depositScript: string;
  reclaimScript: string;
  trOut: ReturnType<typeof btc.p2tr>;
} {
  // if ('depositScript' in opts) return _buildSbtcDepositTr_Raw(opts); // disable raw mode for now, since we need additional stuff anyway
  return _buildSbtcDepositTr_Opts(opts);
}

// todo: fix types to expose this
// export function buildSbtcReclaimInput(opts: {
//   network: BitcoinNetwork;
//   amountSats: number | bigint;
//   stacksAddress: string;
//   signersPublicKey: string;
//   maxSignerFee: number;
//   lockTime: number;
//   publicKey: string;

//   txid: string;
//   vout: number;
// }) {
//   const reclaimScript = buildSbtcReclaimScript(opts);

//   return {};
// }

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
  /** The signers public key (aggregated schnorr; needed to reconstruct the deposit tx) */
  signersPublicKey: string;
  /** The max signer fee (needed to reconstruct the deposit tx), defaults to 80_000 */
  maxSignerFee?: number;
  /**
   * Relative reclaim delay in Bitcoin blocks, an integer from 0 to 65_535 (default: 950).
   * Must match the delay used to create the original deposit. Deposits made with sbtc <=0.3.2
   * may use any unsigned 32-bit value.
   */
  reclaimLockTime?: number;
  /** Reclaim public key (32-byte x-only Schnorr key); must match the original deposit. */
  reclaimPublicKey: string;

  // disable raw mode for now, since we need additional stuff anyway
  // depositScript: string;
  // reclaimScript: string;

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
  const deposit = _buildSbtcDepositTr_Opts(
    { network, stacksAddress, signersPublicKey, maxSignerFee, reclaimLockTime, reclaimPublicKey },
    encodeReclaimScript
  );

  if (deposit.trOut.tapLeafScript?.length !== 2) throw new Error('Failed to build deposit taproot');

  const reclaimTapLeaf = deposit.trOut.tapLeafScript[1]; // const [reclaimMeta, reclaimBytes] = deposit.trOut.tapLeafScript[1];

  if (!reclaimTapLeaf[0] || !reclaimTapLeaf[1]) throw new Error('Failed to build reclaim taproot');

  tx.addInput({
    txid,
    index: vout,
    witnessUtxo: {
      script: deposit.trOut.script,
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

/** @deprecated For new V2 deposits, use `buildSbtcDepositAddressV2`. */
export function buildSbtcDepositAddress({
  network = MAINNET,
  stacksAddress,
  signersPublicKey,
  maxSignerFee = DEFAULT_MAX_SIGNER_FEE,
  reclaimLockTime = DEFAULT_RECLAIM_LOCK_TIME,
  reclaimPublicKey,
}: {
  network: BitcoinNetwork;
  stacksAddress: string;
  /** Aggregated (schnorr) public key of all signers */
  signersPublicKey: string;
  /** The max signer fee (needed to reconstruct the deposit tx), defaults to 80_000 */
  maxSignerFee?: number;
  /** Relative reclaim delay in Bitcoin blocks, an integer from 0 to 65_535 (default: 950). */
  reclaimLockTime?: number;
  /** Reclaim public key (32-byte x-only Schnorr key). */
  reclaimPublicKey: string;
}) {
  const tr = buildSbtcDepositTr({
    network,
    stacksAddress,
    signersPublicKey,
    maxSignerFee,
    reclaimLockTime,
    reclaimPublicKey,
  });
  if (!tr.trOut.address) throw new Error('Failed to create build taproot output');

  return {
    address: tr.trOut.address,
    ...tr,
  };
}

/** @deprecated For new V2 deposits, use `buildSbtcDepositTxV2`. */
export function buildSbtcDepositTx({
  network = MAINNET,
  amountSats,
  stacksAddress,
  signersPublicKey,
  maxSignerFee,
  reclaimLockTime,
  reclaimPublicKey,
}: {
  network: BitcoinNetwork;
  amountSats: number | bigint;
  stacksAddress: string;
  /** Aggregated (schnorr) public key of all signers */
  signersPublicKey: string;
  maxSignerFee: number;
  /** Relative reclaim delay in Bitcoin blocks, an integer from 0 to 65_535. */
  reclaimLockTime: number;
  /** Reclaim public key (32-byte x-only Schnorr key). */
  reclaimPublicKey: string;
}) {
  const deposit = buildSbtcDepositAddress({
    network,
    stacksAddress,
    signersPublicKey,
    maxSignerFee,
    reclaimLockTime,
    reclaimPublicKey,
  });

  const tx = new btc.Transaction();
  tx.addOutputAddress(deposit.address, BigInt(amountSats), network);

  return { transaction: tx, ...deposit };
}

/** @deprecated For new V2 deposits, use `buildSbtcDepositAddressV2` with wallet-managed funding. */
export async function sbtcDepositHelper({
  network = MAINNET,
  amountSats,
  stacksAddress,
  bitcoinChangeAddress,
  signersPublicKey,
  feeRate,
  utxos,
  utxoToSpendable = DEFAULT_UTXO_TO_SPENDABLE,
  paymentPublicKey,
  reclaimPublicKey,
  maxSignerFee = DEFAULT_MAX_SIGNER_FEE,
  reclaimLockTime = DEFAULT_RECLAIM_LOCK_TIME,
}: {
  /** Bitcoin network, defaults to REGTEST */
  network?: BitcoinNetwork;
  /** Signers public key (aggregated schnorr) */
  signersPublicKey: string;

  /** Bitcoin amount denominated in sats (* 10^8) */
  amountSats: number;
  /** The deposit recipient Stacks address */
  stacksAddress: string;
  /** Bitcoin change address */
  bitcoinChangeAddress: string;
  /** Reclaim public key (32-byte x-only Schnorr key). */
  reclaimPublicKey: string;
  /** Fee rate in sat/vbyte */
  feeRate: number;
  /** UTXOs to use for the transaction */
  utxos: UtxoWithTx[];

  /**
   * Tries to convert p2wpk and p2sh utxos to spendable inputs by default.
   * To extend, add your own function that takes a {@link UtxoToSpendableOpts}
   * and returns a {@link Spendable}.
   *
   * @example
   * ```ts
   * utxoToSpendable: [
   *   wpkh: myWpkhUtxoToSpendableFn,
   *   sh: myShUtxoToSpendableFn,
   *   // ...
   * ]
   * ```
   */
  utxoToSpendable?: Partial<SpendableByScriptTypes>;

  /** Optional maximum fee to pay for the deposit transaction, defaults to 80_000 */
  maxSignerFee?: number;
  /** Relative reclaim delay in Bitcoin blocks, an integer from 0 to 65_535 (default: 950). */
  reclaimLockTime?: number;

  /** Optional payment public key (currently only used for the default `utxoToSpendable.sh` implementation) */
  paymentPublicKey?: string;
}) {
  if (paymentPublicKey) {
    utxoToSpendable.sh = shUtxoToSpendable.bind(null, network, paymentPublicKey);
  }

  const txInfo = buildSbtcDepositTx({
    network,
    amountSats,
    stacksAddress,
    signersPublicKey,
    maxSignerFee,
    reclaimLockTime,
    reclaimPublicKey,
  });

  // We separate this part, since wallets could handle it themselves
  const pay = await paymentInfo({ tx: txInfo.transaction, feeRate, utxos, utxoToSpendable });
  for (const input of pay.inputs) txInfo.transaction.addInput(input);

  const changeAfterAdditionalOutput =
    pay.changeSats - BigInt(Math.ceil(VSIZE_INPUT_P2WPKH * feeRate));
  if (changeAfterAdditionalOutput > dustMinimum(VSIZE_INPUT_P2WPKH, feeRate)) {
    // Backwards compatibility: sbtc <=0.3.2 rejected pay-to-anchor
    const { type } = btc.Address(network).decode(bitcoinChangeAddress);
    if (type === 'p2a') throw new Error('Unknown witness program');
    txInfo.transaction.addOutputAddress(bitcoinChangeAddress, changeAfterAdditionalOutput, network);
  }

  return txInfo;
}
