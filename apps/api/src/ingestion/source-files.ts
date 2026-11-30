/**
 * Finds the export files to load, works out what each one is from its name, and reads and hashes
 * them. Pure file-system work: nothing here touches the database, so a bad argument is refused
 * before an import run is even created.
 */
import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

export type FileKind = "chart_of_accounts" | "partners" | "fx_rates" | "invoices" | "bank_transactions";

/** Load order: reference data first, then invoices, then payments. */
export const KIND_ORDER: readonly FileKind[] = ["chart_of_accounts", "partners", "fx_rates", "invoices", "bank_transactions"];

const KIND_BY_NAME: readonly [RegExp, FileKind][] = [
  [/^chart_of_accounts.*\.csv$/i, "chart_of_accounts"],
  [/^partners.*\.csv$/i, "partners"],
  [/^fx_rates.*\.csv$/i, "fx_rates"],
  [/^invoices.*\.csv$/i, "invoices"],
  [/^bank_transactions.*\.json$/i, "bank_transactions"],
];

export function kindOfFile(fileName: string): FileKind | null {
  return KIND_BY_NAME.find(([re]) => re.test(fileName))?.[1] ?? null;
}

export interface InputFile {
  path: string;
  fileName: string;
  kind: FileKind;
  bytes: Buffer;
  sha256: string;
}

/** A problem with the command-line input itself (missing or unrecognised file). */
export class InputError extends Error {}

/**
 * Expands the given paths (files or directories) into export files in a fixed, reproducible order:
 * by kind (KIND_ORDER), then by file name, so "invoices.csv" loads before "invoices_delta_...".
 * In a directory, files that are not export files (such as README.md) are ignored; a file named
 * explicitly must be recognised, or the whole input is refused.
 */
export async function resolveInputFiles(paths: readonly string[], baseDir: string): Promise<InputFile[]> {
  if (paths.length === 0) throw new InputError("no files given");
  const found = new Map<string, { path: string; fileName: string; kind: FileKind }>();

  for (const given of paths) {
    const abs = path.resolve(baseDir, given);
    const info = await stat(abs).catch(() => null);
    if (!info) throw new InputError(`${given}: no such file or directory`);
    if (info.isDirectory()) {
      for (const name of await readdir(abs)) {
        const kind = kindOfFile(name);
        if (kind) found.set(path.join(abs, name), { path: path.join(abs, name), fileName: name, kind });
      }
    } else {
      const fileName = path.basename(abs);
      const kind = kindOfFile(fileName);
      if (!kind) {
        throw new InputError(
          `${given}: not a recognised export file (expected partners*.csv, invoices*.csv, bank_transactions*.json, fx_rates*.csv or chart_of_accounts*.csv)`,
        );
      }
      found.set(abs, { path: abs, fileName, kind });
    }
  }
  if (found.size === 0) throw new InputError("no export files found in the given paths");

  const ordered = [...found.values()].sort(
    (a, b) =>
      KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) ||
      (a.fileName < b.fileName ? -1 : a.fileName > b.fileName ? 1 : 0) ||
      (a.path < b.path ? -1 : 1),
  );
  return Promise.all(
    ordered.map(async (f) => {
      const bytes = await readFile(f.path);
      return { ...f, bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
    }),
  );
}
