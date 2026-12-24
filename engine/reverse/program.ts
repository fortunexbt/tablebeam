/** What a calculation did, as plain JSON, and the catalogue of ways it can go wrong. */

export type Op = "count" | "filled" | "distinct" | "sum" | "mean" | "median" | "min" | "max" | "range" | "join";

/** How each cell became a number. */
export type Read =
  /** What the cell says, by the forward engine's reading of the column. */
  | "value"
  /** The first number in a cell of a column that is mostly text. */
  | "first"
  /** The year of a date. */
  | "year"
  /** SQL's CAST: the number at the front, and 0 if there is none. */
  | "front"
  /** Only cells that are a bare numeral. */
  | "bare"
  /** Comma and point the wrong way round. */
  | "swapped"
  /** Minus signs and accounting brackets dropped. */
  | "unsigned"
  /** "1.2 million" read as 1.2, and 3 km added to 40 m as 43. */
  | "unscaled"
  /** Compared letter by letter, so "9" comes after "10". */
  | "text";

export interface Where { col: number; is: "=" | "≠" | ">" | "≥" | "<" | "≤" | "year"; value: string }

export interface Rows {
  where: Where[];
  /** Rows that summarise other rows were kept. */
  totals: boolean;
  /** Headings inside the table and blank rows were kept. */
  headings: boolean;
  /** Only this many rows from the top. */
  first?: number;
  /** Rows left out, or counted a second time, by number from 0. */
  without?: number[];
  twice?: number[];
  /** Repeats of a whole row (or of a value) were dropped. */
  unique?: "rows" | "values";
}

export interface Aggregate { kind: "aggregate"; op: Op; col: number | null; read: Read; blanks: "skip" | "zero"; rows: Rows }
export interface Cell { kind: "cell"; row: number; col: number; read: Read }
export type Simple = Aggregate | Cell;
export type Step =
  | Simple
  /** percent is left ÷ right × 100, change is (left − right) ÷ right × 100. */
  | { kind: "combine"; how: "percent" | "ratio" | "difference" | "change"; left: Simple; right: Simple }
  /** `inner` for each value of `by`, then `outer` over those results. */
  | { kind: "grouped"; outer: "mean" | "max" | "min" | "median"; by: number; inner: Aggregate }
  /** The mean of each row's own top ÷ bottom. */
  | { kind: "row_ratios"; top: number; bottom: number; percent: boolean; rows: Rows };

export interface Program {
  version: 1;
  step: Step;
  /** Done to the result afterwards: result × times + plus. */
  times?: string;
  plus?: number;
  /** The last digits were cut off, or lost to a 64-bit float. */
  ending?: "cut" | "float";
  mistakes: Mistake[];
}

/** Bits of surprise if this mistake turns up. Lower means it is seen more often. */
export const MISTAKES = {
  total_row: 1.5,
  heading_row: 2.5,
  header_row: 4,
  text_order: 2.5,
  joined_text: 2.5,
  leading_digits: 3,
  blank_zero: 3,
  skipped_cells: 3.5,
  separator: 4,
  sign: 4,
  unit: 4.5,
  float_precision: 1,
  cut_decimals: 3,
  first_rows: 4.5,
  missed_row: 5,
  repeated_row: 6,
  dropped_repeats: 4.5,
  kept_repeats: 4,
  off_by_one: 4.5,
  average_of_averages: 4,
  average_of_ratios: 4,
  scale: 6,
  percent: 4,
  wrong_operation: 0,
  wrong_column: 0,
  wrong_filter: 0,
  ignored_filter: 0,
  boundary: 3,
} as const;
export type Mistake = keyof typeof MISTAKES;

export const ALL_ROWS: Rows = { where: [], totals: false, headings: false };
