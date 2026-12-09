[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/Enowsh/token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/Enowsh/token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

# Token Radar — pre-token protocols ranked by implied value

A radar for protocols that record no token yet: it reads a sealed DefiLlama
snapshot (758 protocols, as of 2026-11-14), ranks the ones that could still launch
a token by an implied value, and gives every ranked protocol a seven-step farm
plan with costs and times.

## The model (radar-2)

One function scores every row, from the snapshot's own figures only. No protocol
name is special-cased and no row is hand-picked.

```
implied = round( tvl_usd x 0.22 x growth x maturity x chain breadth )
```

- **growth**: `1 + clamp(change_7d, -60, 120) / 100 x 0.5` when rising,
  `x 0.8` when falling (a fall hurts more than a rise helps), `x 0.95` when the
  seven-day change is unreported. A wild weekly print is clamped before it can
  buy a rank.
- **maturity**: `0.6 + min(age_days, 1095) / 1095 x 0.4`, where age is the time
  since DefiLlama first listed the protocol; an unlisted age uses 365 days.
- **chain breadth**: `min(1.3, 1 + (chains - 1) x 0.05)`.

The board covers all 40 watchlist protocols (TVL at or above $50M, no token on
record) plus every rankable pre-token protocol below that floor, by TVL — 226
rows in all. Rankable means pre-token, not a CEX, and not a versioned pool.
Protocols whose token already trades are set aside in a separate Live token view
with their market caps, the market's own values, never a model's.

Implied value is a model, not a promise: it says what a token would be worth if
the protocol kept its record, never whether or when one is issued. A protocol
that records no token may still have one its DefiLlama record does not carry.

## The dashboard

`dashboard/` is a static page with no network: `index.html`, `app.css` and
`app.js` read `data.js`, which `main.ts` writes from the same board. It is
searchable, filterable by category and chain, sortable by implied value, TVL,
growth, age and name, and every row opens a detail view with the model's own
inputs (TVL, growth, age, chains, the three multipliers) and the seven-step
farm plan. The farm plan is derived from the protocol's category, chains, TVL
and age: a fresh wallet, the category's main action with a capital sized to TVL,
one qualifying action a week, a second feature used once, a hold of 30–60 days,
a claim check on the protocol's own page, and a farm log.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
```

`main.ts` (Node 22, standard library only) writes `board.json`, `data.js`,
copies `dashboard/` and `screenshots/` into the output directory, and writes
`dossier.json` with the vendored `vendor/makefun-board.ts` library. It runs
twice in the grader and both runs must write the same bytes: nothing depends
on time, randomness or the environment.

## Files

- `main.ts` — entrypoint: read the snapshot, build the board, write the outputs.
- `lib/model.ts` — the radar-2 model, the farm plans and the snapshot parser.
- `vendor/makefun-board.ts` — make.fun's dossier library, copied from the kit.
- `dashboard/` — the static page (index.html, app.css, app.js).
- `screenshots/` — three screenshots of the dashboard: the board, a detail view
  and a filtered view, rendered from the real ranked data at 1440x900.
