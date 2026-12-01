import type { StgPartner } from "../generated/prisma/client.js";
import { type Finding, rowKey, type Staged, where } from "./types.js";
import { groupVersions, isLater, sameFileRepeats } from "./versions.js";

const partnerContent = (p: StgPartner) => [
  p.name, p.type, p.country, p.vatId, p.iban, p.email, p.contactPerson, p.city, p.createdDate,
];

/** Plausibility only: country prefix + 8-12 letters/digits. Not an official per-country check (no VIES). */
const VAT_ID_SHAPE = /^[A-Z]{2}[0-9A-Z]{8,12}$/;
/** Plausibility only: country, 2 check digits, 11-30 alphanumerics. Checksums are not verified (D-015/O-10). */
const IBAN_SHAPE = /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/;

export function resolvePartners(rows: readonly Staged<StgPartner>[]): {
  partners: Map<string, Staged<StgPartner>>;
  findings: Finding[];
} {
  const findings: Finding[] = [];
  const partners = new Map<string, Staged<StgPartner>>();

  for (const group of groupVersions(rows, (p) => p.partnerNo, partnerContent)) {
    for (const v of group.versions) {
      const repeats = sameFileRepeats(v);
      if (repeats.length) {
        findings.push({
          ruleId: "PARTNER_DUPLICATE_ROW", severity: "info", entityType: "partner", entityKey: group.key,
          message: `${group.key} appears ${repeats.length + 1} times with identical content in ${v.first.ref.fileName}; counted once.`,
          details: { rows: v.rows.map((r) => where(r.ref)) }, refs: v.rows.map((r) => r.ref), fingerprintParts: [rowKey(v.first.ref)],
        });
      }
    }
    // Master data from a later export replaces earlier data for the same partner number.
    const latest = group.versions.reduce((a, b) => (isLater(b.last.ref, a.last.ref) ? b : a));
    partners.set(group.key, latest.last);
    if (group.versions.length > 1) {
      findings.push({
        ruleId: "PARTNER_CHANGED", severity: "warning", entityType: "partner", entityKey: group.key,
        message: `${group.key} has ${group.versions.length} different versions; the latest (${where(latest.last.ref)}) is used.`,
        details: { versions: group.versions.map((v) => where(v.last.ref)), used: where(latest.last.ref) },
        refs: group.versions.map((v) => v.last.ref), fingerprintParts: [rowKey(latest.last.ref)],
      });
    }
  }

  for (const [no, { value: p, ref }] of partners) {
    if (p.nameWasTrimmed) {
      findings.push({
        ruleId: "PARTNER_NAME_WHITESPACE", severity: "info", entityType: "partner", entityKey: no,
        message: `${no}: leading/trailing spaces removed from the name "${p.name}".`,
        details: {}, refs: [ref], fingerprintParts: [],
      });
    }
    if (!p.country) {
      findings.push({
        ruleId: "PARTNER_COUNTRY_MISSING", severity: "warning", entityType: "partner", entityKey: no,
        message: `${no} (${p.name}) has no country. VAT treatment of its invoices cannot be checked. ` +
          `Hints from the export: VAT id prefix ${p.vatId?.slice(0, 2) ?? "none"}, IBAN prefix ${p.iban?.slice(0, 2) ?? "none"}.`,
        details: { vatIdPrefix: p.vatId?.slice(0, 2) ?? null, ibanPrefix: p.iban?.slice(0, 2) ?? null }, refs: [ref], fingerprintParts: [],
      });
    }
    const vatOk = p.vatId !== null && VAT_ID_SHAPE.test(p.vatId) && (!p.country || p.vatId.startsWith(p.country));
    if (!vatOk) {
      findings.push({
        ruleId: "PARTNER_VAT_ID_IMPLAUSIBLE", severity: "warning", entityType: "partner", entityKey: no,
        message: `${no} (${p.name}): VAT id "${p.vatId ?? ""}" is missing or does not look like a ${p.country ?? ""} VAT id.`,
        details: { vatId: p.vatId, country: p.country }, refs: [ref], fingerprintParts: [p.vatId ?? "null"],
      });
    }
    if (p.iban !== null && !IBAN_SHAPE.test(p.iban)) {
      findings.push({
        ruleId: "PARTNER_IBAN_IMPLAUSIBLE", severity: "warning", entityType: "partner", entityKey: no,
        message: `${no} (${p.name}): IBAN "${p.iban}" does not have the shape of an IBAN.`,
        details: { iban: p.iban }, refs: [ref], fingerprintParts: [p.iban],
      });
    }
  }

  findings.push(...possibleDuplicates(partners));
  return { partners, findings };
}

/** Different partner numbers sharing a VAT id or IBAN. Reported for a decision; never merged automatically. */
function possibleDuplicates(partners: Map<string, Staged<StgPartner>>): Finding[] {
  const byIdentity = new Map<string, Set<string>>();
  for (const [no, { value: p }] of partners) {
    for (const [field, value] of [["vatId", p.vatId], ["iban", p.iban]] as const) {
      if (!value || (field === "vatId" && !VAT_ID_SHAPE.test(value))) continue;
      const k = `${field}=${value}`;
      byIdentity.set(k, (byIdentity.get(k) ?? new Set()).add(no));
    }
  }
  // Merge identity groups that share partners, so K00004/K00161 sharing VAT id AND IBAN is one finding.
  const clusters = new Map<string, { members: Set<string>; shared: Set<string> }>();
  for (const [identity, members] of byIdentity) {
    if (members.size < 2) continue;
    const key = [...members].sort().join("+");
    const c = clusters.get(key) ?? { members, shared: new Set<string>() };
    c.shared.add(identity.split("=")[0]);
    clusters.set(key, c);
  }
  return [...clusters].map(([key, c]) => {
    const members = [...c.members].sort();
    const rows = members.map((m) => partners.get(m)!);
    return {
      ruleId: "PARTNER_POSSIBLE_DUPLICATE", severity: "warning", entityType: "partner", entityKey: key,
      message: `${members.join(" and ")} share ${[...c.shared].sort().join(" and ")} (${rows.map((r) => `"${r.value.name}"`).join(", ")}). ` +
        `They may be the same company; merging is a decision for the finance lead.`,
      details: { partners: members, sharedFields: [...c.shared].sort() }, refs: rows.map((r) => r.ref), fingerprintParts: [],
    };
  });
}
