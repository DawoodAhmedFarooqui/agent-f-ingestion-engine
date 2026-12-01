/** O-5 currency conversion, in integer arithmetic. Rates are units of currency per 1 EUR, scaled by 10^6. */
import type { StgFxRate } from "../generated/prisma/client.js";
import type { Staged } from "../validation/types.js";

const SCALE = 1_000_000n;

/** The rate published on `date`, or else the last earlier one (never a later one). Null if none exists. */
export function rateOn(sortedRates: readonly Staged<StgFxRate>[] | undefined, date: Date): Staged<StgFxRate> | null {
  let found: Staged<StgFxRate> | null = null;
  for (const r of sortedRates ?? []) {
    if (r.value.date.getTime() > date.getTime()) break;
    found = r;
  }
  return found;
}

/** Foreign-currency cents to EUR cents: amount / rate, rounded half away from zero to the cent. */
export function toEurCents(cents: bigint, ratePerEurScaled: bigint): bigint {
  if (ratePerEurScaled <= 0n) throw new Error("exchange rate must be positive");
  const abs = cents < 0n ? -cents : cents;
  const eur = (abs * SCALE * 2n + ratePerEurScaled) / (2n * ratePerEurScaled);
  return cents < 0n ? -eur : eur;
}

export function formatRate(ratePerEurScaled: bigint): string {
  const s = ratePerEurScaled.toString().padStart(7, "0");
  return `${s.slice(0, -6)}.${s.slice(-6)}`.replace(/0+$/, "").replace(/\.$/, "");
}
