import { Cl } from '@stacks/transactions';

export function parseContractReference(value: string) {
  // URL handling must not silently strip invisible characters from identifiers.
  if (typeof value !== 'string' || /[^\x21-\x7e]/.test(value)) {
    throw new Error('Expected a valid Stacks principal');
  }
  const [issuer, contractName, ...extra] = value.split('.');
  if (
    !/^(SP|SM|ST|SN)[0-9A-Z]+$/.test(issuer) ||
    extra.length !== 0 ||
    (contractName !== undefined && !/^[a-zA-Z][a-zA-Z0-9_-]{0,127}$/.test(contractName))
  ) {
    throw new Error('Expected a valid Stacks principal');
  }
  const standard = Cl.standardPrincipal(issuer);
  if (standard.value !== issuer) {
    throw new Error('Stacks issuer must use its exact canonical spelling');
  }
  return { issuer, contractName, standard };
}
