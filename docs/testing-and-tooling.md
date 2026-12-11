# Testing and tooling

What the automated checks cover, what they do not, the end-to-end driver, and how to check the hub by
hand.

## Tests

- Node's built-in runner: `npm test` runs `node --test "test/**/*.test.ts"`. Node 22.19+ runs
  TypeScript directly by stripping types, so there is no build step. This is why `tsconfig.json` sets
  `erasableSyntaxOnly` (no enums or parameter properties) and `verbatimModuleSyntax` (type-only imports
  must say `type`).
- Tests import pi from `devDependencies`, so they run against the pi version pinned there.
- One file per module, named `<module>.test.ts`. Tests may repeat setup; the rule of three does not
  apply to them. The comment rules do: test names explain the test.

| File                        | Covers                                                                      |
| --------------------------- | --------------------------------------------------------------------------- |
| `versions.test.ts`          | version ordering, including prereleases and build metadata                  |
| `npm-specs.test.ts`         | spec validation (including injection attempts) and splitting                |
| `session-text.test.ts`      | escape stripping, labels, short ages, relative times, home paths, filter    |
| `session-tree.test.ts`      | fork nesting and prefixes, ordering, unlisted parents, Windows paths, loops |
| `session-preview.test.ts`   | finding the last exchange, reading a file's tail, the preview cache         |
| `sessions.test.ts`          | finding sessions by id or prefix; unreadable sessions; renaming; deleting   |
| `update-check.test.ts`      | which update notices appear; parsing `npm view` output                      |
| `builtin-commands.test.ts`  | parsing pi's command list; the copy matches the pinned pi                   |
| `notices.test.ts`           | counting new changelog entries                                              |
| `hub-state-probe.test.ts`   | the `PI_HUB_STATE` snapshot file: disabled, written, deduplicated           |
| `hub-editor.test.ts`        | widths; row budget; filter and picking; page keys; tab; rename; restore     |
| `check-comments.test.ts`    | the comment checker                                                         |
| `check-duplication.test.ts` | the duplication check, including real jscpd runs                            |

`hub-editor.test.ts` builds a `HubEditor` with fake TUI, editor theme and keybinding objects. Extend
those fakes rather than reaching for a real terminal.

### Not covered by unit tests

Anything that needs a running pi: session switching, `/exit`, the submit handler pi wires onto the
editor, autocomplete, pi's pickers and resizing. `npm run e2e` covers these (see below). Neither
covers the live theme's colors, real `npm view` calls, a real model, or the key encodings of real
terminals; check those by hand after changing `theme.ts` or `update-check.ts`, and after upgrading pi.

## End-to-end tests and the driver

`npm run e2e` runs `e2e/**/*.e2e.test.ts`. Each scenario starts the pinned pi
(`node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js`, run with the current Node) in a
pseudo-terminal and drives it with keystrokes, as a person would. Together the scenarios cover the
manual check below, steps 1 to 9.

### The driver (`e2e/driver/`)

It knows nothing about the hub, so it can drive pi with any extension:

- `pi-terminal.ts`: `PiTerminal` runs a command in a pseudo-terminal (`node-pty`) and feeds the output
  to a headless terminal emulator (`@xterm/headless`), whose replies to terminal queries go back to
  pi. `type`, `press` (named keys, sent as legacy escape sequences), `resize`, `screenText`,
  `waitForScreen`, `waitForScreenWithout`, `waitForQuiet` and `waitForExit`. A wait that times out
  throws with the last screen. `waitForQuiet` counts input as activity, so it never returns before pi
  has had a quiet period to react to the last keystroke.
- `pi-sandbox.ts`: `createPiSandbox` makes a temporary folder with an agent folder (pointed to by
  `PI_CODING_AGENT_DIR`, with a minimal `settings.json`) and a workspace to run pi in. pi inherits
  only an allowlist of system variables (`inheritedEnvironment`): no API keys, tokens or `PI_*`
  settings reach it, so it cannot call a real model with your credentials. `launchPi` starts pi there with `--offline`, `--no-extensions`,
  `--no-skills`, `--no-prompt-templates`, the given extensions and the fake model. Nothing in
  `~/.pi` is read or written. A failed removal of the sandbox only warns, so it cannot hide a test's
  own failure.
- `fake-model-extension.ts`: registers pi's faux provider as `fake-provider/fake-model`, which
  answers every prompt with `Fake reply to: <prompt>`, so no test calls a real model. A prompt that
  starts with `[slow]` gets no answer until pi aborts the request (or a minute passes), which keeps pi
  busy for as long as a scenario needs.
