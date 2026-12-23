/** Turns a question into a plan, or explains which word stopped it.
 *
 * The rule that keeps this honest: every word has to be accounted for. A word
 * is an instruction, a column, a value in the table, a number, or one of a
 * short list of fillers. If any other word is left over there is no answer,
 * because that word might have changed the question. If the words can be read
 * two ways, both readings are offered and neither is run.
 */

import { monthNumber, type DatePart } from "./dates.ts";
import { decimal, type Ratio } from "./exact.ts";
import { currencyOf, normaliseUnit, readNumber, toDecimal } from "./number.ts";
import { DEFAULTS, planKey, type Comparison, type Filter, type Group, type Operation, type Options, type Plan } from "./plan.ts";
import { stem, words, type Sheet, type ValueRef } from "./sheet.ts";

interface Token { word: string; kind: "word" | "number" | "symbol" | "quote"; at: number; end: number }

export type Parsed =
  | { kind: "plans"; plans: Plan[] }
  | { kind: "unknown"; word: string; at: number; end: number }
  | { kind: "incomplete" };

type Step<T> = [T, number];

const FILLER = new Set(("the a an there is are was were be been being did do does has have had having it its this that these those here all "
  + "overall altogether listed shown recorded included table chart list sheet spreadsheet file data please ever s get got receive received "
  + "awarded given win won score scored earn earned their his her our they he she we i me of combined").split(" "));
const JOINERS = new Set(["where", "with", "whose", "which", "when", "and", "but", "who", "for", "if", "that"]);
const PLACES = new Set(["in", "from", "for", "of", "at", "on", "to", "by", "with", "against", "during", "within", "among", "as", "is", "are", "was", "were"]);
const ROWS = new Set(["row", "entry", "record", "line", "item"]);

const phrase = (text: string) => text.split("|").map((option) => option.split(" "));
const SUM = phrase("sum of|total of|total|sum|combined");
const MEAN = phrase("average of|average|mean of|mean|avg of|avg");
const MEDIAN = phrase("median of|median|middle");
const MOST = phrase("most|highest|largest|greatest|biggest|longest|tallest|maximum|max|top|peak");
const LEAST = phrase("least|lowest|smallest|fewest|shortest|minimum|min");
/** On a ranking, the highest place is the lowest number, so only these two words are plain. */
const LITERAL = new Set(["maximum", "max", "minimum", "min"]);
const LATEST = phrase("latest|last|most recent|newest"), EARLIEST = phrase("earliest|first|oldest");
const QUANTITY = phrase("total number of|number of|amount of|value of");
const COMPARE: [Comparison, string[][]][] = [
  ["≥", phrase("at least|no less than|no fewer than|not less than|>=|≥|since|from")],
  ["≤", phrase("at most|no more than|not more than|up to|until|<=|≤")],
  [">", phrase("more than|greater than|higher than|larger than|bigger than|longer than|over|above|exceeding|after|>")],
  ["<", phrase("less than|fewer than|lower than|smaller than|shorter than|under|below|before|<")],
  ["≠", phrase("not equal to|other than|not|!=|≠")],
  ["=", phrase("equal to|equals|exactly|=")],
];
/** Ways of saying "in this table", which narrow nothing. */
const WHOLE = ["table", "chart", "list", "sheet", "spreadsheet", "data"].flatMap((noun) =>
  ["in", "on", "from", "of"].flatMap((place) => ["the", "this"].map((article) => [place, article, noun]))).concat(phrase("in total|in all|in the file|total|per row|for each row|across all rows|over all rows"));
const PARTS: Record<string, DatePart> = { year: "year", month: "month", quarter: "quarter", decade: "decade" };

/** Words the grammar gives a meaning to, so names containing them get quoted. */
export const RESERVED = new Set([
  ...FILLER, ...JOINERS, ...PLACES, ...ROWS, ...Object.keys(PARTS), "or", "not", "between", "per", "each", "every", "than", "how", "many", "count",
  "share", "percentage", "percent", "ratio", "difference", "range", "minus", "divided", "contains", "blank", "missing", "empty", "including",
  "excluding", "without", "except", "different", "distinct", "unique", "unreadable", "leaving", "number", "what", "show",
  ...[SUM, MEAN, MEDIAN, MOST, LEAST, LATEST, EARLIEST, QUANTITY, ...COMPARE.map(([, options]) => options)].flat(2),
]);

