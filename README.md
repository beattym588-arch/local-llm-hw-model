# local-llm-hw-model

A small static site that estimates how fast local LLMs run on used and budget hardware:
decode tok/s, time to first token, and many-session throughput, for every system × model pair.

It is a port of the "Local LLM System Options Model" Google Sheet. The sheet stays the place to
**enter data** (systems, models, RAM prices, assumptions); the math lives here as tested JavaScript.

## How it fits together

```
Google Sheet (inputs)  --sync-->  data/*.csv  -->  src/model.js  -->  index.html (GitHub Pages)
                                     |
                                git history = price history
```

| Path | What it is |
|---|---|
| `src/model.js` | The performance model. Pure functions; a line-for-line port of the sheet's Models, Systems and Grid formulas. |
| `src/data.js` | CSV parsing. Columns are matched by the sheet's header text, so column order doesn't matter. |
| `src/app.js`, `index.html`, `src/style.css` | The page: heatmap matrix, one-model table, RAM prices. Assumptions are adjustable and kept in the URL hash, so a link reproduces a view. |
| `data/` | The current inputs, written by the sync. |
| `scripts/sync-sheet.mjs` | Pulls the sheet's tabs as CSV, validates them, writes `data/`. |
| `test/` | `model.test.js` checks the port against numbers read from the sheet's Matrix tab (all 308 UC1 cells plus TTFT, UC2 and costs) using a frozen fixture. `data.test.js` sanity-checks whatever is in `data/`. |

## The model in one paragraph

Decode is memory-bound. Each step reads the always-hot weights, the routed experts the batch touches
(share `1 − (1 − a)^B` for `B` sessions, where `a` is the share one token touches) and the KV cache.
These are placed in the fast tier (VRAM or unified memory) in that priority, with the rest in system RAM;
step time is bytes / effective bandwidth per tier, or compute time if larger, plus link time and fixed
overheads. Tensor parallel divides bytes by N and adds two all-reduces per layer. Prefill is the slowest
of GPU compute, streaming RAM-resident weights over PCIe once per micro-batch, or the CPU computing its
own experts. Estimates, not benchmarks: big MoE models came out about 1.5–1.7× optimistic against the
one real measurement checked (GLM on a DGX Spark).

## Run locally

```sh
npm test            # node 20+
npm run serve       # then open http://localhost:8000
```

## Updating data

1. Edit the Google Sheet (e.g. a new price in the **RAM Prices** tab).
2. Run the **Sync data from the Google Sheet** workflow from the Actions tab (it also runs daily).
   It commits changed CSVs and redeploys the site. Locally: `npm run sync`.

The sync needs the sheet shared as **Anyone with the link: Viewer**. Nothing in it is private
(prices, model sizes, hardware specs), but note that link sharing makes it readable by anyone who has the URL.

## One-time setup

- Settings → Pages → Source: **GitHub Actions**.
- Settings → Actions → General → Workflow permissions: **Read and write** (lets the sync commit).

## Changing the math

Edit `src/model.js`, then make the tests pass. If the change is intentional and moves the numbers,
re-read the sheet's Matrix tab after making the same change there (or decide the sheet is retired) and
update the expected values in `test/model.test.js`.
