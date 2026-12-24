/** The table on screen: a fixed pool of rows moved under a native scroller.
 *
 * Rows and light are placed from the same scroll position in the same frame, so a
 * beam never lags behind the cell it lands on, at 9 rows or at 100,000.
 */

import type { Table } from "../../engine/csv.ts";
import type { TableInfo } from "./protocol.ts";
import { pointAt } from "./work.ts";

/** What falls on a cell. Warm light is the difference a mistake made, sun is a cell that was used as it should be. */
export const DARK = 0, SUN = 1, WARM = 2;
export const LIGHT_CLASS = ["", "sun", "warm"];

export interface Run { left: number; top: number; width: number; height: number; light: number }

/** Column widths as CSS grid tracks. Pure, so the build can lay out the first screen the same way. */
export function tracks(info: TableInfo): { template: string; least: number } {
  const sizes = info.columns.map((column) => Math.round(Math.min(Math.max(column.width * (column.type === "number" ? 10.4 : 8.6), Math.min(column.name.length, 22) * 10.4 + 6, 44), 250) + 30));
  const first = Math.max(String(info.rows).length * 9 + 26, 48);
  return { template: `${first}px ${sizes.map((size, i) => `minmax(${size}px, ${info.columns[i].type === "number" ? size : Math.round(size * 1.5)}fr)`).join(" ")}`, least: first + sizes.reduce((a, b) => a + b, 0) };
}

/** Room to leave after a number so the decimal points in a column line up. */
export function afterPoint(text: string, places: number): number {
  if (!places) return 0;
  const own = pointAt(text);
  return places - own + (own ? 0 : 0.5);
}

export interface Picked { row: number; col: number; element: HTMLElement }

export class Grid {
  readonly root: HTMLElement;
  onMove: () => void = () => {};
  onHeader: (col: number, element: HTMLElement) => void = () => {};
  onCell: (picked: Picked) => void = () => {};
  onStretch: (col: number, from: number, to: number, element: HTMLElement, done: boolean) => void = () => {};

