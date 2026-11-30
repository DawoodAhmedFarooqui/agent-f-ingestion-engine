/**
 * Low-level parsers for the export's field formats. All money is returned as integer cents
 * and all rates as scaled integers, so no amount ever goes through floating-point arithmetic.
 * Every function returns null for input it does not accept; callers turn that into a row error.
 */

/** German amount with exactly two decimals: "1.234,56", "234,56", "-10.975,84", "-0,00". */
const GERMAN_AMOUNT = /^(-?)(\d{1,3}(?:\.\d{3})+|\d+),(\d{2})$/;
/** Plain decimal amount with exactly two decimals, as in the bank JSON: "4735.55", "-388.84". */
const PLAIN_AMOUNT = /^(-?)(\d+)\.(\d{2})$/;

function toCents(sign: string, intPart: string, frac: string): number | null {
  const cents = Number(intPart + frac);
  if (!Number.isSafeInteger(cents)) return null;
  return sign === "-" && cents !== 0 ? -cents : cents; // "-0,00" becomes 0, never -0
}

export function parseGermanAmount(s: string): number | null {
  const m = GERMAN_AMOUNT.exec(s);
  return m ? toCents(m[1], m[2].replaceAll(".", ""), m[3]) : null;
}

export function parsePlainAmount(s: string): number | null {
  const m = PLAIN_AMOUNT.exec(s);
  return m ? toCents(m[1], m[2], m[3]) : null;
}

/** Positive decimal like "1.0889" as an integer scaled by 10^scale (1.0889, 6 -> 1088900). */
export function parseScaledDecimal(s: string, scale: number): number | null {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) return null;
  const frac = m[2] ?? "";
  if (frac.length > scale) return null;
  const value = Number(m[1] + frac.padEnd(scale, "0"));
  return Number.isSafeInteger(value) ? value : null;
}

export type DateFormat = "DE" | "ISO";

/** Accepts "17.03.2026" (DE) or "2026-03-17" (ISO); returns ISO date and the format seen. */
export function parseDate(s: string): { iso: string; format: DateFormat } | null {
  let y: string, mo: string, d: string, format: DateFormat;
  const de = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(s);
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (de) {
    [d, mo, y, format] = [de[1], de[2], de[3], "DE"];
  } else if (iso) {
    [y, mo, d, format] = [iso[1], iso[2], iso[3], "ISO"];
  } else {
    return null;
  }
  const date = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
  // Reject impossible dates such as 31.02.2026 (Date would silently roll them over).
  if (date.getUTCFullYear() !== Number(y) || date.getUTCMonth() !== Number(mo) - 1 || date.getUTCDate() !== Number(d)) {
    return null;
  }
  return { iso: `${y}-${mo}-${d}`, format };
}

export type TextEncoding = "utf-8" | "windows-1252";

/**
 * Decodes a file: strict UTF-8 first, otherwise Windows-1252 (the old system wrote partners.csv
 * that way: "ü" is the single byte 0xFC). A leading byte-order mark is removed.
 */
export function decodeExportFile(bytes: Uint8Array): { text: string; encoding: TextEncoding } {
  let text: string;
  let encoding: TextEncoding;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    encoding = "utf-8";
  } catch {
    text = new TextDecoder("windows-1252").decode(bytes);
    encoding = "windows-1252";
  }
  return { text: text.startsWith("﻿") ? text.slice(1) : text, encoding };
}
