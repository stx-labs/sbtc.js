import { HDKey } from '@scure/bip32';
import * as btc from '@scure/btc-signer';
import { PubT, equalBytes, sha256, validatePubkey } from '@scure/btc-signer/utils.js';
import { bytesToHex, hexToBytes } from '@stacks/common';
import { AddressVersion } from '@stacks/transactions';
import { c32addressDecode } from 'c32check';
import * as P from 'micro-packed';
import { BitcoinNetwork, MAINNET } from '../constants';
import { unique } from '../internal/array';
import { DEFAULT_MAX_SIGNER_FEE, DEFAULT_RECLAIM_LOCK_TIME } from './deposit';
import { decodeV2Hex, depositMetadataV2, depositPrefixV2 } from '../internal/deposit-v2-data';
import { isValidReclaimLockTime } from '../internal/reclaim';

const V2_UNSPENDABLE_PUB = '4a30b2e461b280c0b13a03799096ab1256589153fc4b9c8cead16dc0b6420697';
const SIGNER_CHAIN_CODE_DOMAIN = new TextEncoder().encode('sbtc/signer/chain-code/v1');
const SCHNORR_SIGNATURE_SIZE = 64;
// The signers skip deposits that can be reclaimed within 3 blocks.
const MIN_LOCK_TIME = 4;

export interface SbtcDepositScriptV2Options {
  stacksAddress: string;
  maxSignerFee: number;
  /** Compressed registry identity keys; Bitcoin signing keys are derived internally. */
  signerIdentityKeys: readonly string[];
  signaturesRequired: number;
}

export interface SbtcDepositTrV2Options extends SbtcDepositScriptV2Options {
  network: BitcoinNetwork;
  /** Relative reclaim delay in Bitcoin blocks, an integer from 4 to 65_535. */
  reclaimLockTime: number;
  /** Reclaim public key (32-byte x-only Schnorr key). */
  reclaimPublicKey: string;
}

export interface SbtcDepositAddressV2Options extends Omit<
  SbtcDepositScriptV2Options,
  'maxSignerFee'
> {
  network?: BitcoinNetwork;
  maxSignerFee?: number;
  /** Relative reclaim delay in Bitcoin blocks, an integer from 4 to 65_535 (default: 950). */
  reclaimLockTime?: number;
  /** Reclaim public key (32-byte x-only Schnorr key). */
  reclaimPublicKey: string;
}

export interface SbtcDepositTxV2Options extends SbtcDepositAddressV2Options {
  amountSats: number | bigint;
}

export interface SbtcReclaimTxV2Options {
  network?: BitcoinNetwork;
  amountSats: number | bigint;
  bitcoinAddress: string;
  /** The original deposit leaf, not one rebuilt from the current registry signer set. */
  depositScript: string;
  /** The original reclaim leaf returned by the V2 deposit builders, or its `OP_DROP` form. */
  reclaimScript: string;
  txid: string;
  vout?: number;
  /** Sats/vbyte, assuming a 64-byte SIGHASH_DEFAULT signature. */
  feeRate: number;
}

export function buildSbtcDepositScriptV2(opts: SbtcDepositScriptV2Options): Uint8Array {
  const signingKeys = unique(opts.signerIdentityKeys.map(deriveSigningKey)).sort();
  if (signingKeys.length > 16) throw new Error('V2 deposits allow at most 16 signing keys');
  if (
    !Number.isInteger(opts.signaturesRequired) ||
    opts.signaturesRequired < 1 ||
    opts.signaturesRequired > signingKeys.length
  ) {
    throw new Error('Signature threshold must be between 1 and the distinct signer count');
  }
  const metadata = depositMetadataV2(opts);
  const multisig = btc.p2tr_ms(opts.signaturesRequired, signingKeys.map(hexToBytes));
  return P.utils.concatBytes(depositPrefixV2(metadata), multisig.script);
}

function deriveSigningKey(key: string): string {
  if (!/^(02|03)[0-9a-f]{64}$/i.test(key)) {
    throw new Error('Signer identity keys must be compressed public keys');
  }
  const publicKey = validatePubkey(hexToBytes(key), PubT.ecdsa);
  const chainCode = sha256(P.utils.concatBytes(SIGNER_CHAIN_CODE_DOMAIN, publicKey));
  const derived = new HDKey({ publicKey, chainCode }).deriveChild(0).deriveChild(0).publicKey;
  if (!derived) throw new Error('Failed to derive signer Bitcoin key');
  return bytesToHex(derived.slice(1));
}

/** @internal */
function encodeReclaimScriptV2(lockTime: number, publicKey: Uint8Array, opcode: 'VERIFY' | 'DROP') {
  return btc.Script.encode([lockTime, 'CHECKSEQUENCEVERIFY', opcode, publicKey, 'CHECKSIG']);
}