export function tokenize(question: string): Token[] {
  const tokens: Token[] = [];
  const pattern = /["“”]([^"“”]*)["“”]|`([^`]*)`|(>=|<=|!=|[><=≥≤≠%/$£€¥])|(\d+(?:[.,]\d+)*|[\p{L}\p{N}\p{M}]+)/gu;
  for (const match of question.matchAll(pattern)) {
    const at = match.index, end = at + match[0].length;
    const quoted = match[1] ?? match[2];
    if (quoted !== undefined) tokens.push({ word: quoted, kind: "quote", at, end });
    else if (match[3]) tokens.push({ word: match[3], kind: "symbol", at, end });
    else {
      const word = words(match[4]).join("") || match[4].toLowerCase();
      tokens.push({ word, kind: /^\d/.test(word) ? "number" : "word", at, end });
    }
  }
  return tokens;
}

class Parser {
  readonly tokens: Token[];
  readonly sheet: Sheet;
  readonly question: string;
  /** Total rows can be named only by someone who has asked for them. */
  readonly summaries: boolean;
  far = 0;

  constructor(question: string, sheet: Sheet) {
    this.question = question;
    this.sheet = sheet;
    this.summaries = /\bincluding (the )?total/i.test(question);
    this.tokens = tokenize(question);
  }

  word(i: number) { return this.tokens[i]?.kind === "quote" ? "" : this.tokens[i]?.word ?? ""; }

  /** Position after the longest option that starts at i, or -1. */
  eat(i: number, options: string[][]): number {
    let best = -1;
    for (const option of options) {
      if (option.length > best - i && option.every((word, k) => this.word(i + k) === word)) best = i + option.length;
    }
    if (best > this.far) this.far = best;
    return best;
  }

  /** A filler that is also a header, such as a column called Score, is never dropped. */
  private names(i: number) { return this.word(i).length > 2 && this.sheet.aliases.has(stem(this.word(i))); }

  skip(i: number, also?: Set<string>): number {
    while (i < this.tokens.length && (FILLER.has(this.word(i)) || also?.has(this.word(i)) || this.sheet.title.has(stem(this.word(i)))) && !this.names(i)) i++;
    if (i > this.far) this.far = i;
    return i;
  }

  column(i: number): Step<number>[] {
    const found: Step<number>[] = [];
    const token = this.tokens[i];
    if (!token) return found;
    if (token.word === "column" && this.tokens[i + 1]?.kind === "number") {
      const col = Number(this.tokens[i + 1].word) - 1;
      if (this.sheet.columns[col]) found.push([col, i + 2]);
    }
    const add = (key: string, next: number) => {
      const aliases = this.sheet.aliases.get(key);
      if (!aliases) return;
      const full = aliases.filter((alias) => alias.full);
      for (const { col } of full.length ? full : aliases) if (!found.some((step) => step[0] === col && step[1] === next)) found.push([col, next]);
    };
    if (token.kind === "quote") add(words(token.word).map(stem).join(" "), i + 1);
    else {
      // Headers such as Cruise (km/h) and €0.01 lose their symbols, so the question's are stepped over too.
      const key: string[] = [];
      let letters = "";
      for (let next = i; key.length < this.sheet.longestAlias && this.tokens[next] && this.tokens[next].kind !== "quote"; next++) {
        if (this.tokens[next].kind === "symbol") { if (/[<>=≥≤≠]/.test(this.word(next))) break; continue; }
        key.push(stem(this.word(next)));
        add(key.join(" "), next + 1);
        letters += this.word(next).toLowerCase();
        const joined = key.length > 1 ? this.sheet.joined.get(letters) : undefined;
        if (joined !== undefined && !found.some((step) => step[1] === next + 1)) found.push([joined, next + 1]);
      }
    }
    for (const [, next] of found) if (next > this.far) this.far = next;
    return found.sort((a, b) => b[1] - a[1]);
  }

  /** The longest value starting at i, once per column that holds it. */
  value(i: number, col?: number): Step<ValueRef>[] {
    const index = this.sheet.valueIndex();
    const token = this.tokens[i];
    if (!token || token.kind === "symbol") return [];
    let key = "", best: Step<ValueRef>[] = [];
    const add = (next: number) => {
      const refs = (index.get(key) ?? []).filter((ref) => (col === undefined || ref.col === col) && (!ref.summary || this.summaries));
      const full = refs.filter((ref) => ref.full);
      if (refs.length) best = (full.length ? full : refs).map((ref) => [ref, next]);
    };
    if (token.kind === "quote") { key = words(token.word).join(" "); add(i + 1); }
    else for (let n = 0; n < this.sheet.longestValue && this.tokens[i + n] && this.tokens[i + n].kind !== "quote"; n++) {
      key += (n ? " " : "") + this.word(i + n);
      add(i + n + 1);
    }
    for (const [, next] of best) if (next > this.far) this.far = next;
    return best;
  }

