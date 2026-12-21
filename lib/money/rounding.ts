export type RoundingMode =
  | "half_even" // Banker's rounding: round towards nearest even number on tie
  | "half_up"   // Round half towards +infinity
  | "half_down" // Round half towards -infinity
  | "floor"     // Round towards -infinity
  | "ceil"      // Round towards +infinity
  | "truncate"; // Round towards zero

/**
 * Performs integer division with explicit rounding modes.
 */
export function divideBigInt(
  numerator: bigint,
  denominator: bigint,
  mode: RoundingMode = "half_even",
): bigint {
  if (denominator === 0n) {
    throw new RangeError("Division by zero in Money arithmetic.");
  }

  // Handle signs
  const sameSign = (numerator >= 0n && denominator > 0n) || (numerator <= 0n && denominator < 0n);
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;

  const quotient = n / d;
  const remainder = n % d;

  if (remainder === 0n) {
    return sameSign ? quotient : -quotient;
  }

  let roundUp = false;
  const doubleRemainder = remainder * 2n;

  switch (mode) {
    case "truncate":
      roundUp = false;
      break;
    case "floor":
      roundUp = !sameSign;
      break;
    case "ceil":
      roundUp = sameSign;
      break;
    case "half_up":
      if (sameSign) {
        roundUp = doubleRemainder >= d;
      } else {
        roundUp = doubleRemainder > d;
      }
      break;
    case "half_down":
      if (sameSign) {
        roundUp = doubleRemainder > d;
      } else {
        roundUp = doubleRemainder >= d;
      }
      break;
    case "half_even":
    default:
      if (doubleRemainder > d) {
        roundUp = true;
      } else if (doubleRemainder === d) {
        // Tie breaker: round to even quotient
        roundUp = quotient % 2n !== 0n;
      } else {
        roundUp = false;
      }
      break;
  }

  const finalMagnitude = roundUp ? quotient + 1n : quotient;
  return sameSign ? finalMagnitude : -finalMagnitude;
}
