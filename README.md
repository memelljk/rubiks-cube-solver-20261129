# Rubik's Cube Solver — two-phase, short solutions

An original implementation of Herbert Kociemba's two-phase algorithm
(https://kociemba.org/cube.htm) in a single `main.ts` (Node 22, no
dependencies). It reads the 10 cubes of a set from `/input/<id>/cube.txt`
(54-letter Kociemba facelet strings) and writes short solutions to
`/output/<id>/solution.txt`.

How it beats a first-solution two-phase search:

- Phase 1 drives the cube into the subgroup `<U, D, R2, F2, L2, B2>`; phase 2
  solves inside it. Both phases use iterative deepening with pruning tables
  (flip/twist × slice, corner/edge × slice × parity) built at runtime.
- Instead of stopping at the first solution, the search keeps the shortest
  solution found within a fixed node budget (10,000,000 search nodes per
  cube), so it typically answers in ~19–20 moves on 16–18-move scrambles.
- Fully deterministic: the budget counts search nodes, never the wall clock;
  no randomness, no environment input, no network. Two runs on one set write
  identical bytes.
- A fallback chain (22 → 24 → 26 moves) guarantees every instance is always
  answered with a valid solution.

Local check (practice set from the kit): score 653,831 vs the house baseline
two-phase 1.0.0 at 564,967, average solution length 19.7 moves.

Run locally:

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## Attribution

The two-phase algorithm is Herbert Kociemba's (public algorithm, see
https://kociemba.org/cube.htm). This code is an original implementation
written for this entry; it is not copied from any existing solver.