  number(i: number): Step<{ value: Ratio; text: string; unit: string }>[] {
    let next = i;
    const sign = this.tokens[next]?.kind === "symbol" && currencyOf(this.word(next)) ? next++ : -1;
    if (this.tokens[next]?.kind !== "number") return [];
    const start = this.tokens[sign >= 0 ? sign : next].at;
    const minus = sign < 0 && this.question[start - 1] === "-" ? "-" : "";
    const first = this.tokens[next++].end;
    const found: Step<{ value: Ratio; text: string; unit: string }>[] = [];
    // Take a following unit or "million" when the cell reader accepts it as part of the number.
    for (const end of [this.tokens[next]?.end, first]) {
      if (end === undefined) continue;
      const text = minus + this.question.slice(start, end).replace(/\s+/g, " ");
      const reading = readNumber(text);
      if (reading.kind !== "number") continue;
      const { mantissa, scale } = toDecimal(reading.numeral, ".");
      const used = end === first ? next : next + 1;
      const { unit } = reading.numeral;
      if (end !== first && unit && !this.sheet.columns.some((c) => c.numbers && (c.numbers.unit === unit || c.numbers.mixedUnits?.has(unit)))) continue;
      found.push([{ value: decimal(mantissa, scale), text, unit }, used]);
      if (used > this.far) this.far = used;
      if (end !== first) break;
    }
    return found;
  }

  /** A year, a month and year, or a full date, as the span it covers. */
  period(i: number): Step<{ from: number; to: number; text: string; year: number | null }>[] {
    const token = this.tokens[i];
    if (!token) return [];
    const iso = /^(\d{4})-(\d{2})(?:-(\d{2}))?(?!\d)/.exec(this.question.slice(token.at));
    const reach = (at: number) => { let next = i; while (this.tokens[next] && this.tokens[next].at < at) next++; if (next > this.far) this.far = next; return next; };
    if (iso) {
      const [text, y, m, d] = iso;
      return [[{ from: Date.UTC(+y, +m - 1, +(d ?? 1)), to: d ? Date.UTC(+y, +m - 1, +d + 1) : Date.UTC(+y, +m, 1), text, year: null }, reach(token.at + text.length)]];
    }
    const span = (y: number, m: number | null, d: number | null, next: number): Step<{ from: number; to: number; text: string; year: number | null }>[] => {
      if (next > this.far) this.far = next;
      return [[{
        from: Date.UTC(y, m ?? 0, d ?? 1),
        to: d !== null ? Date.UTC(y, m!, d + 1) : m !== null ? Date.UTC(y, m + 1, 1) : Date.UTC(y + 1, 0, 1),
        text: this.question.slice(token.at, this.tokens[next - 1].end), year: m === null ? y : null,
      }, next]];
    };
    const year = (at: number) => (/^[12]\d{3}$/.test(this.word(at)) ? Number(this.word(at)) : 0);
    if (year(i)) return span(year(i), null, null, i + 1);
    const month = monthNumber(this.word(i));
    if (month && year(i + 1)) return span(year(i + 1), month - 1, null, i + 2);
    if (month && this.tokens[i + 1]?.kind === "number" && year(i + 2)) return span(year(i + 2), month - 1, Number(this.word(i + 1)), i + 3);
    if (token.kind === "number" && monthNumber(this.word(i + 1)) && year(i + 2)) return span(year(i + 2), monthNumber(this.word(i + 1)) - 1, Number(token.word), i + 3);
    return [];
  }

  comparison(i: number): Step<Comparison>[] {
    const found: Step<Comparison>[] = [];
    for (const [op, options] of COMPARE) {
      const next = this.eat(i, options);
      if (next > 0) found.push([op, next]);
    }
    return found.sort((a, b) => b[1] - a[1]).slice(0, 1);
  }

  private numberFilter(col: number, op: Comparison, i: number): Step<Filter>[] {
    const column = this.sheet.columns[col];
    if (column.type === "date") {
      return this.period(i).map(([{ from, to, text }, next]) => [{ kind: "date", col, op, from, to, text }, next]);
    }
    if (column.type !== "number") return [];
    return this.number(i).filter(([{ unit }]) => !unit || unit === column.numbers!.unit)
      .map(([{ value, text }, next]) => [{ kind: "number", col, op, value, text }, next]);
  }

