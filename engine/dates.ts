/** Reads calendar dates. 03/04/2024 names two days, so slashed dates keep both
 * readings until the rest of the column settles which part is the month. */

export type Precision = "year" | "month" | "day" | "time";

export interface Moment { ms: number; precision: Precision }

export type DateReading =
  | { kind: "date"; moment: Moment }
  /** Two valid readings: day first and month first. */
  | { kind: "slashed"; dayFirst: Moment | null; monthFirst: Moment | null };

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
export const MONTH_NAMES = MONTHS.map((name) => name[0].toUpperCase() + name.slice(1));

/** 1 to 12 for a full or abbreviated English month name, otherwise 0. */
export function monthNumber(word: string): number {
  const clean = word.toLowerCase().replace(/\.$/, "");
  if (clean.length < 3) return 0;
  return clean === "sept" ? 9 : MONTHS.findIndex((name) => name === clean || (clean.length === 3 && name.startsWith(clean))) + 1;
}

function moment(year: number, month = 1, day = 1, precision: Precision = "day", hour = 0, minute = 0, second = 0, milli = 0): Moment | null {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day || hour > 23 || minute > 59 || second > 59) return null;
  date.setUTCHours(hour, minute, second, milli);
  return { ms: date.getTime(), precision };
}

const wrap = (value: Moment | null): DateReading | null => value && { kind: "date", moment: value };

export function readDate(cell: string): DateReading | null {
  if (cell.length < 4 || cell.length > 40) return null;
  const text = cell.trim().replace(/\s+/g, " ").replace(/\s?\[[^\]]{1,6}\]$/, "");
  let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?\s?(Z|UTC|[+-]\d{2}:?\d{2})?)?$/i.exec(text);
  if (m) {
    const [, y, mo, d, h, mi, s, f, zone] = m;
    if (!h) return wrap(moment(+y, +mo, +d));
    const at = moment(+y, +mo, +d, "time", +h, +mi, +(s ?? 0), Number((f ?? "0").padEnd(3, "0").slice(0, 3)));
    if (at && zone && /[+-]/.test(zone)) {
      at.ms -= (zone[0] === "-" ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(-2))) * 60000;
    }
    return wrap(at);
  }
  if ((m = /^(\d{4})-(\d{1,2})$/.exec(text))) return +m[2] >= 1 && +m[2] <= 12 ? wrap(moment(+m[1], +m[2], 1, "month")) : null;
  if ((m = /^(?:[A-Za-z]{3,9}\.?,? )?(\d{1,2})(?:st|nd|rd|th)?[ -](?:of )?([A-Za-z]{3,9}\.?),?[ -](\d{4})$/.exec(text))) {
    const month = monthNumber(m[2]);
    return month ? wrap(moment(+m[3], month, +m[1])) : null;
  }
  if ((m = /^(?:[A-Za-z]{3,9}, )?([A-Za-z]{3,9}\.?) (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})$/.exec(text))) {
    const month = monthNumber(m[1]);
    return month ? wrap(moment(+m[3], month, +m[2])) : null;
  }
  if ((m = /^([A-Za-z]{3,9}\.?),?[ -](\d{4})$/.exec(text))) {
    const month = monthNumber(m[1]);
    return month ? wrap(moment(+m[2], month, 1, "month")) : null;
  }
  if ((m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(text))) return wrap(moment(+m[3], +m[2], +m[1]));
  if ((m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:,? (\d{1,2}):(\d{2})(?::(\d{2}))?(?: ?([AP])M)?)?$/i.exec(text))) {
    const hour = m[7] ? (+m[4] % 12) + (/p/i.test(m[7]) ? 12 : 0) : +(m[4] ?? 0);
    const read = (month: number, day: number) => moment(+m![3], month, day, m![4] ? "time" : "day", hour, +(m![5] ?? 0), +(m![6] ?? 0));
    const [dayFirst, monthFirst] = [read(+m[2], +m[1]), read(+m[1], +m[2])];
    return dayFirst || monthFirst ? { kind: "slashed", dayFirst, monthFirst } : null;
  }
  if (/^(1[5-9]|20)\d{2}$/.test(text)) return wrap(moment(+text, 1, 1, "year"));
  return null;
}

export type DatePart = "year" | "quarter" | "month" | "decade";

/** Whether a date is written finely enough to say which part it falls in. */
export const hasPart = (at: Moment, part: DatePart) => part === "year" || part === "decade" || at.precision !== "year";

export function partKey(ms: number, part: DatePart): number {
  const date = new Date(ms), year = date.getUTCFullYear(), month = date.getUTCMonth();
  if (part === "year") return year;
  if (part === "decade") return Math.floor(year / 10) * 10;
  if (part === "quarter") return year * 4 + Math.floor(month / 3);
  return year * 12 + month;
}

export function partLabel(key: number, part: DatePart): string {
  if (part === "year") return String(key);
  if (part === "decade") return `${key}s`;
  if (part === "quarter") return `Q${((key % 4) + 4) % 4 + 1} ${Math.floor(key / 4)}`;
  return `${MONTH_NAMES[((key % 12) + 12) % 12]} ${Math.floor(key / 12)}`;
}

export function showDate(at: Moment): string {
  const date = new Date(at.ms), year = String(date.getUTCFullYear());
  if (at.precision === "year") return year;
  const month = MONTH_NAMES[date.getUTCMonth()];
  if (at.precision === "month") return `${month} ${year}`;
  const day = `${date.getUTCDate()} ${month} ${year}`;
  return at.precision === "day" ? day : `${day}, ${date.toISOString().slice(11, 19)}`;
}
