/** Drives the built page the way a person would, in real browsers, and fails on any surprise.
 *
 *   npm run build && npm run drive [out folder]
 *
 * Every step has to leave the page without a console error or a sideways scroll. Screenshots go to the folder.
 */

import { mkdirSync } from "node:fs";
import { chromium, webkit, type Page } from "playwright";
import { serve } from "../cli/serve.ts";

const out = process.argv[2] ?? ".drive", port = 8517, url = `http://127.0.0.1:${port}/`;
mkdirSync(out, { recursive: true });
await serve(port, "127.0.0.1");

const SIZES = {
  desktop: { viewport: { width: 1440, height: 900 } },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};
const PASTED = "Region\tUnits\tPrice\nNorth\t1,200\t3.50\nSouth\t800\t2.25\nWest\t950\t4.00\nTotal\t2,950\t9.75";
const wrong = { push(line: string) { count++; process.stderr.write(`${line}\n`); } };
let count = 0;

async function drive(name: string, browser: typeof chromium, size: keyof typeof SIZES, reduced = false) {
  const running = await browser.launch(), context = await running.newContext({ ...SIZES[size], reducedMotion: reduced ? "reduce" : "no-preference" });
  const page: Page = await context.newPage(), said = (id: string) => page.locator(`#${id}`).innerText();
  page.setDefaultTimeout(10000);
  let step = "opening";
  page.on("pageerror", (error) => wrong.push(`${name}, ${step}: ${error.message}`));
  page.on("console", (message) => { if (message.type() === "error") wrong.push(`${name}, ${step}: ${message.text()}`); });
  const press = (selector: string) => (size === "phone" ? page.tap(selector) : page.click(selector));
  const check = async (title: string, act: () => Promise<unknown>, expect: RegExp | null) => {
    step = title;
    try {
      await act();
      if (expect) await page.waitForFunction(([source, flags]) => new RegExp(source, flags).test(["who", "finding", "odds", "other", "offers"].map((id) => document.getElementById(id)!.innerText).join(" ") + (document.getElementById("claim") as HTMLInputElement).value), [expect.source, expect.flags], { timeout: 15000 });
      await page.waitForTimeout(900);
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      if (wide > 0) wrong.push(`${name}, ${title}: ${wide}px of sideways scroll`);
    } catch (error) { wrong.push(`${name}, ${title}: ${(error as Error).message.split("\n")[0]}. The page says: ${await said("finding")}`); }
    await page.screenshot({ path: `${out}/${name}-${title.replaceAll(" ", "-")}.png` }).catch((error: Error) => wrong.push(`${name}, ${title}: no screenshot, ${error.message.split("\n")[0]}`));
    process.stdout.write(`${name}: ${title}\n`);
  };

  await check("first", () => page.goto(url), /13 cells.*3,371\.89/s);
  await check("other number", () => press("#other"), /Back to 57,240/);
  await check("all rows", async () => { await press("#other"); await press("#fold"); }, null);
  await page.evaluate(() => {
    const grid = document.getElementById("grid")!, seen = { left: 0, took: 0 };
    Object.assign(window, { seen });
    new MutationObserver(() => {
      if (grid.classList.contains("arriving")) seen.left ||= performance.now();
      else if (seen.left && !seen.took) seen.took = performance.now() - seen.left;
    }).observe(grid, { attributeFilter: ["class"] });
  });
  await check("speed", () => press("[data-case=speed]"), /alphabetical.*4,510/s);
  // The light needs 260 ms to reach the cells. Less means that something cut it short.
  const took = await page.evaluate(() => (window as unknown as { seen: { took: number } }).seen.took);
  if (!reduced && took < 240) wrong.push(`${name}, speed: the light took ${Math.round(took)} ms to arrive, so it was cut short`);
  await check("total row", () => press("[data-case=shooting]"), /total row counted.*33/s);
  await check("cannot tell", () => press("[data-case=kickboxing]"), /can.t tell/i);
  await check("behind it", async () => { await press("#more"); await page.waitForSelector("#detail[open]"); }, null);
  await page.keyboard.press("Escape");
  await check("whole answer", async () => { await press("[data-case=shooting]"); await page.waitForTimeout(800); await press("#paste"); await page.fill("#answer-text", "In 2013, 66 gold, 66 silver and 64 bronze medals were won."); await press("#use-answer"); }, /one slip/);
  await check("question", async () => { await press("[data-case=orders]"); await page.waitForTimeout(800); await page.fill("#claim", ""); await page.fill("#question", "average sales by country"); await page.press("#question", "Enter"); }, /1 of \d+ groups/);
  await check("column menu", async () => { await press(".head .th.number"); await page.waitForSelector("#menu:popover-open"); }, null);
  await page.keyboard.press("Escape");
  await check("own table", async () => { await press("#open"); await page.fill("#paste-table", PASTED); await press("#use-table"); await page.waitForSelector("#opener:not([open])", { state: "attached" }); await page.fill("#claim", "5,900"); }, /total row/);
  await check("100,000 rows", async () => { await press("[data-table=earthquakes]"); }, /magnitude.*Japan/is);
  step = "scrolling";
  const pace = await page.evaluate(async () => {
    const scroller = document.querySelector(".scroller")!, spent: number[] = [];
    for (let i = 0; i < 120; i++) {
      await new Promise(requestAnimationFrame);
      const start = performance.now();
      scroller.scrollTop += Math.max(40, (scroller.scrollHeight - scroller.clientHeight) / 300);
      scroller.dispatchEvent(new Event("scroll"));
      void (scroller as HTMLElement).offsetHeight;
      spent.push(performance.now() - start);
    }
    spent.sort((a, b) => a - b);
    return { median: spent[60], p95: spent[114] };
  });
  process.stdout.write(`${name}: main thread while scrolling, ${pace.median.toFixed(1)} ms a frame at the median and ${pace.p95.toFixed(1)} ms at the 95th percentile\n`);
  for (const path of ["evaluation", "nowhere"]) {
    if (path === "nowhere") { page.removeAllListeners("console"); }
    await check(path, () => page.goto(url + path), null);
  }
  await running.close();
}

await drive("chromium-desktop", chromium, "desktop");
await drive("chromium-phone", chromium, "phone");
await drive("webkit-desktop", webkit, "desktop", true);
await drive("webkit-phone", webkit, "phone");
process.stdout.write(`${count ? `${count} things went wrong` : "Every step worked, with no console errors and no sideways scroll"}\n`);
process.exit(count ? 1 : 0);