  private between(col: number, i: number): Step<Filter[]>[] {
    return this.numberFilter(col, "≥", i).flatMap(([low, next]) =>
      this.word(next) === "and" || this.word(next) === "to"
        ? this.numberFilter(col, "≤", next + 1).map(([high, end]): Step<Filter[]> => [[low, high], end]) : []);
  }

  private values(i: number, not: boolean, col?: number): Step<Filter>[] {
    return this.value(i, col).flatMap(([ref, next]): Step<Filter>[] => {
      const list = [ref];
      const steps: Step<Filter>[] = [[{ kind: "is", col: ref.col, values: [ref.text], not }, next]];
      while (["or", "and"].includes(this.word(next))) {
        const more = this.value(this.skip(next + 1, PLACES), ref.col)[0];
        if (!more) break;
        list.push(more[0]);
        next = more[1];
        steps.unshift([{ kind: "is", col: ref.col, values: list.map((item) => item.text), not }, next]);
      }
      return steps.slice(0, 1);
    });
  }

  /** Conditions that start by naming their column. */
  private about(i: number): Step<Filter[]>[] {
    const found: Step<Filter[]>[] = [];
    for (const [col, after] of this.column(i)) {
      const column = this.sheet.columns[col];
      let next = after;
      while (["is", "are", "was", "were", "of", "has", "have", "had"].includes(this.word(next))) next++;
      const negated = this.word(next) === "not";
      const blankAt = negated ? next + 1 : next;
      if (["blank", "missing", "empty"].includes(this.word(blankAt))) found.push([[{ kind: "missing", col, not: negated }], blankAt + 1]);
      if (["contains", "contain", "containing", "including", "includes", "mentions", "like"].includes(this.word(next))) {
        const token = this.tokens[next + 1];
        if (token) found.push([[{ kind: "contains", col, text: token.kind === "quote" ? token.word : this.question.slice(token.at, token.end) }], next + 2]);
      }
      if (this.word(next) === "between") found.push(...this.between(col, next + 1));
      if (this.word(next) === "in") {
        const token = this.tokens[next + 1];
        const unit = token ? normaliseUnit(token.word) : "";
        if (unit && column.numbers && (column.numbers.mixedUnits?.has(unit) || column.numbers.unit === unit)) found.push([[{ kind: "unit", col, unit }], next + 2]);
        if (column.type !== "number" || column.year) next++;
      }
      // "Rank 8" names a row. "Population 2002" doesn't say that a population equals 2002.
      const nominal = next > after || column.type !== "number" || column.year || column.code || column.numbers!.ordinal;
      for (const [op, start] of [...this.comparison(next), ["=", next] as Step<Comparison>]) {
        const at = this.skip(start);
        if (start > next || nominal) found.push(...this.numberFilter(col, op, at).map(([filter, end]): Step<Filter[]> => [[filter], end]));
        if (column.type === "number" && start > next) {
          for (const [other, end] of this.column(at)) {
            if (this.sheet.columns[other].type === "number" && other !== col) found.push([[{ kind: "columns", col, op, other }], end]);
          }
        }
        if (op === "=" || op === "≠") found.push(...this.values(at, op === "≠", col).map(([filter, end]): Step<Filter[]> => [[filter], end]));
      }
    }
    return found;
  }

