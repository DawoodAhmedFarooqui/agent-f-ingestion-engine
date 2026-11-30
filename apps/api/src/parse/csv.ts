export interface CsvRecord {
  /** 1-based physical line on which the record starts (line 1 is the header). */
  lineNumber: number;
  /** The record exactly as it appears in the file, without the line ending. Stored for lineage. */
  raw: string;
  fields: string[];
}

/**
 * Minimal CSV reader: one delimiter, double-quoted fields with "" escapes, LF or CRLF endings.
 * Blank lines are skipped but still counted, so line numbers always match the file.
 */
export function parseCsv(text: string, delimiter: string): CsvRecord[] {
  const records: CsvRecord[] = [];
  let fields: string[] = [];
  let field = "";
  let inQuotes = false;
  let line = 1;
  let recordLine = 1;
  let recordStart = 0;

  const endRecord = (end: number) => {
    fields.push(field);
    const raw = text.slice(recordStart, end).replace(/\r$/, "");
    if (!(fields.length === 1 && fields[0].trim() === "")) records.push({ lineNumber: recordLine, raw, fields });
    fields = [];
    field = "";
  };

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') {
        inQuotes = false;
      } else {
        if (c === "\n") line++;
        field += c;
      }
    } else if (c === '"' && field === "") {
      inQuotes = true;
    } else if (c === delimiter) {
      fields.push(field);
      field = "";
    } else if (c === "\n") {
      endRecord(i);
      line++;
      recordLine = line;
      recordStart = i + 1;
    } else if (c !== "\r" || text[i + 1] !== "\n") {
      field += c;
    }
  }
  if (inQuotes) throw new Error(`Unterminated quoted field starting on line ${recordLine}`);
  if (recordStart < text.length) endRecord(text.length);
  return records;
}
