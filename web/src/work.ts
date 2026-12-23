/** The engine calls behind the page. The worker runs them live and the build runs them once for the first screen. */

import { ask, columnName, exact, sum, VALUE, type Sheet } from "../../engine/index.ts";
import { forPage, type Measure, type PageAnswer, type TableInfo } from "./protocol.ts";

const SAMPLE = 400;

export function describeTable(sheet: Sheet): TableInfo {
  const { table } = sheet, rows = Array.from({ length: Math.min(table.rows, SAMPLE) }, (_, i) => Math.floor((i * table.rows) / Math.min(table.rows, SAMPLE)));
  return {
    rows: table.rows, summaries: [...sheet.summaries.skips.keys()],
    columns: sheet.columns.map((column) => {
      const { index, name, type, year, code, numbers } = column;
      let width = 0, places = 0;
      for (const row of rows) {
        const text = table.raw(row, index);
        width = Math.max(width, text.length);
        if (type === "number") places = Math.max(places, pointAt(text));
      }
      return { name, say: columnName(sheet, index), type, adds: type === "number" && !year && !code && !numbers!.ordinal, places, width };
    }),
  };
}

/** Digits after the decimal point, or 0. */
export const pointAt = (text: string) => { const m = /\d\.(\d+)\D*$/.exec(text); return m ? m[1].length : 0; };

export const answerForPage = (sheet: Sheet, question: string): PageAnswer => forPage(ask(sheet, question));

/** What a dragged stretch of cells adds up to. */
export function measure(sheet: Sheet, col: number, from: number, to: number): Measure | null {
  const { numbers } = sheet.columns[col];
  if (!numbers || numbers.mixedUnits || numbers.conflict) return null;
  const rows: number[] = [];
  for (let row = from; row <= to; row++) if (numbers.states[row] === VALUE) rows.push(row);
  if (!rows.length) return null;
  const { total, count } = sum(numbers, rows);
  return {
    sum: exact.show(total).text, mean: exact.show(exact.divide(total, exact.ratio(BigInt(count)))).text, count,
    summaries: rows.filter((row) => ["total", "average"].includes(sheet.summaries.skips.get(row)?.kind ?? "")),
  };
}