  private condition(start: number): Step<Filter[]>[] {
    const i = this.skip(start, JOINERS);
    const found = this.about(i);
    const one = (steps: Step<Filter>[]) => found.push(...steps.map(([filter, next]): Step<Filter[]> => [[filter], next]));

    // "more than 5 gold", "at least 100,000 visitors"
    for (const [op, next] of [...this.comparison(i), ["=", i] as Step<Comparison>]) {
      for (const [{ value, text }, after] of this.number(next)) {
        let at = after, sign = op;
        if (this.word(at) === "or" && ["more", "higher", "above"].includes(this.word(at + 1))) { sign = "≥"; at += 2; }
        else if (this.word(at) === "or" && ["fewer", "less", "lower", "below"].includes(this.word(at + 1))) { sign = "≤"; at += 2; }
        for (const [col, end] of this.column(this.skip(at))) {
          const column = this.sheet.columns[col];
          if (column.type === "number" && !column.year) found.push([[{ kind: "number", col, op: sign, value, text }], end]);
        }
      }
    }
    // "after 1998", "in March 2020", "between 1990 and 1999": the table's year or date column
    const timed = this.sheet.columns.filter((column) => column.year || column.type === "date");
    if (timed.length) {
      const periods: Step<Comparison>[] = [...this.comparison(i).filter(([op]) => op !== "≠")];
      if (["in", "during", "of", "for", "on"].includes(this.word(i))) periods.push(["=", i + 1]);
      for (const { index } of timed) {
        for (const [op, next] of periods) if (this.period(this.skip(next)).length) one(this.numberFilter(index, op, this.skip(next)));
        if (this.word(i) === "between" && this.period(i + 1).length) found.push(...this.between(index, i + 1));
      }
    }
    // "from Brazil", "not Brazil", "except Brazil"
    let at = this.skip(start, new Set([...JOINERS, ...PLACES]));
    const negative = this.eat(at, phrase("not|excluding|except for|except|other than|apart from|besides|without|not counting|not including"));
    if (negative > 0) at = this.skip(negative, PLACES);
    one(this.values(at, negative > 0));
    // "with a nickname", "without a nickname", "no nickname"
    const has = ["with", "without", "no"].includes(this.word(i)) ? i : ["with", "without", "no"].includes(this.word(i - 1)) && i > start ? i - 1 : -1;
    if (has >= 0) {
      for (const [col, next] of this.column(this.skip(has + 1))) {
        if (next === this.tokens.length || JOINERS.has(this.word(next))) found.push([[{ kind: "missing", col, not: this.word(has) === "with" }], next]);
      }
    }
    return found;
  }

  private grouping(start: number): Step<Group | null>[] {
    const i = this.eat(start, phrase("by|per|for each|for every|in each|each|grouped by|broken down by|across"));
    if (i < 0) return [];
    const found: Step<Group | null>[] = [];
    const at = this.skip(i, new Set(["different"]));
    const part = PARTS[this.word(at)];
    if (part) {
      const dates = this.sheet.columns.filter((column) => column.type === "date");
      const named = this.word(at + 1) === "of" ? this.column(at + 2) : [];
      for (const [col, next] of named) if (this.sheet.columns[col].type === "date") found.push([{ col, part }, next]);
      if (!named.length && dates.length) for (const { index } of dates) found.push([{ col: index, part }, at + 1]);
      if (part === "decade") {
        for (const column of this.sheet.columns) if (column.year) found.push([{ col: column.index, part }, at + 1]);
      }
      if (at + 1 > this.far) this.far = at + 1;
    }
    for (const [col, next] of this.column(at)) {
      if (part && next === at + 1 && this.sheet.columns[col].type === "date") continue;
      // "per order (each row in the data)" says what one row is, and splits nothing up.
      const row = this.eat(next, phrase("each row|one row|one per row|each row is one"));
      found.push(row > 0 ? [null, row] : [{ col, part: null }, next]);
    }
    return found;
  }

  private option(i: number): Step<Partial<Options>> | null {
    const totals = this.eat(i, phrase("including total rows|including totals|including the total row|counting total rows"));
    if (totals > 0) return [{ totals: "include" }, totals];
    const cells = this.eat(i, phrase("leaving out unreadable cells|ignoring unreadable cells|without unreadable cells"));
    return cells > 0 ? [{ unreadable: "leave out" }, cells] : null;
  }

  /** Everything after the measure: groups, conditions and options, to the end of the question. */
  rest(i: number, depth = 0): { group: Group | null; filters: Filter[]; options: Options }[] {
    let at = this.skip(i);
    for (let next = this.eat(at, WHOLE); next > 0; next = this.eat(at, WHOLE)) at = this.skip(next);
    if (at >= this.tokens.length) return [{ group: null, filters: [], options: DEFAULTS }];
    if (depth > 6) return [];
    const option = this.option(at);
    if (option) return this.rest(option[1], depth + 1).map((tail) => ({ ...tail, options: { ...tail.options, ...option[0] } }));
    const found: { group: Group | null; filters: Filter[]; options: Options }[] = [];
    for (const [group, next] of this.grouping(at)) {
      for (const tail of this.rest(next, depth + 1)) if (!tail.group) found.push({ ...tail, group });
    }
    for (const [filters, next] of this.condition(at)) {
      for (const tail of this.rest(next, depth + 1)) found.push({ ...tail, filters: [...filters, ...tail.filters] });
    }
    return found;
  }

  private operation(i: number): Step<Operation>[] {
    const found: Step<Operation>[] = [];
    for (const [op, options] of [["sum", SUM], ["mean", MEAN], ["median", MEDIAN], ["max", MOST], ["min", LEAST], ["max", LATEST], ["min", EARLIEST]] as [Operation, string[][]][]) {
      const next = this.eat(i, options);
      if (next > 0) found.push([op, next]);
    }
    return found;
  }

