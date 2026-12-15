/** @internal */
export function isValidReclaimLockTime(value: number): boolean {
  // Only plain block delays, without CSV flags or ignored high bits.
  return Number.isInteger(value) && value >= 0 && value <= 65_535;
}
