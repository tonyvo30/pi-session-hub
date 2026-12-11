# Testing and tooling

What the automated checks cover, what they do not, and how to check the hub by hand.

## Tests

- Node's built-in runner: `npm test` runs `node --test "test/**/*.test.ts"`. Node 22.19+ runs
  TypeScript directly by stripping types, so there is no build step. This is why `tsconfig.json` sets
  `erasableSyntaxOnly` (no enums or parameter properties) and `verbatimModuleSyntax` (type-only imports
  must say `type`).
- Tests import pi from `devDependencies`, so they run against the pi version pinned there.
- One file per module, named `<module>.test.ts`. Tests may repeat setup; the rule of three does not
  apply to them. The comment rules do: test names explain the test.

| File                        | Covers                                                                     |
| --------------------------- | -------------------------------------------------------------------------- |
| `versions.test.ts`          | version ordering, including prereleases and build metadata                 |
| `npm-specs.test.ts`         | spec validation (including injection attempts) and splitting               |
| `session-text.test.ts`      | escape stripping, labels, descriptions, relative times, home paths, filter |
| `session-preview.test.ts`   | finding the last exchange, reading a file's tail, the preview cache        |
| `sessions.test.ts`          | finding sessions by id or prefix; unreadable sessions; renaming            |
| `update-check.test.ts`      | which update notices appear; parsing `npm view` output                     |
| `builtin-commands.test.ts`  | parsing pi's command list; the copy matches the pinned pi                  |
| `notices.test.ts`           | counting new changelog entries                                             |
| `hub-editor.test.ts`        | widths with a preview; row budget; filter; tab; rename; restore            |
| `check-comments.test.ts`    | the comment checker                                                        |
| `check-duplication.test.ts` | the duplication check, including real jscpd runs                           |

`hub-editor.test.ts` builds a `HubEditor` with fake TUI, editor theme and keybinding objects. Extend
those fakes rather than reaching for a real terminal.

### Not covered by tests

Anything that needs a running pi: session switching, `/exit`, the submit handler pi wires onto the
editor, autocomplete, the live theme, and real `npm view` calls. Check these by hand after changing
`index.ts`, `hub-editor.ts`, `sessions.ts` or `update-check.ts`, and after upgrading pi.

## Manual check

1. `pi --help` lists `--no-hub`: the extension loads.
2. Start `pi` in a scratch folder (sessions are stored per directory, so this keeps test sessions
   out of real projects). The hub appears with "no saved sessions for this directory yet".
3. Type a prompt and press enter: it is sent in the current, empty session (this calls the model).
4. `/exit`: a new session starts and the hub shows the previous one. ↑↓ moves the selection, and the
   preview below the list follows it; enter opens it.
5. Type part of a session's name: the list narrows and no row is marked. ↓ picks the top match and
   enter opens it; typing another letter clears the pick, and enter starts a new session instead.
   Text matching nothing points at `/resume`.
6. With the input empty, tab opens pi's session picker showing all folders; esc there returns to the
   hub. ctrl+r on a
   session asks for a new name; enter saves it, and the row shows it at once; esc cancels.
7. In the hub, `/model` opens the model picker, `!echo hi` runs bash, and esc returns to the normal
   editor keeping the typed text.
8. Narrow the terminal to about 30 columns, then shorten it to about 20 rows, with the hub open: it
   must keep drawing, the preview disappears first, and the input box stays on screen.
9. `pi --no-hub` starts without the hub; `/hub` still opens it.

## Checks

`npm run check` runs the type check, Biome, the comment check, the duplication check and the tests,
stopping at the first failure. `AGENTS.md` lists the rules; the design of the two custom checks:

### `scripts/check-comments.ts`

- Uses the TypeScript parser to find comments, so comment-like text in strings, template literals and
  regular expressions is ignored.
- Consecutive `//` lines that each stand on their own line form one comment. A comment after code on
  the same line always stands alone.
- Scans `*.ts` in the root, `src/`, `test/` and `scripts/`.

### `scripts/check-duplication.ts`

- Runs jscpd with `--min-tokens 20 --min-lines 3 --ignore-identifiers` over `index.ts`, `src/` and
  `scripts/`. `test/` is not scanned.
- jscpd reports pairs. The script joins pairs that share or overlap a location into groups and fails
  on a group of three or more.
- A clone with fewer than three lines outside import declarations is ignored, because import blocks
  repeat across modules by nature.
- jscpd 5 is a native program installed per platform through optional dependencies; the lockfile
  includes every platform, so `npm ci` works on Linux and Windows alike.
- Lower thresholds were tried: at 15 tokens, short unrelated `if … return` lines already form groups
  of three.

## Repository and CI

- The repository uses SHA-256 object IDs. Git has supported them since 2.29; this repository is
  developed with 2.51. Tools that assume SHA-1 fail;
  `actions/checkout` is one, so the workflow checks out with plain git commands
  (`git init --object-format=sha256`, then fetch and check out `GITHUB_SHA`).
- `.github/workflows/check.yml` runs `npm ci` and `npm run check` on Ubuntu and Windows with Node 22,
  for every push and pull request.
- `.gitattributes` forces LF line endings. Without it, git on Windows checks files out with CRLF and
  Biome's formatter check fails.
- The workflow's results are public: `https://github.com/tonyvo30/pi-session-hub/actions`.
