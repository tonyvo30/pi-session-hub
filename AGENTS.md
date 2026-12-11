# Working on the pi session hub

Rules for anyone changing this repository, person or coding agent.

## Further reading

Read these after this file, as the task needs them:

- `docs/architecture.md`: modules, runtime flows, state and rendering. Read before any code change.
- `docs/pi-integration.md`: every pi API and undocumented pi behavior the hub relies on, and the
  checklist for upgrading pi. Read before touching anything that talks to pi.
- `docs/testing-and-tooling.md`: what the tests and checks cover, the manual check, and CI. Read
  before adding tests or changing the checks.

Keep them accurate: a change that makes a doc wrong updates the doc in the same commit.

## Checks

Run `npm run check` before every commit. It runs, in order:

- `npm run typecheck`: TypeScript in strict mode against pi's real type definitions.
- `npm run lint`: Biome lint and formatting (`npm run format` applies fixes).
- `npm run check-comments`: the comment rules below.
- `npm run check-duplication`: the rule of three below.
- `npm test`: Node's built-in test runner over `test/**/*.test.ts`.

The same command runs on GitHub for every push and pull request.

## Layout

- `index.ts`: the entry point pi loads; registers `--no-hub`, `/hub`, `/exit` and the startup hook.
- `src/`: one module per concern (hub editor, update check, session text, versions, and so on).
- `test/`: one test file per module.
- `scripts/check-comments.ts` and `scripts/check-duplication.ts`: the comment and rule-of-three checks.
- `docs/`: technical documentation for people and agents working on the code.

Relative imports use the `.ts` extension, so Node can run the files directly and pi's loader can too.
Pi maps `@earendil-works/*` imports to the running pi, so the copy in `devDependencies` is only for
type checking and tests. Keep its version equal to the pi version you test against.

## Comments

Code, names, types and tests explain the code. A comment is allowed only for a constraint the code
cannot show, and `npm run check-comments` enforces the form:

- It starts with one of three tags:
  - `pi-api:` for pi behavior the code relies on that pi's types do not show.
  - `security:` for code that exists to block an attack.
  - `platform:` for operating-system quirks.
- It is at most two lines.
- No block or documentation comments (`/* */`, `/** */`).
- Tool directives (`biome-ignore`, `@ts-expect-error`) are exempt; give their reason in the directive.

Before adding a comment, prefer a clearer name, a type, or a test that fails when the constraint is
broken. No history, no narration, no restating the code. List the current ones with
`git grep -nE "// (pi-api|security|platform):"`.

## Conventions

Only the rule of three is checked automatically; the others are for review.

- Full, self-evident names: `lastUpdated`, not `lu`. Keep only canonical short forms (`r`/`g`/`b`,
  loop `index`, `a`/`b` in a two-argument comparator).
- Names are complete phrases, not fragments ending in a conjunction.
- Rule of three: extract shared code when it appears a third time. Tests may repeat themselves.
  `npm run check-duplication` runs jscpd over `index.ts`, `src/` and `scripts/` (not `test/`) and
  fails when a fragment of 20+ tokens and 3+ lines appears three or more times, including copies that
  differ only in names. Repeated import blocks do not count. It catches copied code, not the same
  logic written differently.
- American English everywhere: code, UI text, docs and commit messages.
