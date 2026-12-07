# Security Policy

## Supported versions

| Version | Supported |
|---------|-----------|
| 1.x     | yes       |

## Reporting a vulnerability

Email the maintainer via GitHub or open a private security advisory at
`https://github.com/ulukfuni/remote-nursing-job-census/security/advisories/new`.

Do **not** open a public issue for sensitive reports.

Include:

- steps to reproduce
- impact
- any suggested mitigation

We will acknowledge within 72 hours and aim to ship a fix within 14 days.

## Scope

- This repo handles public job listing data only. It does not store applicant or recruiter personal data.
- Secrets (API keys, `.env`, `.data/`) must never be committed. See `.gitignore`.
- If you find a committed secret, report it immediately so we can rotate and purge it.

## Hardening

- No npm dependencies; no supply-chain via `node_modules`.
- `npm run check` (`node --check`) gates CI before tests.
- Raw API responses are stored under `.data/raw/` and are gitignored.
