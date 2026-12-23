/** Reads delimited text into one string plus cell offsets.
 *
 * Nothing is converted here. A cell is a slice of the source, so every later
 * reading can be traced back to the characters that were in the file, and the
 * page can share the same two buffers with the worker without copying cells.
 */

export class TableError extends Error {}

const ESCAPED = 0x80000000;
const MAX_BYTES = 100 * 1024 * 1024;

export interface Buffers {
  text: string;
  /** Start offset of each cell, row by row, header first. The top bit marks a cell with "" inside. */
  starts: Uint32Array;
  ends: Uint32Array;
  cols: number;
}

export class Table {
  readonly buffers: Buffers;
  readonly headers: string[];
  readonly rows: number;
  readonly cols: number;

  constructor(buffers: Buffers) {
    this.buffers = buffers;
    this.cols = buffers.cols;
    this.rows = buffers.starts.length / buffers.cols - 1;
    this.headers = Array.from({ length: this.cols }, (_, col) => this.at(col));
  }

  /** The cell as written, with CSV quoting removed. Rows count from 0, header excluded. */
  raw(row: number, col: number): string {
    return this.at((row + 1) * this.cols + col);
  }

  private at(index: number): string {
    const { text, starts, ends } = this.buffers;
    const start = starts[index];
    if (start & ESCAPED) return text.slice(start & ~ESCAPED, ends[index]).replaceAll('""', '"');
    return text.slice(start, ends[index]);
  }
}

export function decode(bytes: Uint8Array): { text: string; encoding: string } {
  if (bytes.length > MAX_BYTES) throw new TableError("The file is over the 100 MB limit.");
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder("utf-16le").decode(bytes), encoding: "UTF-16" };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: new TextDecoder("utf-16be").decode(bytes), encoding: "UTF-16" };
  try {
    return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), encoding: "UTF-8" };
  } catch {
    return { text: new TextDecoder("windows-1252").decode(bytes), encoding: "Windows-1252" };
  }
}

/** The delimiter that splits the header into the most fields, outside quotes. */
function sniff(text: string): string {
  const counts = new Map([[",", 0], [";", 0], ["\t", 0], ["|", 0]]);
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') quoted = !quoted;
    else if (!quoted && char === "\n") {
      if ([...counts.values()].some((count) => count > 0)) break;
    } else if (!quoted && counts.has(char)) counts.set(char, counts.get(char)! + 1);
  }
  return [...counts].reduce((best, entry) => (entry[1] > best[1] ? entry : best))[0];
}

export function parseCsv(source: string): Table {
  const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  if (text.includes("\0")) throw new TableError("The file contains null bytes, so it isn't delimited text.");
  if (!text.trim()) throw new TableError("The file is empty.");
  const delimiter = sniff(text).charCodeAt(0);
  const QUOTE = 34, LF = 10, CR = 13;

  let starts = new Uint32Array(1024), ends = new Uint32Array(1024);
  let size = 0, cols = 0, at = 0, line = 1;
  const push = (start: number, end: number) => {
    if (size === starts.length) {
      const [a, b] = [new Uint32Array(size * 2), new Uint32Array(size * 2)];
      a.set(starts); b.set(ends);
      starts = a; ends = b;
    }
    starts[size] = start; ends[size++] = end;
  };

  while (at < text.length) {
    const first = size, recordLine = line;
    for (;;) {
      if (text.charCodeAt(at) === QUOTE) {
        const start = ++at;
        let escaped = 0;
        for (;;) {
          const close = text.indexOf('"', at);
          if (close < 0) throw new TableError(`The quote opened on line ${recordLine} is never closed.`);
          if (text.charCodeAt(close + 1) !== QUOTE) { at = close; break; }
          escaped = ESCAPED;
          at = close + 2;
        }
        for (let i = start; i < at; i++) if (text.charCodeAt(i) === LF) line++;
        push((start | escaped) >>> 0, at++);
        const next = text.charCodeAt(at);
        if (at < text.length && next !== delimiter && next !== LF && next !== CR) {
          throw new TableError(`Line ${line} has text after a closing quote.`);
        }
      } else {
        const start = at;
        for (; at < text.length; at++) {
          const char = text.charCodeAt(at);
          if (char === delimiter || char === LF || char === CR) break;
        }
        push(start, at);
      }
      if (at < text.length && text.charCodeAt(at) === delimiter) { at++; continue; }
      break;
    }
    if (text.charCodeAt(at) === CR) at++;
    if (text.charCodeAt(at) === LF) at++;
    line++;

    let width = size - first;
    if (width === 1 && text.slice(starts[first] & ~ESCAPED, ends[first]).trim() === "" && cols !== 1) { size = first; continue; }
    if (!cols) { cols = width; continue; }
    // Exports often leave empty fields hanging off the end of a row.
    while (width > cols && starts[size - 1] === ends[size - 1]) { size--; width--; }
    if (width !== cols) {
      throw new TableError(`Line ${recordLine} has ${width} ${width === 1 ? "field" : "fields"} and the header has ${cols}. ` +
        "Look for a missing separator or an unquoted comma.");
    }
  }
  if (size <= cols) throw new TableError("The file has a header and no rows.");
  return new Table({ text, starts: starts.slice(0, size), ends: ends.slice(0, size), cols });
}

/** A table from cells already split up, for callers that hold rows and not a file. */
export function tableFrom(columns: string[], rows: string[][]): Table {
  const size = (rows.length + 1) * columns.length;
  const starts = new Uint32Array(size), ends = new Uint32Array(size), parts: string[] = [];
  let at = 0, index = 0;
  for (const [position, record] of [columns, ...rows].entries()) {
    if (record.length !== columns.length) throw new TableError(`Row ${position} has ${record.length} cells and the header has ${columns.length}.`);
    for (const cell of record) {
      parts.push(cell);
      starts[index] = at;
      ends[index++] = at += cell.length;
    }
  }
  return new Table({ text: parts.join(""), starts, ends, cols: columns.length });
}

export function readTable(bytes: Uint8Array): Table {
  return parseCsv(decode(bytes).text);
}

/** One CSV field. Text that a spreadsheet would run as a formula gets a leading apostrophe. */
export function csvField(value: string): string {
  const formula = /^[\t\r\n]/.test(value) || (/^\s*[=+\-@]/.test(value) && !/^\s*[+-]?[\d.,]+%?\s*$/.test(value));
  const safe = formula ? "'" + value : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}
