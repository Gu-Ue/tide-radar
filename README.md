# tide-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/Gu-Ue/tide-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/Gu-Ue/tide-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Tide Radar — a token launch radar: 200 pre-token protocols ranked by implied value, with a farm plan for each, from a frozen DefiLlama snapshot (2026-11-14). The board covers all 40 watchlist protocols plus the 160 highest-implied pre-token protocols below the floor. Implied value is derived from the snapshot's own figures (TVL, 7-day growth, age, chain breadth) — never a hardcoded list of names — and every row carries 5 concrete farm steps with costs and time, plus risk signals.

## Run it

```sh
MAKEFUN_OUTPUT_DIR=out node main.ts
```

The program reads the sealed snapshot the grader mounts at `/input/snapshot.json`. For a local run, pass `--input <snapshot.json>`.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
