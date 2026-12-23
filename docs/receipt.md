# The receipt

A receipt is a JSON file that says how an answer was reached, in steps small enough for someone else to redo. `verify/verify.ts` redoes them. It has no imports and shares no code with the engine, so a bug in the engine shows up as a mismatch.

```bash
node cli/tablebeam.ts ask medals.csv "total gold" --receipt > receipt.json
node cli/tablebeam.ts verify medals.csv receipt.json
```

It isn't signed. It shows that the arithmetic holds for this table, not who ran it.

## Fields

| Field | Meaning |
|---|---|
| `format` | `tablebeam-receipt/1`. A change that breaks readers gets a new number. |
| `table` | The SHA-256 of `JSON.stringify([headers, ...rows])` in UTF-8, with the number of columns and rows. Cells are the text in the file. |
| `question`, `reading` | What was asked, and what the engine took it to mean. |
| `work` | The calculation, below. |
| `commas` | Columns written with a decimal comma. |
| `read` | Cells the engine had to interpret, such as `3 km` in a column of metres, each with the value it used as a fraction. |
| `result` | The value as a fraction, the name if the question asked which, the text shown, and the value for each group. |

Columns count from 0. Rows count from 1 with the header left out, written as ranges such as `1-12 14`.

## Work

`work.do` is one of `count`, `distinct`, `sum`, `mean`, `median`, `min`, `max`, `value`, `rank` or `groups`, or one of `subtract`, `divide` and `percent` over two smaller pieces of work. Each piece has `rows`:

- `keep` is the rows that went into the arithmetic.
- `where` is the conditions a row had to meet.
- `out` is every row set aside although it met them, with the reason. For a total row the receipt names the rows it adds up, and the verifier adds them up.
- `needs` is the columns that must hold a number.

The verifier tests every row in the table against the conditions. Each one has to be kept, excluded by a condition, or listed in `out`. A row that is none of these fails the receipt, so nothing can be dropped quietly.

## What still rests on trust

The verifier lists what it can't settle alone under `trusted`: the value given to a cell in `read`, and a row set aside only because its label says "Total". Whether `reading` is what the person meant is for the person to say.

It can't yet carry answers that are dates, a share or ratio for every group, conditions on units, or more than 500 groups. The engine says so and gives no receipt.