- `piArguments` is pi's command line for a sandbox, shared by `launchPi` and print-mode scenarios.

`pi-terminal.e2e.test.ts` tests the driver's terminal on its own, with short Node scripts in place of
pi: waits that succeed, time out (with the last screen) or stop early when the program exits; quiet
periods with continuous output and after input; exit codes; resizes reaching the program; keys
reaching its input; and `stop()` after a program ran, exited on its own, or crashed.

### The hub's scenarios

- `hub-run.ts`: `startHub` launches pi with the hub in a sandbox, with `PI_HUB_STATE` set (after
  deleting any state file left by an earlier run in the same sandbox), and `waitForState` polls that
  file. `createSessionFromHub` types a prompt in the hub, waits for the
  reply, and `/exit`s back to the hub, which is how scenarios make sessions.
- `hub.e2e.test.ts`: one test per behavior, each in its own sandbox. Assert on the hub state where it
  says what is needed (mode, filter, selection, matches, preview), and on the screen for what only the
  screen shows (pi's pickers, replies, the layout).
- `hub-lifecycle.e2e.test.ts`: the paths through `index.ts` and the hub's edges: `/exit` in an empty
  session, `/quit` with the hub open, a new session canceled by an extension (for `/exit` and for a
  prompt typed in the hub), `/hub` while pi is answering, `pi -c`, `/new`, a corrupted session file,
  and print mode. `startHub({ extensionPaths })` loads extra extensions from `e2e/fixtures/`.

With the hub's state probe set (`PI_HUB_STATE=<file>`), the hub writes one JSON object to the file
whenever what it shows changes, and once more when it closes: `restored`, `mode` (`browse`, `filter`
`rename` or `delete`), `editorText`, `filter`, `matchPicked`, `selectedSessionId` (`null` when no row is
marked), `matchingSessionIds` (newest first), `sessionCount`, `sessionRowLimit` and `previewShown`.
While pi's own pickers are open over the hub the file keeps the hub's last state; when pi switches
sessions, `restored` becomes `true`.

### `npm run drive`: trying an interaction

`e2e/drive.ts` runs a JSON list of steps against a sandboxed hub and prints the screen and the hub
state for every `snapshot` step and at the end (`--json` for machine-readable output, `--keep` to
keep the sandbox). `npm run drive -- --help` lists the steps. For example:

```sh
npm run drive -- --steps '[{"createSession":"first"},{"createSession":"second"},{"press":"down"},{"snapshot":"moved"}]'
```

Steps and size options are checked before pi starts. It exits with 1 and prints the screen at the
failing step when a wait times out; a snapshot of a screen that never stops changing is labeled "pi
was still drawing" instead of failing. Use it to explore
or reproduce behavior, then write what should hold as a scenario in `hub.e2e.test.ts`.

### Limits

- Keys are sent in the legacy encoding. The headless emulator does not take up pi's request for the
  kitty keyboard protocol, so that path is not exercised.
- `node-pty` is a native module. It ships prebuilt binaries for Windows and macOS; on Linux, `npm ci`
  compiles it, which needs Python, make and a C++ compiler.
- On Windows, `node-pty` keeps the pseudo-terminal open after the program in it exits on its own,
  which keeps Node running. `stop()` closes it whether or not the program is still running, so every
  test must end with `stop()`; `drive.ts` also ends its process explicitly.
- CI runs `npm run e2e` on Ubuntu and Windows after `npm run check` (see below). A scenario that
  times out fails with the last screen in its error, which is all the job log shows of pi.

## Manual check

`npm run e2e` automates steps 1 to 9. Do them by hand when the end-to-end tests cannot see the
problem: colors and the live theme, a real model, a real terminal's keys, or a change to pi you have
not yet covered with a scenario.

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
   session asks for a new name; enter saves it, and the row shows it at once; esc cancels. ctrl+d asks
   before deleting; esc keeps the session, enter deletes it. ctrl+d on an empty hub does not quit pi.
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
- `.github/workflows/check.yml` runs `npm ci`, `npm run check` and `npm run e2e` on Ubuntu and Windows
  with Node 22, for every push and pull request. The end-to-end step runs only when the checks pass,
  and the job stops after 20 minutes, so a hung pi cannot hold a runner.
- `.gitattributes` forces LF line endings. Without it, git on Windows checks files out with CRLF and
  Biome's formatter check fails.
- The workflow's results are public: `https://github.com/tonyvo30/pi-session-hub/actions`.
