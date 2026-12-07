# Contributing

## Quickstart

```sh
git clone https://github.com/ulukfuni/remote-nursing-job-census.git
cd remote-nursing-job-census
node --version  # 22.9+
npm test        # offline
npm run check   # syntax
npm run demo    # fixture report
npm run plan    # request estimate
```

Live runs need keys (never commit them):

```sh
cp .env.example .env
# set SEARCHAPI_API_KEY, optional JOBBOARDLY_API_KEY
npm run census   # 4-API sweep -> .data/
npm run board    # optional Jobboardly export
npm run analyze  # -> .data/report.{json,md}
```

## Project rules

- **No dependencies.** Node stdlib only. If you need a lib, make the case in an issue first.
- **No secrets.** `.data/` and `.env` are gitignored. CI runs offline.
- **Reproducibility.** Query matrix in `queries.mjs` is fixed for the published snapshot. If you change it, document why and keep the snapshot numbers stable unless a code fix requires regeneration (then regen `results/` and call out the diff).
- **Descriptions are not committed.** Use `stripHtml` and truncate; never commit full job descriptions.

## Tests

- `npm test` runs `test.mjs` + `test-collector.mjs` + `test-first-party.mjs` — all offline, no network, no `.data/` required.
- `npm run check` runs `node --check` on every `*.mjs` file. CI runs it before `npm test`.
- Keep tests deterministic. Use a fixed `now` and temp dirs (see `test-first-party.mjs`).

## Style

- ESM (`type: module`), no transpilation.
- Keep `analyze.mjs` normalizers and `lib.mjs` helpers dependency-free and testable.
- Prefer boring, explicit code over clever abstractions.

## PRs

- Small, focused diffs. One concern per PR.
- Update `README.md` and `docs/METHOD.md` if you change inclusion, dedupe, or pay logic.
- Run before pushing:
  ```sh
  npm run check
  npm test
  npm run demo
  npm run plan
  ```
