import * as btc from '@scure/btc-signer';
import { sha256x2 } from '@scure/btc-signer/utils.js';
import { hexToBytes } from '@stacks/common';
import { Cl, contractPrincipalCVFromStandard } from '@stacks/transactions';
import * as P from 'micro-packed';
import { parseContractReference } from '../contract-reference';

const MAX_CONTRACT_NAME_LENGTH = 40;

/** @internal */
export function decodeV2Hex(value: string, label: string): Uint8Array {
  if (typeof value !== 'string' || !/^(?:[0-9a-f]{2})+$/i.test(value)) {
    throw new Error(`${label} must be non-empty even-length hexadecimal`);
  }
  return hexToBytes(value);
}

/** @internal */
export function depositMetadataV2(opts: { stacksAddress: string; maxSignerFee: number }) {
  if (!Number.isSafeInteger(opts.maxSignerFee) || opts.maxSignerFee < 0) {
    throw new Error('Maximum signer fee must be a non-negative safe integer');
  }
  const { standard, contractName } = parseContractReference(opts.stacksAddress);
  if (contractName && contractName.length > MAX_CONTRACT_NAME_LENGTH) {
    throw new Error(`Stacks principal contract name is over ${MAX_CONTRACT_NAME_LENGTH} bytes`);
  }
  const principal =
    contractName === undefined ? standard : contractPrincipalCVFromStandard(standard, contractName);
  return {
    recipient: Cl.serialize(principal),
    maxFee: opts.maxSignerFee,
  };
}

/** @internal */
export function depositCommitmentV2(metadata: { recipient: string; maxFee: number }): Uint8Array {
  return sha256x2(
    P.U64BE.encode(BigInt(metadata.maxFee)),
    decodeV2Hex(metadata.recipient, 'Recipient')
  );
}

/** @internal */
export function depositPrefixV2(metadata: { recipient: string; maxFee: number }): Uint8Array {
  return btc.Script.encode([
    'SIZE',
    btc.ScriptNum().encode(32n),
    'EQUALVERIFY',
    'SHA256',
    depositCommitmentV2(metadata),
    'EQUALVERIFY',
  ]);
}
