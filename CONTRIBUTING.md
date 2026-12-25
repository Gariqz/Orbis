# Contributing to Orbis

Thanks for helping improve Orbis! Contributions—bug fixes, tests, docs, and focused improvements—are welcome at [Gariqz/Orbis](https://github.com/Gariqz/Orbis).

## Getting started

See the [development runbook](./docs/operations/00_development.md#first-checkout) for full prerequisites, or run:

```bash
vp i
vp run dev
```

## Pull requests

- **Keep changes focused**: fix one issue or ship one cohesive change per PR, including any needed contract, server, client, test, and doc updates.
- **Describe how you tested**: note what you changed, how you verified it, and what you observed. For UI changes, attach before/after screenshots (or a short clip for motion/timing changes) to the PR rather than committing assets.
- **Run local checks before pushing**:

```bash
vp run check:changed
```

For targeted iteration during development, run `vp test run <files>` and `vp run typecheck`.

## Issues and discussions

- Report bugs in [GitHub Issues](https://github.com/Gariqz/Orbis/issues) with reproduction steps and logs where helpful.
- Search existing issues and open PRs first to avoid duplicate work.

## License and branding

Source code in this repository is licensed under the [MIT License](./LICENSE). See [TRADEMARK.md](./TRADEMARK.md) for branding and attribution guidelines.