  private swaps(i: number, extreme: boolean, col: number) {
    return extreme && !!this.sheet.columns[col].numbers?.ordinal && !LITERAL.has(this.word(i));
  }

  private measure(i: number): Step<number>[] {
    const at = this.skip(i);
    const direct = this.column(at);
    const after = this.eat(at, QUANTITY);
    return after > 0 ? [...direct, ...this.column(this.skip(after))] : direct;
  }

  private unique(col: number): boolean {
    const { table } = this.sheet, seen = new Set<string>();
    for (const row of this.sheet.rows(false)) {
      const text = table.raw(row, col).trim().toLowerCase();
      if (!text || seen.has(text)) return false;
      seen.add(text);
    }
    return true;
  }

  private counts(i: number): Plan[] {
    const plans: Plan[] = [];
    let at = this.eat(i, phrase("how many|count how many|count of|count|total number of|number of|total count of"));
    if (at < 0) return plans;
    at = this.skip(at, new Set(["total"]));
    if (this.word(at) === "row" && this.word(at + 1) === "entries") at++;
    const distinct = this.eat(at, phrase("different|distinct|unique|separate"));
    if (distinct > 0) at = distinct;
    const count = (op: Operation, col: number | null, next: number) => {
      for (const tail of this.rest(next)) plans.push({ kind: "aggregate", op, col, then: null, ...tail });
    };
    if (ROWS.has(stem(this.word(at)))) { if (at + 1 > this.far) this.far = at + 1; count("count", null, at + 1); }
    if (distinct < 0) count("count", null, at);
    for (const [col, next] of this.column(at)) {
      const column = this.sheet.columns[col];
      if (distinct > 0) count("distinct", col, next);
      else if (column.type === "number" && !column.year && !column.code && !column.numbers!.ordinal) {
        count("sum", col, next);
        // "How many goals" adds goals up. "How many face values" may only want them counted.
        if (column.numbers!.unit || column.numbers!.mixedUnits || column.numbers!.scale) count("count", null, next);
      }
      else {
        count("count", null, next);
        if (!this.unique(col)) count("distinct", col, next);
      }
    }
    return plans;
  }

  private aggregates(i: number): Plan[] {
    const plans: Plan[] = [];
    for (const [op, next] of this.operation(i)) {
      for (const [col, after] of this.measure(next)) {
        const swapped = this.swaps(i, op === "max" || op === "min", col);
        for (const tail of this.rest(after)) {
          // "Average sale per order", where every row is its own order, asks for one average.
          const each = op === "mean" && tail.group && !tail.group.part && this.eat(this.skip(after), phrase("per|for each|for every")) > 0 && this.unique(tail.group.col);
          plans.push({ kind: "aggregate", op, col, then: null, ...tail, ...(each ? { group: null } : {}) });
          if (swapped) plans.push({ kind: "aggregate", op: op === "max" ? "min" : "max", col, then: null, ...tail });
        }
      }
      // Two steps: "average of total gold by nation", "highest average gold by nation"
      const outer = op === "max" ? "most" : op === "min" ? "least" : op === "mean" || op === "median" || op === "sum" ? op : null;
      if (!outer) continue;
      const at = this.skip(next);
      for (const [inner, start] of this.operation(at)) {
        if (inner !== "sum" && inner !== "mean" && inner !== "median") continue;
        for (const [col, after] of this.measure(start)) {
          for (const tail of this.rest(after)) if (tail.group) plans.push({ kind: "aggregate", op: inner, col, then: outer, ...tail });
        }
      }
      const rows = this.eat(at, phrase("number of rows|row count|rows"));
      if (rows > 0) for (const tail of this.rest(rows)) if (tail.group) plans.push({ kind: "aggregate", op: "count", col: null, then: outer, ...tail });
    }
    return plans;
  }

  private superlative(i: number): Step<{ most: boolean; dated: boolean }>[] {
    const found: Step<{ most: boolean; dated: boolean }>[] = [];
    for (const [most, dated, options] of [[true, false, MOST], [false, false, LEAST], [true, true, LATEST], [false, true, EARLIEST]] as [boolean, boolean, string[][]][]) {
      const next = this.eat(i, options);
      if (next > 0) found.push([{ most, dated }, next]);
    }
    return found;
  }