  private readonly scroller: HTMLElement;
  private readonly spacer: HTMLElement;
  private readonly plane: HTMLElement;
  private readonly body: HTMLElement;
  private readonly head: HTMLElement;
  private readonly map: HTMLCanvasElement;
  private pool: { element: HTMLElement; cells: HTMLElement[]; at: number }[] = [];
  private table: Table | null = null;
  private info: TableInfo | null = null;
  private marks: Uint8Array | null = null;
  private order: number[] | null = null;
  private summaries = new Set<number>();
  private size = { row: 34, head: 38, height: 0, width: 0, plane: 0 };
  private edges: { left: number; width: number }[] = [];
  private stretch: { col: number; from: number; to: number } | null = null;
  private active: { row: number; col: number } | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
    const find = (name: string) => root.querySelector<HTMLElement>(name)!;
    [this.scroller, this.spacer, this.plane, this.body, this.head] = [".scroller", ".spacer", ".plane", ".rows", ".head"].map(find);
    this.map = root.querySelector(".map")!;
    this.scroller.addEventListener("scroll", () => this.render(), { passive: true });
    new ResizeObserver(() => { this.measure(); this.render(); }).observe(this.scroller);
    this.listen();
  }

  get rows() { return this.order?.length ?? this.info?.rows ?? 0; }
  get scrollTop() { return this.scroller.scrollTop; }

  open(table: Table, info: TableInfo) {
    this.table = table; this.info = info; this.marks = null; this.order = null; this.active = null;
    this.summaries = new Set(info.summaries);
    this.pool = [];
    this.body.replaceChildren();
    const { template, least } = tracks(info);
    this.root.style.setProperty("--tracks", template);
    this.root.style.setProperty("--least", `${least}px`);
    this.head.replaceChildren(corner(), ...info.columns.map((column, col) => {
      const cell = document.createElement("button");
      cell.type = "button"; cell.className = column.type === "number" ? "th number" : "th"; cell.dataset.col = String(col);
      cell.textContent = column.name; cell.title = column.name;
      cell.setAttribute("role", "columnheader"); cell.setAttribute("aria-haspopup", "dialog");
      return cell;
    }));
    this.root.setAttribute("aria-rowcount", String(info.rows + 1));
    this.root.setAttribute("aria-colcount", String(info.columns.length + 1));
    this.scroller.scrollTop = 0; this.scroller.scrollLeft = 0;
    this.measure();
  }

  /** Lights cells, and if an order is given shows only those rows. */
  light(marks: Uint8Array | null, order: number[] | null, start?: number) {
    this.marks = marks; this.order = order;
    this.pool.forEach((row) => { row.at = -1; });
    this.spacer.style.height = `${this.rows * this.size.row + this.size.head}px`;
    if (start !== undefined) this.scroller.scrollTop = start * this.size.row;
    this.render();
    this.drawMap();
  }

  /** Scrolls sideways just far enough to show a column. */
  reveal(col: number) {
    const edge = this.edges[col + 1], pinned = this.edges[0].width, { scrollLeft } = this.scroller;
    const least = edge.left + edge.width - this.size.width;
    // Stop at a column's edge, so the first one showing is whole.
    if (least > scrollLeft) this.scroller.scrollLeft = (this.edges.slice(1, col + 2).find(({ left }) => left - pinned >= least) ?? edge).left - pinned;
    else if (edge.left - pinned < scrollLeft) this.scroller.scrollLeft = edge.left - pinned;
  }

  scrollTo(position: number, smooth: boolean) {
    const top = Math.max(0, position * this.size.row - (this.size.height - this.size.head) / 3);
    this.scroller.scrollTo({ top, behavior: smooth ? "smooth" : "auto" });
  }

  measure() {
    if (!this.info) return;
    const style = getComputedStyle(this.root);
    this.size.row = parseFloat(style.getPropertyValue("--row"));
    this.size.head = this.head.offsetHeight;
    this.size.height = this.scroller.clientHeight; this.size.width = this.scroller.clientWidth;
    this.size.plane = this.plane.offsetWidth;
    this.spacer.style.width = `${this.size.plane}px`;
    this.spacer.style.height = `${this.rows * this.size.row + this.size.head}px`;
    this.edges = [...this.head.children].map((cell) => ({ left: (cell as HTMLElement).offsetLeft, width: (cell as HTMLElement).offsetWidth }));
    const need = Math.ceil(this.size.height / this.size.row) + 2;
    while (this.pool.length < need) {
      const element = document.createElement("div");
      element.className = "row"; element.setAttribute("role", "row");
      const cells = Array.from({ length: this.info.columns.length + 1 }, (_, i) => {
        const cell = document.createElement("div");
        cell.setAttribute("role", i ? "gridcell" : "rowheader");
        element.append(cell);
        return cell;
      });
      this.body.append(element);
      this.pool.push({ element, cells, at: -1 });
    }
    this.pool.forEach((row) => { row.at = -1; });
    this.drawMap();
  }

  render() {
    const { table, info, pool, size } = this;
    if (!table || !info || !pool.length) return;
    const top = this.scroller.scrollTop, left = this.scroller.scrollLeft, first = Math.floor(top / size.row);
    this.plane.style.transform = `translateX(${-left}px)`;
    this.root.style.setProperty("--slide", `${left}px`);
    this.root.classList.toggle("slid", left > 0);
    for (let i = 0; i < pool.length; i++) {
      const at = first + i, slot = pool[at % pool.length];
      if (at >= this.rows) { slot.element.style.display = "none"; slot.at = -1; continue; }
      if (slot.at !== at) this.fill(slot, at);
      slot.element.style.transform = `translateY(${size.head + at * size.row - top}px)`;
    }
    this.onMove();
  }

  private fill(slot: (typeof this.pool)[number], at: number) {
    const { table, info, marks } = this, row = this.order ? this.order[at] : at, cols = info!.columns.length;
    slot.at = at;
    const { element, cells } = slot, before = this.order && at ? this.order[at - 1] : row - 1;
    element.style.display = "";
    element.className = `row${row - before > 1 ? " after-fold" : ""}${this.summaries.has(row) ? " summary" : ""}`;
    element.dataset.row = String(row);
    element.setAttribute("aria-rowindex", String(row + 2));
    cells[0].textContent = (row + 1).toLocaleString("en-US");
    for (let col = 0; col < cols; col++) {
      const cell = cells[col + 1], text = table!.raw(row, col), column = info!.columns[col], light = marks ? marks[row * cols + col] : DARK;
      cell.textContent = text;
      const number = column.type === "number";
      const chosen = this.stretch && this.stretch.col === col && row >= Math.min(this.stretch.from, this.stretch.to) && row <= Math.max(this.stretch.from, this.stretch.to);
      const active = this.active?.row === row && this.active.col === col;
      cell.className = `${number ? "number" : ""} ${LIGHT_CLASS[light]}${chosen ? " chosen" : ""}${active ? " active" : ""}`;
      cell.style.setProperty("--after", number ? String(afterPoint(text, column.places)) : "0");
      cell.tabIndex = active || (!this.active && at === 0 && col === 0) ? 0 : -1;
    }
  }

  /** Lit stretches on screen, in page pixels, with neighbours in a column joined up. */
  lit(): Run[] {
    const { info, marks, size } = this, runs: Run[] = [];
    if (!info || !marks) return runs;
    const top = this.scroller.scrollTop, box = this.scroller.getBoundingClientRect(), cols = info.columns.length;
    const first = Math.floor(top / size.row), last = Math.min(this.rows - 1, Math.floor((top + size.height - size.head) / size.row));
    const pinned = this.edges[0].width, floor = size.head;
    for (let col = 0; col < cols; col++) {
      const edge = this.edges[col + 1], left = edge.left - this.scroller.scrollLeft;
      if (left + edge.width <= pinned || left >= size.width) continue;
      let open: Run | null = null;
      for (let at = first; at <= last; at++) {
        const row = this.order ? this.order[at] : at, light = marks[row * cols + col];
        if (!light) { open = null; continue; }
        const y = Math.max(floor, size.head + at * size.row - top), bottom = Math.min(size.height, size.head + (at + 1) * size.row - top);
        if (bottom <= y) continue;
        if (open && open.light === light) { open.height = box.top + bottom - open.top; continue; }
        const from = Math.max(pinned, left);
        open = { left: box.left + from, top: box.top + y, width: Math.min(left + edge.width, size.width) - from, height: bottom - y, light };
        runs.push(open);
      }
    }
    return runs;
  }

  /** The whole table in one strip, with a mark wherever there is light. */
  private drawMap() {
    const { map, info, marks } = this, ratio = Math.min(devicePixelRatio, 2), height = this.size.height - this.size.head, width = 8;
    if (!info || height <= 0) return;
    map.width = width * ratio; map.height = height * ratio;
    const pen = map.getContext("2d")!, cols = info.columns.length, count = this.rows;
    // Nothing to find when every row is already in view.
    map.hidden = count * this.size.row + this.size.head <= this.size.height;
    if (!marks || map.hidden) return;
    const found = new Uint8Array(map.height);
    for (let at = 0; at < count; at++) {
      const row = this.order ? this.order[at] : at;
      let light = DARK;
      for (let col = 0; col < cols; col++) light = Math.max(light, marks[row * cols + col]);
      if (light) { const y = Math.floor((at / count) * map.height); found[y] = Math.max(found[y], light); }
    }
    const style = getComputedStyle(this.root), colours = ["", style.getPropertyValue("--sun"), style.getPropertyValue("--warm")];
    const tall = Math.max(2 * ratio, map.height / count);
    found.forEach((light, y) => { if (light) { pen.fillStyle = colours[light]; pen.fillRect(0, y, map.width, tall); } });
  }

  private place(target: EventTarget | null): Picked | null {
    const element = (target as Element | null)?.closest?.<HTMLElement>("[role=gridcell]"), row = element?.parentElement?.dataset.row;
    return element && row !== undefined ? { row: Number(row), col: [...element.parentElement!.children].indexOf(element) - 1, element } : null;
  }

  private repaint() { this.pool.forEach((row) => { row.at = -1; }); this.render(); }

  private listen() {
    let down: Picked | null = null, moved = false;
    this.head.addEventListener("click", (event) => {
      const cell = (event.target as Element).closest<HTMLElement>("[data-col]");
      if (cell) this.onHeader(Number(cell.dataset.col), cell);
    });
    this.plane.addEventListener("pointerdown", (event) => {
      down = event.pointerType === "mouse" && event.button === 0 ? this.place(event.target) : null;
      moved = false;
    });
    this.plane.addEventListener("pointermove", (event) => {
      if (!down || !(event.buttons & 1)) return;
      const over = this.place(event.target);
      if (!over || this.order || (over.row === down.row && !moved)) return;
      moved = true;
      if (this.stretch?.to === over.row && this.stretch.col === down.col) return;
      this.stretch = { col: down.col, from: down.row, to: over.row };
      this.repaint();
      this.onStretch(down.col, Math.min(down.row, over.row), Math.max(down.row, over.row), this.cell(over.row, down.col) ?? over.element, false);
    });
    addEventListener("pointerup", () => {
      if (moved && this.stretch) this.onStretch(this.stretch.col, Math.min(this.stretch.from, this.stretch.to), Math.max(this.stretch.from, this.stretch.to), this.cell(this.stretch.to, this.stretch.col)!, true);
      down = null;
    });
    this.plane.addEventListener("click", (event) => {
      if (moved) { moved = false; return; }
      const picked = this.place(event.target);
      if (!picked) return;
      this.active = { row: picked.row, col: picked.col };
      this.clear();
      this.onCell({ ...picked, element: this.cell(picked.row, picked.col) ?? picked.element });
    });
    this.plane.addEventListener("keydown", (event) => {
      const picked = this.place(event.target);
      if (!picked) return;
      const step = ({ ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1], PageUp: [-10, 0], PageDown: [10, 0] } as Record<string, [number, number]>)[event.key];
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); this.onCell(picked); return; }
      if (!step) return;
      event.preventDefault();
      const at = this.order ? this.order.indexOf(picked.row) : picked.row, to = Math.min(Math.max(at + step[0], 0), this.rows - 1);
      const col = Math.min(Math.max(picked.col + step[1], 0), this.info!.columns.length - 1), row = this.order ? this.order[to] : to;
      this.active = { row, col };
      const y = to * this.size.row, room = this.size.height - this.size.head;
      if (y < this.scroller.scrollTop) this.scroller.scrollTop = y;
      else if (y + this.size.row > this.scroller.scrollTop + room) this.scroller.scrollTop = y + this.size.row - room;
      const edge = this.edges[col + 1], pinned = this.edges[0].width;
      if (edge.left - pinned < this.scroller.scrollLeft) this.scroller.scrollLeft = edge.left - pinned;
      else if (edge.left + edge.width > this.scroller.scrollLeft + this.size.width) this.scroller.scrollLeft = edge.left + edge.width - this.size.width;
      this.repaint();
      this.cell(row, col)?.focus({ preventScroll: true });
    });
  }

  cell(row: number, col: number): HTMLElement | null {
    return this.pool.find((slot) => slot.at >= 0 && slot.element.dataset.row === String(row))?.cells[col + 1] ?? null;
  }

  clear() { this.stretch = null; this.repaint(); }
}

function corner() {
  const cell = document.createElement("div");
  cell.className = "th corner"; cell.setAttribute("role", "columnheader"); cell.setAttribute("aria-label", "Row");
  return cell;
}
