# Tablebeam

Give Tablebeam a table and a number an AI told you. It finds the calculations that give that number, common mistakes included, says how easily the match could be luck, and shows the cells.

**Zero dependencies.** The engine, the page, the command line and the MCP server import no packages, only Node's own modules and Tablebeam's own files. TypeScript, esbuild, ESLint and Playwright build and test it, and none of them ship.

[![A sales table with the number 57,240 above it. Light falls from the number onto 13 outsized orders, and the average without them, 3,371.89, stands beside it.](docs/desktop.png)](https://tablebeam-eight.vercel.app)

That screenshot is a real case. Four AI models were asked for the average order in a sales table and answered 57,240. The arithmetic is right. But 13 outsized orders, planted in this copy by the benchmark that asked the question, carry 95% of the total. Without them the average is 3,371.89.

Try it at [tablebeam-eight.vercel.app](https://tablebeam-eight.vercel.app). Everything runs in your browser and nothing is uploaded. Open a CSV, paste cells, or use a Google Sheet that anyone with the link can view.

## What it does

**Works backwards from a number.** It runs thousands of small calculations over the table and keeps the ones that round to the number you gave. They include mistakes: a total row added in, numbers sorted as text, a row counted twice, only the first rows read, a cell skipped because of its commas. Paste a whole answer and its numbers are explained together, under one mistake.

**Says when it can't tell.** Small round numbers match many things. Each match comes with the chance that a number of that size would match something as simple by luck. When that is above 1 in 10, it says so and gives the matches as possibilities.

It says a number is *consistent with* a calculation. It can't know what an AI did, and a model that writes a number without running anything may have done no calculation at all.

**Answers questions exactly.** `average sales by country where year is 2004`, `share of gold where nation is Peru`, `team with the most points`. Values are exact fractions until they are shown. Total rows, blanks and cells it can't read are left out and named. A question with two readings gets both answers and no pick. A question it doesn't understand is refused.

**Writes a receipt.** An answer can be saved with every step and every row that was left out. A [separate verifier](verify/verify.ts), which shares no code with the engine, redoes it from the table. [The format](docs/receipt.md) is small.

## For an AI agent

The MCP server lets an agent check a number before it says it. It needs Node 24 and runs on your computer.

```json
{ "mcpServers": { "tablebeam": { "command": "node", "args": ["/path/to/tablebeam/cli/tablebeam.ts", "mcp"] } } }
```

- `answer` gives an exact answer with the cells used and a receipt, or every reading if there are several.
- `check_claim` compares a number with the exact answer, and explains the difference.
- `explain_number` works backwards from one number or several.

## Run it

```bash
git clone https://github.com/fortunexbt/tablebeam.git
cd tablebeam && npm ci
npm start                       # the page, on http://127.0.0.1:8501
node cli/tablebeam.ts explain web/data/shooting.csv 66 --question "total gold medals"
node cli/tablebeam.ts ask web/data/shooting.csv "nation with the most silver"
```

`npm ci` fetches only the build and test tools. npm runs none of their install scripts and picks no version younger than 7 days.

To let a local model put your question into the table's words, set `LLM_BASE_URL` (LM Studio, Ollama or anything that speaks the OpenAI format) and optionally `LLM_MODEL` before `npm start`. The model gets the question and the column names. The engine still does the work, so the model can't put a number on the page. `docker build -t tablebeam . && docker run -p 8501:8501 tablebeam` serves the same page.

## How far to trust it

pandas, SQLite and DuckDB gave wrong answers to real [WikiTableQuestions](https://github.com/ppasupat/WikiTableQuestions) questions, and each wrong value was traced to what the program does with the file. [`eval/reverse/`](eval/reverse/) gives the search the table and the wrong number and hides the cause.

On tables held out while it was built, the true cause ranked first for 77.4% of the errors: 103 of 133 recorded values, or 46 of the 61 distinct ones, since the three programs often agree. It was in the first three for 114 of 133. The search was sure enough to answer 80 times and right in 73 of those. Given the question in its original words, the cause ranked first for 107 of 133, or 48 of 61 distinct.

AI models are a harder case. On 1,097 wrong numbers from language models, published by GBDI with no cause on record, it answered for 15.2%, against 6.1% for made-up numbers of the same shape. Whether those explanations are the true ones is unknown. That run isn't in `results.json`; the [evaluation notes](eval/reverse/README.md) say how to repeat it.

There is no held-out score for several numbers at once, correct answers, grouped values or the stated chances, and none for the exact answers on questions in people's own words. `eval/results.md` is from the previous Python engine and is kept for the wrong values it records.

The main limits:

- It only finds calculations it knows: one or two steps over one table. It can't see a join, a formula across several tables, or a wrong cell in your data unless that cell stands far apart.
- Two mistakes that give the same number look the same, and small counts are often ambiguous.
- Questions have to name the table's columns. Most questions in people's own words are refused.
- A receipt shows that the arithmetic holds for this table. It isn't signed.

## Work it builds on

[AggChecker](https://arxiv.org/abs/1804.07686) (2019) had the idea of running many candidate queries and keeping those that match a claimed number, to check articles against data. [Proof-Carrying Numbers](https://arxiv.org/abs/2509.06902) (2025) had the idea of a verifier that marks a model's numbers against their source. Tablebeam looks for the mistake as well as the intended calculation, and puts a chance on each match. [CEDAR](https://www.vldb.org/pvldb/vol18/p4492-jayasekara.pdf) and [REGAL](https://www.vldb.org/pvldb/vol10/p1394-tan.pdf) are close too. I know of no other open tool that names the mistake behind a bare number, and I'd like to hear of one.

## Data

The tables on the page come from [RADAR](https://huggingface.co/datasets/kenqgu/RADAR) (CC BY 4.0) with the answers published by [GBDI](https://github.com/645-t/GBDI-ICLR-2027) (MIT), from [WikiTableQuestions](https://github.com/ppasupat/WikiTableQuestions) (CC BY-SA 4.0), the [USGS earthquake catalogue](https://earthquake.usgs.gov/fdsnws/event/1/), the [NASA Exoplanet Archive](https://exoplanetarchive.ipac.caltech.edu/) and [Palmer penguins](https://allisonhorst.github.io/palmerpenguins/) (CC0). `node scripts/data.ts` rebuilds them and checks their hashes. The typeface is [Anek](https://github.com/EkType/Anek), under the SIL Open Font License.

If Tablebeam is useful to you, you can [support this project](https://fortunexbt.com/support).

MIT licence. [Changelog](CHANGELOG.md).
