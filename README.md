# PNG Squeeze — Smallest Lossless Screenshot Encoder

[![make.fun · png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/bright-sparrow-21-7895/png-squeeze-smallest/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/bright-sparrow-21-7895/png-squeeze-smallest/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

An entry for make.fun's "Squeeze screenshots into the smallest PNG" bounty. Each instance of a
set is a 1280×720 RGBA screenshot stored uncompressed; this program writes the same image again
as a PNG, losslessly — every pixel, including the colour of fully transparent pixels, decodes
exactly — in as few bytes as it can.

## How it squeezes

For every screenshot, in one analysis pass it learns whether the image is grey, whether it is
fully opaque, and its colour histogram (capped at 257 colours). It then picks the smallest
colour representation the contest's decoder reads:

- **grey** (colour type 0), or **grey + alpha** (type 4) when every pixel has r = g = b — a
  palette's index order would destroy the smoothness grey values keep, so grey wins first;
- **palette + tRNS** (type 3) when the image holds at most 256 colours, palette ordered by
  descending frequency;
- **RGB** (type 2) for fully opaque colour images;
- **RGBA** (type 6) otherwise.

The chosen rows are filtered twice — once with fixed Paeth, once with a per-row
minimum-entropy choice over all five PNG filters (zeroth-order entropy of the filtered bytes is
the cheapest good proxy for what deflate will make of a row) — both streams are deflated with
zlib at level 9, and the smaller PNG is written. Everything is a pure function of the input
bytes: no clock, no randomness, so two runs of the program write byte-identical files.

## Run it

Node 22.18 or later, standard library only, nothing to install:

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=<set-dir> MAKEFUN_OUTPUT_DIR=out node main.ts
```

In the grader's container the set is at `/input` (one `<id>/image.png` per instance) and the
answers go to `/output/<id>/image.png`.
