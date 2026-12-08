# Contributing to SapCode

Thank you for your interest in SapCode!

## License & Developer Certificate of Origin (DCO)

SapCode is licensed under the **Apache License 2.0**. Every commit must include a Developer Certificate of Origin sign-off (`git commit -s`):

```text
Signed-off-by: Your Name <you@example.com>
```

By signing off, you certify that you have the right to submit the work under the Apache-2.0 license (see [developercertificate.org](https://developercertificate.org/)).

## Engineering Standards

- **Strict TypeScript:** All TypeScript code compiles with `strict: true`, `noUncheckedIndexedAccess: true`, and `exactOptionalPropertyTypes: true`. Do not use `any` across domain or IPC boundaries.
- **Module Boundaries:** `packages/*` must never import `electron`; `packages/contracts` must remain runtime-I/O-free; enforce boundaries with `pnpm check:boundaries`.
- **Official Integrations Only:** Never add credential scraping, unauthorized OAuth token harvesting, or closed binary wrappers.
- **Real Tests Required:** Add deterministic unit or integration tests for every behavioral change and run the full verification suite before opening a PR:

```bash
pnpm check:boundaries
pnpm lint
pnpm typecheck
pnpm build
pnpm test
pnpm test:rust
```
