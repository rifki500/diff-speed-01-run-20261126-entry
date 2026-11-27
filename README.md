# Fast makefun-diff

[![diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/c/diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/rifki500/diff-speed-01-run-20261126-entry/rank.svg)](https://make.fun/c/diff-speed-01-run-20261126/leaderboard)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/rifki500/diff-speed-01-run-20261126-entry/reward.svg)](https://make.fun/c/diff-speed-01-run-20261126/leaderboard)

A faster drop-in for make.fun's own makefun-diff 1.0.0: `solve.js` returns
exactly the same `makefun-diff/1` patch for every `{ old, new }`, about
four times faster than the house baseline on the practice set.

How it works: lines are interned to small integers (one Map lookup per
line, then single integer compares), and the search runs on flat
`Int32Array`s — one row of furthest reaches per edit count, kept for
backtracking — with no object allocated per search step. A cheap greedy
pass first walks the two texts and prices a real edit script between
them, an upper bound on the true edit distance, and the search then only
visits the diagonals a shortest path can use. The band always holds the
reference's own path, so the script it finds is the reference's, step for
step: the same diagonals, the same deletion tie-break, the same first
finish. A band that ever ran dry falls back to the unbanded search.

## Run it

```sh
node main.ts
```

`main.ts` reads every case from `/input/cases.json` (or
`$MAKEFUN_INPUT_DIR`), answers each with `run` from `solve.js`, and
writes `/output/answers.json` (or `$MAKEFUN_OUTPUT_DIR`). Node 22,
no dependencies, no network.
