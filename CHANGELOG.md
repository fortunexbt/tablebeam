# Changelog

All notable changes to Tablebeam are documented here. The project follows
[Semantic Versioning](https://semver.org/).

## Unreleased

Tablebeam now works backwards. Give it a table and a number, and it finds the calculations that give that number, mistakes included.

- Search backwards from one number, or several from the same answer, over calculations and a catalogue of common mistakes. Each match comes with the chance that it is luck, and when that is high the answer is "can't tell".
- Replace the Python engine with one in TypeScript that has no dependencies and uses exact fractions. The page, the command line, the MCP server and the evaluation all run it.
- Understand conditions, dates, shares, ratios, differences, rankings and questions with a second step. When a question has several readings, list each with its answer and pick none.
- Read currencies, percentages, decimal commas, units and dates in cells. Find total rows by their arithmetic as well as their labels, leave them out and say so.
- Say which few rows decide an answer.
- Write a receipt for an answer, and check receipts with a verifier that shares no code with the engine.
- Add an MCP server with `answer`, `check_claim` and `explain_number`, and a command line.
- Replace the page. It has no Python runtime to download, draws 100,000 rows, and lights the cells behind a number.
- Score the backwards search on recorded wrong values from pandas, SQLite and DuckDB, with held-out tables. The question-answering evaluation in `eval/results.md` is from the Python engine and hasn't been repeated.

Removed: the Streamlit app, its launchers and settings, the Python API server (`/health`, `/ready` and `/api/v1/query`), and model answers over retrieved rows. A local model can still put a question into the table's words. The Docker image now serves the page on the same port, 8501, and its health check is `/healthz`.

## 2.0.0, 2026-07-15

- Add a provider control surface for LM Studio, Ollama, and compatible local servers.
- Add model discovery, selection, server startup, and explicit model-loading controls.
- Keep deterministic table profiling and row retrieval separate from generated answers.
- Add source-row citations, provider-independent tests, Docker support, and a health-checked API.
- Harden the launcher with bounded retries, clear diagnostics, and a Windows entry point.