  /** "nation with the most gold", "top 5 nations by gold", "which nation has the highest average gold" */
  private picks(i: number): Plan[] {
    const plans: Plan[] = [];
    const count = (at: number): Step<number> => {
      const size = this.tokens[at]?.kind === "number" ? Number(this.word(at)) : 0;
      return Number.isInteger(size) && size > 0 && size <= 1000 ? [size, at + 1] : [0, at];
    };
    const build = (show: number, most: boolean, dated: boolean, size: number, start: number, said: number) => {
      const column = (col: number) => this.sheet.columns[col];
      const fits = (col: number) => col !== show && (!dated || column(col).year || column(col).type === "date");
      for (const [col, after] of this.measure(start)) {
        if (!fits(col)) continue;
        for (const tail of this.rest(after)) {
          if (tail.group) continue;
          const { filters, options } = tail;
          plans.push({ kind: "pick", show, col, most, count: size || 1, filters, options });
          if (this.swaps(said, true, col)) plans.push({ kind: "pick", show, col, most: !most, count: size || 1, filters, options });
          const summable = column(col).type === "number" && !column(col).year && !column(col).code && !column(col).numbers!.ordinal;
          if (size <= 1 && summable && !this.unique(show)) {
            plans.push({ kind: "aggregate", op: "sum", col, group: { col: show, part: null }, then: most ? "most" : "least", filters, options });
          }
        }
      }
      if (size > 1) return;
      const at = this.skip(start);
      const steps: Step<[Operation, number | null]>[] = [];
      for (const [inner, next] of this.operation(at)) {
        if (inner === "sum" || inner === "mean" || inner === "median") for (const [col, after] of this.measure(next)) if (fits(col)) steps.push([[inner, col], after]);
      }
      const rows = this.eat(at, phrase("number of rows|rows|entries|often|common|frequently"));
      if (rows > 0) steps.push([["count", null], rows]);
      for (const [[op, col], after] of steps) {
        for (const { group, filters, options } of this.rest(after)) {
          if (!group) plans.push({ kind: "aggregate", op, col, group: { col: show, part: null }, then: most ? "most" : "least", filters, options });
        }
      }
    };

    const [lead, start] = count(i);
    for (const [show, after] of this.column(start)) {
      const at = this.skip(after, new Set(["with", "appears", "occurs", "where", "who", "that"]));
      const [size, from] = count(at);
      for (const [{ most, dated }, next] of this.superlative(from)) {
        const [inside, begin] = count(next);
        build(show, most, dated, lead || size || inside, begin, from);
      }
    }
    for (const [{ most, dated }, next] of this.superlative(i)) {
      const [size, at] = count(next);
      if (this.word(at) === "common" || this.word(at) === "frequent") {
        if (at + 1 > this.far) this.far = at + 1;
        for (const [show, after] of this.column(at + 1)) {
          for (const tail of this.rest(after)) if (!tail.group) plans.push({ ...tail, kind: "aggregate", op: "count", col: null, group: { col: show, part: null }, then: most ? "most" : "least" });
        }
      }
      for (const [show, after] of this.column(this.skip(at))) if (this.word(after) === "by") build(show, most, dated, size, after + 1, i);
    }
    return plans;
  }

  private shares(i: number): Plan[] {
    const at = this.eat(i, phrase("share of|percentage of|percent of|proportion of|fraction of|% of"));
    if (at < 0) return [];
    const plans: Plan[] = [];
    const build = (col: number | null, next: number) => {
      for (const { group, filters, options } of this.rest(next)) {
        if (group ? !filters.length : filters.length) plans.push({ kind: "share", col, part: filters, group, filters: [], options });
      }
    };
    const start = this.skip(at);
    if (ROWS.has(stem(this.word(start)))) { if (start + 1 > this.far) this.far = start + 1; build(null, start + 1); }
    for (const [col, next] of this.measure(this.eat(start, phrase("total")) > 0 ? start + 1 : start)) {
      if (this.sheet.columns[col].type === "number") build(col, next); else if (this.unique(col)) build(null, next);
    }
    return plans;
  }

