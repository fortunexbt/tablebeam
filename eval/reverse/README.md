# Working backwards from a number

Give `engine/reverse` a table and a number. It looks for calculations over the table that give that number, with common mistakes included, and says how easily a match that simple could be luck. A match shows what the number is consistent with. It can't show what a person or a model did.

```ts
import { explain } from "../../engine/reverse/index.ts";
explain({ table: { columns, rows }, claimed: "9,876", question: "what was the highest number of fans in attendance?", budgetMs: 200 });
```

`claimed` takes a list when one answer held several numbers. They then have to fit under one slip.

## Method

The search tries counts, sums, averages, medians, extremes, filters on one value, groups, shares, ratios, differences and single cells. It combines them with 28 slips, from a total row counted as data to a file cut off at a round number of rows. [`program.ts`](../../engine/reverse/program.ts) lists them all.

- **Cost.** Each program costs what it takes to describe, in bits. Choosing one of eight columns costs three. The costs of the slips are our judgement.
- **Question.** The forward engine's parser reads the question. It accounts for every word or gives nothing back. If it can read the question, the calculation asked for costs nothing and departures from it are charged. Otherwise the search uses the table and the number alone. No word of a question is scored as a hint.
- **Arithmetic.** The search works in floating point, then repeats every match in exact fractions before reporting it. An average of ratios over more than 200 rows is held to 60 decimal places.
- **Rounding.** A claim matches any value it could have been rounded from. `7.77` matches 7.774 and not 7.776. A number cut off instead of rounded counts as a slip.
- **Chance.** Every value the search reaches is compared with the numbers the claim might have been, which have the same sign, decimals and trailing zeros and lie between half and twice its size. The share of those that some program of equal or lower cost would match is the stated chance.
- **Can't tell.** Above a stated chance of 0.1 the report opens with "Can't tell" and lists what it found as possibilities.

## Test data

[`causes.py`](causes.py) labels the wrong values that pandas, SQLite and DuckDB returned in [`eval/results.json`](../results.json). It repeats each engine's documented behaviour on the CSV and takes the smallest set of behaviours that gives the recorded value. It imports nothing from the search. No wrong value was left without a label. It sets aside 188 records, 35 where SQLite returned an empty string and the rest where the engine returned the right number as text.

Tables are split by a hash of their name, 40% for development and 60% held out, fixed in a commit made before the search was written. The three CSVs with difficult number formats all fell in the held-out part. The engine did not change after its first scored run on the held-out part, although three held-out cases had been used to find a slow loop. That part still isn't blind: the kinds of error in it were visible in `eval/results.md` when the slips were chosen, and the labels were counted by kind.

A result counts as right only if the operation, the column, the filter and the whole set of slips match the label.

## Results

Held-out WikiTableQuestions errors, 133 recorded wrong values from 61 different question and value pairs, with 95% Wilson intervals. [`results.json`](results.json) holds every miss.

| Question given | Cause ranked first | In the first three | Answered | Right when answered |
|---|---|---|---|---|
| None | 77.4% (69.6 to 83.7) | 85.7% (78.8 to 90.7) | 60.2% (51.7 to 68.1) | 73 of 80, 91.3% (83.0 to 95.7) |
| Original wording | 80.5% (72.9 to 86.3) | 88.7% (82.2 to 93.0) | 65.4% (57.0 to 73.0) | 80 of 87, 92.0% (84.3 to 96.0) |
| Documented wording | 100% (97.2 to 100) | 100% (97.2 to 100) | 69.2% (60.9 to 76.4) | 92 of 92, 100% (96.0 to 100) |

The three engines often return the same wrong value, so the rows aren't independent. Counting each pair once, the cause came first for 46, 48 and 61 of 61. The documented wording names the operation and the column, which leaves only the slip to find.

The remaining figures come from earlier runs with the same slips and costs. They had a five-second limit on a busy machine, which may have cut some searches short, and they aren't in `results.json`.

- **Three difficult CSVs, held out.** The cause came first for 22 of 31 values without a question and 31 of 31 with the documented wording. A later run on a busier machine got 19 of 31 without a question.
- **Injected slips, development tables only.** [`inject.py`](inject.py) makes wrong answers on real tables. The cause came first for 168 of 210 without a question and 301 of 335 with one. These are errors we made, not recorded ones.
- **Language models.** [`gbdi.py`](gbdi.py) prepares 1,097 different wrong numbers from the [GBDI results](https://github.com/645-t/GBDI-ICLR-2027) (MIT, over RADAR-T tables, CC BY 4.0). No cause is on record, so this only shows coverage. The search answered for 15.2% and named a slip for 2.6%. It also answered for 6.1% of matched numbers with nothing behind them. Most of these questions need several steps, which the search doesn't cover.

## Calibration

1,188 made-up numbers for 198 development calculations, without a question. Each has the decimals and trailing zeros of the true answer and lies between half and twice its size.

| Stated chance at or below | Share of made-up numbers |
|---|---|
| 0.02 | 0.1% |
| 0.05 | 0.9% |
| 0.1 | 4.3% (3.3 to 5.6) |
| 0.2 | 8.7% |
| 0.5 | 27.5% |
| 0.75 | 53.8% |

The stated chance is cautious here, at about twice the observed rate near the 0.1 cut-off. Six of the 1,188 (0.5%) were blamed on a slip. Changing one digit of a true answer got past the cut-off for 6.6% of 396 numbers. Calibration on the held-out tables hasn't been run.

## Speed

Processor time for a full search, including reading the table, over the 23 WikiTableQuestions tables of 100 to 600 rows was 10 ms at the median, 69 ms at the 95th percentile and 110 ms at most. The 8,418-row Treasury file took about 650 ms, and a made-up table of 100,000 rows about 3 seconds. Long tables report after each column. Elapsed time is longer on a busy machine.

## Known failures

- Small counts fit too many calculations. `10` for the total that should be 5 (nt-871) ranks fourth without a question.
- Two columns can give the same figure. `Cancelled` (nt-4671) and `17,770` (nt-7463) are pinned confidently on the wrong column or operation.
- Medians of numbers compared as text are only tried when the question asks for a median.
- Groups that differ only in accents or punctuation are treated as one, so an average over groups split by spelling is missed.
- Not finished: held-out scores for injected slips, several numbers at once, right answers and the 401 grouped values. The slips for signs, units, headings, scale, percentages, repeats kept and off by one have unit tests at most.

## Reproduce

```bash
python3 eval/reverse/causes.py
python3 eval/reverse/inject.py
node eval/reverse/measure.ts test wtq --write
python3 -I eval/reverse/gbdi.py <empty folder>
node eval/reverse/measure.ts test gbdi --gbdi=<that folder> --write
```

`gbdi.py` records the commit and the SHA-256 of both files. They were downloaded on 23 December 2026.
