import type { RowRef, Staged } from "./types.js";

/** All rows that share one business content (e.g. the same invoice, written identically). */
export interface Version<T> {
  content: string;
  rows: Staged<T>[];
  /** First and last row with this content, in load order. */
  first: Staged<T>;
  last: Staged<T>;
}

export interface VersionGroup<T> {
  key: string;
  /** Distinct contents, ordered by first appearance. */
  versions: Version<T>[];
}

/**
 * Groups rows by business key and, within a key, by content. Rows with the same content are the
 * same record written twice; different contents under one key are competing versions.
 */
export function groupVersions<T>(
  rows: readonly Staged<T>[],
  keyOf: (v: T) => string,
  contentOf: (v: T) => unknown[],
): VersionGroup<T>[] {
  const groups = new Map<string, Map<string, Staged<T>[]>>();
  for (const row of rows) {
    const key = keyOf(row.value);
    const content = JSON.stringify(contentOf(row.value), (_k, v) =>
      typeof v === "bigint" ? v.toString() : v instanceof Date ? v.toISOString().slice(0, 10) : v,
    );
    const byContent = groups.get(key) ?? new Map<string, Staged<T>[]>();
    groups.set(key, byContent);
    byContent.set(content, [...(byContent.get(content) ?? []), row]);
  }
  return [...groups].map(([key, byContent]) => ({
    key,
    versions: [...byContent].map(([content, rs]) => ({ content, rows: rs, first: rs[0], last: rs[rs.length - 1] })),
  }));
}

/** Rows that repeat an earlier row of the same content *in the same file* (a real data defect). */
export function sameFileRepeats<T>(version: Version<T>): RowRef[] {
  const seen = new Set<bigint>();
  const repeats: RowRef[] = [];
  for (const r of version.rows) {
    if (seen.has(r.ref.sourceFileId)) repeats.push(r.ref);
    seen.add(r.ref.sourceFileId);
  }
  return repeats;
}

/** Load order: later file wins, then later row. */
export function isLater(a: RowRef, b: RowRef): boolean {
  return a.sourceFileId !== b.sourceFileId ? a.sourceFileId > b.sourceFileId : a.rowNumber > b.rowNumber;
}
