/** A table with everything the parser and the calculations need to know about it. */

import { readColumns, type Column } from "./columns.ts";
import type { Table } from "./csv.ts";
import { findSummaries, type Summaries } from "./totals.ts";

/** Lower-case words with accents, punctuation and thousands commas removed. */
export function words(text: string): string[] {
  const clean = text.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase();
  return (clean.match(/\d+(?:[.,]\d+)*|[\p{L}\p{N}]+/gu) ?? []).map((word) => word.replace(/,(?=\d{3}(\D|$))/g, ""));
}

/** One spelling per cell text, so "Côte d'Ivoire " and "cote d ivoire" compare equal. */
export const keyOf = (text: string) => words(text).join(" ") || text.trim().toLowerCase();

/** Singular and plural compare equal: nations, nation. */
export function stem(word: string): string {
  if (word.length < 4 || /\d/.test(word)) return word;
  if (word.endsWith("ies")) return word.slice(0, -3) + "y";
  if (/(ch|sh|x|ss|z)es$/.test(word)) return word.slice(0, -2);
  return word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
}

export interface Alias { col: number; full: boolean }
export interface ValueRef {
  col: number; key: string; text: string; full: boolean;
  /** Only a total row holds this text, so it names a row that is normally left out. */
  summary: boolean;
}

const MAX_INDEXED = 20000;
/** Title words that would change a question, so a title never excuses them. */
const NARROWING = new Set(("total average mean median most least highest lowest largest smallest first last latest earliest top best worst not no without "
  + "except by per each more less fewer than over under above below before after since until between and or").split(" "));
const outer = (text: string) => text.replace(/\s*[([][^()[\]]*[)\]]\s*/g, " ").trim();

export class Sheet {
  readonly table: Table;
  readonly columns: Column[];
  readonly summaries: Summaries;
  /** Stemmed header words to the columns they can mean. */
  readonly aliases = new Map<string, Alias[]>();
  /** Headers written as one word, such as QUANTITYORDERED, by their letters. */
  readonly joined = new Map<string, number>();
  readonly longestAlias: number;
  private values: Map<string, ValueRef[]> | null = null;
  longestValue = 0;
  /** Words in the table's title describe every row, so a question may repeat them without narrowing anything. */
  readonly title: Set<string>;

  constructor(table: Table, title = "") {
    this.table = table;
    this.title = new Set(words(title).filter((word) => !NARROWING.has(word)).map(stem));
    this.columns = readColumns(table);
    this.summaries = findSummaries(table, this.columns);
    let longest = 0;
    for (const { index, name } of this.columns) {
      if (/^[\p{L}\p{N}]{7,}$/u.test(name.trim())) {
        this.joined.set(name.trim().toLowerCase(), index);
        longest = Math.max(longest, 4);
      }
      const full = words(name).map(stem);
      const short = [outer(name), name.replace(/^\W*(?:number|no\.?|amount|total number|#)\s+of\s+/i, ""), name.replace(/(?<=.{3})\s?(?:number|id|code)$/i, ""), name.replace(/\s(?:US\$|USD|EUR|GBP|km\/h|mph)$/, "")];
      for (const [position, form] of [full, ...short.map((text) => words(text).map(stem))].entries()) {
        const key = form.join(" ");
        if (!key) continue;
        longest = Math.max(longest, form.length);
        const known = this.aliases.get(key) ?? [];
        if (!known.some((alias) => alias.col === index)) this.aliases.set(key, [...known, { col: index, full: position === 0 }]);
      }
    }
    // Medal tables: "gold medals" means the Gold column, and "medals" the Total column.
    const medal = (name: string) => this.aliases.get(name)?.find((alias) => alias.full);
    if (medal("gold") && medal("silver") && medal("bronze")) {
      for (const name of ["gold", "silver", "bronze"]) if (!this.aliases.has(`${name} medal`)) this.aliases.set(`${name} medal`, [medal(name)!]);
      if (medal("total")) for (const name of ["medal", "total medal"]) if (!this.aliases.has(name)) this.aliases.set(name, [medal("total")!]);
      longest = Math.max(longest, 2);
    }
    this.longestAlias = longest;
  }

  /** Every row that isn't blank, a heading or a summary of other rows. */
  rows(includeTotals: boolean): number[] {
    const { skips } = this.summaries, rows: number[] = [];
    for (let row = 0; row < this.table.rows; row++) {
      const skip = skips.get(row);
      if (!skip || (includeTotals && (skip.kind === "total" || skip.kind === "average"))) rows.push(row);
    }
    return rows;
  }

  /** Cell texts a question may name, by their words. Built on first use. */
  valueIndex(): Map<string, ValueRef[]> {
    if (this.values) return this.values;
    const index = (this.values = new Map());
    for (const column of this.columns) {
      if (column.type !== "text" && !column.code && !column.numbers?.ordinal) continue;
      const seen = new Map<string, boolean>();
      for (let row = 0; row < this.table.rows && seen.size <= MAX_INDEXED; row++) {
        const text = this.table.raw(row, column.index).trim();
        if (text && text.length <= 80 && seen.get(text) !== false) seen.set(text, this.summaries.skips.has(row));
      }
      if (seen.size > MAX_INDEXED) continue;
      const keys = new Set<string>();
      for (const [text, summary] of seen) {
        const key = keyOf(text);
        if (!keys.has(key)) { keys.add(key); this.addValue(index, key, { col: column.index, key, text, full: true, summary }); }
      }
      for (const [text, summary] of seen) {
        const short = keyOf(outer(text));
        if (short && short !== keyOf(text) && !keys.has(short)) this.addValue(index, short, { col: column.index, key: keyOf(text), text, full: false, summary });
      }
    }
    return index;
  }

  private addValue(index: Map<string, ValueRef[]>, key: string, ref: ValueRef) {
    this.longestValue = Math.max(this.longestValue, key.split(" ").length);
    const known = index.get(key);
    if (!known) index.set(key, [ref]);
    else if (!known.some((other) => other.col === ref.col && other.key === ref.key)) known.push(ref);
  }
}
