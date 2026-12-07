# Notes for Claude Code sessions

## Current project: TypeScript port (browser, no backend)

Start here, in this order:

1. [`docs/port-ts/PLAN.md`](docs/port-ts/PLAN.md): goals, rules, method, tolerances and phases.
2. [`docs/port-ts/STATUS.md`](docs/port-ts/STATUS.md): where the work stands. Continue from the phase in progress
   and update the file before ending the session.
3. [`docs/port-ts/feasibility/`](docs/port-ts/feasibility/README.md): baseline measurements and the scripts that
   produced them.

Rules that are easy to break:

- **The Python package `ascal/` is the reference.** Do not change its behaviour. Reference dumps are produced by
  monkeypatching from `ts/parity/`, never by editing `ascal/`.
- **Parity before improvements.** Any change that alters results needs an option, the "never worse" check on every
  frame (PLAN §4.4) and Xuan's approval.
- **Do not commit the multi-camera test-set frames or per-star dumps derived from them.** They have no
  redistribution licence. Point to them with `ASCAL_BENCH_DIR`.
- **Do not touch the public service.** That covers lumaria.allandestars.com/ascal/, the minibox container, the SSH
  tunnel and the EC2 nginx. Ask Xuan first.
- **Language.** Code, comments, commit messages and docs in English. Talk to Xuan in Spanish.

## Python package

- Tests: `pip install -e ".[web,raw,dev]" && pytest`. The tests marked `slow` run full calibrations.
- The pipeline is described in `docs/model.md` and in the module docstrings (`bootstrap.py` and `fast.py` describe
  the cascade).