export function buildSbtcDepositTrV2(opts: SbtcDepositTrV2Options) {
  if (!isValidReclaimLockTime(opts.reclaimLockTime) || opts.reclaimLockTime < MIN_LOCK_TIME) {
    throw new Error(`Reclaim lock time must be between ${MIN_LOCK_TIME} and 65535 blocks`);
  }
  if (typeof opts.reclaimPublicKey !== 'string' || !/^[0-9a-f]{64}$/i.test(opts.reclaimPublicKey)) {
    throw new Error('Reclaim public key must be exactly 64 hexadecimal characters');
  }
  const reclaimPublicKey = validatePubkey(hexToBytes(opts.reclaimPublicKey), PubT.schnorr);
  const deposit = buildSbtcDepositScriptV2(opts);
  const [recipientVersion] = c32addressDecode(opts.stacksAddress.split('.')[0]);
  const recipientIsMainnet =
    recipientVersion === AddressVersion.MainnetSingleSig ||
    recipientVersion === AddressVersion.MainnetMultiSig;
  if (recipientIsMainnet !== (opts.network.bech32 === MAINNET.bech32)) {
    throw new Error('Recipient network does not match Bitcoin network');
  }
  // Miniscript: and_v(v:older(reclaimLockTime),pk(reclaimPublicKey))
  const reclaim = encodeReclaimScriptV2(opts.reclaimLockTime, reclaimPublicKey, 'VERIFY');
  return {
    stacksAddress: opts.stacksAddress,
    maxSignerFee: opts.maxSignerFee,
    depositScript: bytesToHex(deposit),
    reclaimScript: bytesToHex(reclaim),
    trOut: btc.p2tr(
      V2_UNSPENDABLE_PUB,
      [{ script: deposit }, { script: reclaim }],
      opts.network,
      true
    ),
  };
}

export function buildSbtcDepositAddressV2({
  network = MAINNET,
  maxSignerFee = DEFAULT_MAX_SIGNER_FEE,
  reclaimLockTime = DEFAULT_RECLAIM_LOCK_TIME,
  ...opts
}: SbtcDepositAddressV2Options) {
  const deposit = buildSbtcDepositTrV2({ ...opts, network, maxSignerFee, reclaimLockTime });
  if (!deposit.trOut.address) throw new Error('Failed to build V2 deposit address');
  return { ...deposit, address: deposit.trOut.address };
}

export function buildSbtcDepositTxV2(opts: SbtcDepositTxV2Options) {
  const amount = satoshiAmount(opts.amountSats);
  const deposit = buildSbtcDepositAddressV2(opts);
  const transaction = new btc.Transaction();
  transaction.addOutputAddress(deposit.address, amount, opts.network ?? MAINNET);
  return { transaction, ...deposit };
}

export function buildSbtcReclaimTxV2({
  network = MAINNET,
  amountSats,
  bitcoinAddress,
  depositScript,
  reclaimScript,
  txid,
  vout = 0,
  feeRate,
}: SbtcReclaimTxV2Options) {
  const amount = satoshiAmount(amountSats);
  if (!Number.isFinite(feeRate) || feeRate < 0) {
    throw new Error('Fee rate must be a non-negative finite number');
  }
  const deposit = decodeV2Hex(depositScript, 'Deposit script');
  if (deposit[0] !== btc.OP.SIZE) throw new Error('Expected an original V2 deposit script');
  const reclaim = decodeV2Hex(reclaimScript, 'Reclaim script');
  const [lockTime, csv, opcode, publicKey, checkSig, ...extra] = btc.Script.decode(reclaim);
  if (
    csv !== 'CHECKSEQUENCEVERIFY' ||
    (opcode !== 'VERIFY' && opcode !== 'DROP') ||
    !(publicKey instanceof Uint8Array) ||
    checkSig !== 'CHECKSIG' ||
    extra.length !== 0
  ) {
    throw new Error('Expected the original standard reclaim script');
  }
  validatePubkey(publicKey, PubT.schnorr);
  const sequence =
    typeof lockTime === 'number'
      ? lockTime
      : lockTime instanceof Uint8Array
        ? Number(btc.ScriptNum().decode(lockTime))
        : NaN;
  if (!isValidReclaimLockTime(sequence)) {
    throw new Error('Reclaim lock time must be between 0 and 65535 blocks');
  }
  if (!equalBytes(reclaim, encodeReclaimScriptV2(sequence, publicKey, opcode))) {
    throw new Error('Expected the original standard reclaim script');
  }
  const trOut = btc.p2tr(
    V2_UNSPENDABLE_PUB,
    [{ script: deposit }, { script: reclaim }],
    network,
    true
  );
  const reclaimTapLeaf = trOut.tapLeafScript![1];
  const tx = new btc.Transaction({ allowUnknownInputs: true, allowUnknownOutputs: true });
  tx.addInput({
    txid,
    index: vout,
    witnessUtxo: { script: trOut.script, amount },
    sequence,
    tapLeafScript: [reclaimTapLeaf],
  });
  const { type } = btc.Address(network).decode(bitcoinAddress);
  if (type === 'p2a') throw new Error('Pay-to-anchor is not a wallet reclaim destination');
  tx.addOutputAddress(bitcoinAddress, amount, network);

  const estimate = tx.clone();
  estimate.updateInput(0, {
    finalScriptWitness: [
      new Uint8Array(SCHNORR_SIGNATURE_SIZE), // SIGHASH_DEFAULT: no sighash byte.
      reclaim,
      btc.TaprootControlBlock.encode(reclaimTapLeaf[0]),
    ],
  });
  const fee = BigInt(Math.ceil(estimate.vsize * feeRate));
  if (fee > amount) throw new Error('Fee is higher than reclaim amount');
  tx.updateOutput(0, { amount: amount - fee });
  return tx;
}

function satoshiAmount(value: number | bigint): bigint {
  if (typeof value !== 'bigint' && (typeof value !== 'number' || !Number.isSafeInteger(value))) {
    throw new Error('Satoshi amount must be a safe integer or bigint');
  }
  const amount = BigInt(value);
  if (amount < 0n || amount > 2_100_000_000_000_000n) {
    throw new Error('Satoshi amount is outside Bitcoin monetary range');
  }
  return amount;
}
