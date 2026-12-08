# Notes for Claude Code sessions

## TypeScript port (browser, no backend)

`ts/` holds the port and the static web app. [`ts/README.md`](ts/README.md) describes the layout, the parity method
and its tolerances; [`ts/web/README.md`](ts/web/README.md) the web app; [`deploy/static/README.md`](deploy/static/README.md)
the static deployment (not live yet: Xuan decides when to switch).

Rules that are easy to break:

- **The Python package `ascal/` is the reference.** Do not change its behaviour. Reference dumps are produced by
  monkeypatching from `ts/parity/`, never by editing `ascal/`.
- **Parity before improvements.** Any change that alters results needs an option, the "never worse" check on every
  frame (`ts/README.md`) and Xuan's approval.
- **Do not commit the multi-camera test-set frames or per-star dumps derived from them.** They have no
  redistribution licence. Point to them with `ASCAL_BENCH_DIR`.
- **Do not touch the public service.** That covers lumaria.allandestars.com/ascal/, the minibox container, the SSH
  tunnel and the EC2 nginx. Ask Xuan first.
- **Language.** Code, comments, commit messages and docs in English. Talk to Xuan in Spanish.

## Python package

- Tests: `pip install -e ".[web,raw,dev]" && pytest`. The tests marked `slow` run full calibrations.
- The pipeline is described in `docs/model.md` and in the module docstrings (`bootstrap.py` and `fast.py` describe
  the cascade).