  private pairs(i: number): Plan[] {
    const plans: Plan[] = [];
    const numeric = (at: number) => this.measure(at).filter(([col]) => this.sheet.columns[col].type === "number");
    const total = (at: number) => { const next = this.eat(this.skip(at), phrase("total")); return next > 0 ? next : at; };
    const two = (start: number, joins: string[][], finish: (a: number, b: number, next: number) => void) => {
      for (const from of new Set([total(start), start])) for (const [a, after] of numeric(from)) {
        const join = this.eat(after, joins);
        if (join > 0) for (const to of new Set([total(join), join])) for (const [b, next] of numeric(to)) if (a !== b) finish(a, b, next);
      }
    };
    const asRatio = (top: number, bottom: number, next: number) => {
      if (this.sheet.columns[bottom].year) return;
      for (const tail of this.rest(next)) plans.push({ kind: "ratio", top, bottom, ...tail });
    };
    const asDifference = (col: number, other: number, next: number) => {
      for (const { group, ...tail } of this.rest(next)) if (!group) plans.push({ kind: "difference", col, other, ...tail });
    };
    two(i, phrase("per|divided by|over|/"), asRatio);
    two(i, phrase("minus"), asDifference);
    const ratio = this.eat(i, phrase("ratio of|ratio between"));
    if (ratio > 0) two(ratio, phrase("to|and"), asRatio);

    const range = this.eat(i, phrase("range of|range in|spread of"));
    const ends = this.eat(i, phrase("difference between the highest and lowest|difference between highest and lowest|difference between the largest and smallest|difference between the most and least"));
    for (const at of [range, ends]) if (at > 0) for (const [col, next] of this.measure(at)) {
      for (const { group, ...tail } of this.rest(next)) if (!group) plans.push({ kind: "range", col, ...tail });
    }
    const between = this.eat(i, phrase("difference between|gap between"));
    if (between > 0) {
      two(between, phrase("and"), asDifference);
      this.gap(between, (a, b, next) => {
        if (this.eat(next, phrase("in|for|of")) < 0) return;
        for (const [col, after] of numeric(next + 1)) this.gapRest(plans, col, a, b, after);
      });
    }
    const inside = this.eat(i, phrase("difference in|gap in"));
    if (inside > 0) for (const [col, after] of numeric(inside)) {
      const at = this.eat(after, phrase("between"));
      if (at > 0) this.gap(at, (a, b, next) => this.gapRest(plans, col, a, b, next));
    }
    return plans;
  }

  private gap(i: number, finish: (a: Filter, b: Filter, next: number) => void) {
    const at = this.skip(i);
    for (const [a, after] of this.value(at)) {
      if (this.word(after) !== "and") continue;
      for (const [b, next] of this.value(this.skip(after + 1), a.col)) {
        const only = (ref: ValueRef): Filter => ({ kind: "is", col: ref.col, values: [ref.text], not: false });
        if (a.key !== b.key) finish(only(a), only(b), next);
      }
    }
  }

  private gapRest(plans: Plan[], col: number, a: Filter, b: Filter, next: number) {
    for (const { group, ...tail } of this.rest(next)) if (!group) plans.push({ kind: "gap", col, a, b, ...tail });
  }

  /** A column on its own: a grouped total, or the cells some condition picks out. */
  private bare(i: number): Plan[] {
    const plans: Plan[] = [];
    for (const [col, next] of this.measure(i)) {
      for (const { group, filters, options } of this.rest(next)) {
        if (group) { if (this.sheet.columns[col].type === "number") plans.push({ kind: "aggregate", op: "sum", col, group, then: null, filters, options }); }
        else if (filters.length) plans.push({ kind: "lookup", col, filters, options });
      }
    }
    const rows = this.eat(i, phrase("rows|entries|records"));
    if (rows > 0) for (const tail of this.rest(rows)) if (tail.filters.length && !tail.group) plans.push({ kind: "aggregate", op: "count", col: null, then: null, ...tail });
    return plans;
  }

  parse(): Plan[] {
    const starts = new Set([0]);
    const wrapped = this.eat(0, phrase("in what|in which|what is|what s|what was|what are|what were|what|which|show me|show|give me|give|tell me|find|calculate|list|name"));
    if (wrapped > 0) starts.add(this.skip(wrapped));
    starts.add(this.skip(0));
    const plans: Plan[] = [];
    for (const i of starts) {
      plans.push(...this.counts(i), ...this.shares(i), ...this.pairs(i), ...this.aggregates(i), ...this.picks(i), ...this.bare(i));
    }
    const seen = new Map(plans.map((plan) => [planKey(plan), plan]));
    return [...seen.values()];
  }
}

export function parse(question: string, sheet: Sheet): Parsed {
  const parser = new Parser(question, sheet);
  const plans = parser.tokens.length && parser.tokens.length <= 60 ? parser.parse() : [];
  if (plans.length) return { kind: "plans", plans };
  const stuck = parser.tokens[parser.far];
  return stuck ? { kind: "unknown", word: question.slice(stuck.at, stuck.end), at: stuck.at, end: stuck.end } : { kind: "incomplete" };
}
