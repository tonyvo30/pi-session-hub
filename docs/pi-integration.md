# pi integration

Everything the hub relies on from pi, especially behavior pi's types do not show. The `pi-api:`
comments in the code are one-line versions of the items here. Last verified against pi 1.9.1.

## Loading

- pi loads `~/.pi/agent/extensions/hub/index.ts` through jiti. `package.json` also names it under
  `pi.extensions`. `pi --help` lists `--no-hub` under "Extension CLI Flags" when the extension loaded.
- pi resolves `@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui` and its
  other packages to the running pi, not to this repository's `node_modules`. The copy in
  `devDependencies` is used only by the type check and the tests.
- Relative imports carry the `.ts` extension; both jiti and Node's type stripping accept it.

## APIs used

| API                                                                                       | Where                          | Notes                                                               |
| ----------------------------------------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------- |
| `pi.registerFlag`, `pi.getFlag`                                                           | `index.ts`                     | `--no-hub`                                                          |
| `pi.registerCommand`                                                                      | `index.ts`                     | `/hub`, `/exit`                                                     |
| `pi.on("session_start")`                                                                  | `index.ts`                     | only `reason === "startup"` opens the hub                           |
| `pi.sendUserMessage(text, { expandPromptTemplates: true })`                               | `index.ts`, `hub-editor.ts`    | dispatches registered commands; fire-and-forget on `pi`             |
| `pi.getCommands()`                                                                        | `show-hub.ts`                  | extension commands, prompt templates and skills; excludes built-ins |
| `pi.exec`                                                                                 | `update-check.ts`              | runs `npm view`; spawns without a shell                             |
| `context.ui.setEditorComponent(factory or undefined)`                                     | `show-hub.ts`, `hub-editor.ts` | installs and removes the hub editor                                 |
| `context.ui.setEditorText`, `context.ui.notify`                                           | `hub-editor.ts`, `sessions.ts` |                                                                     |
| `context.switchSession(path)`                                                             | `sessions.ts`                  |                                                                     |
| `context.newSession({ parentSession, withSession })`                                      | `index.ts`, `hub-editor.ts`    | returns `{ cancelled }`                                             |
| `context.isIdle`, `abort`, `waitForIdle`, `shutdown`, `mode`, `hasUI`, `isProjectTrusted` | several                        |                                                                     |
| `context.sessionManager` (`getEntries`, `getCwd`, `getSessionDir`, `getSessionFile`)      | `sessions.ts`, `show-hub.ts`   |                                                                     |
| `SessionManager.list(cwd, sessionDir)`                                                    | `sessions.ts`                  | sessions for one directory only                                     |
| `CustomEditor`                                                                            | `hub-editor.ts`                | base class of `HubEditor`                                           |
| `getAgentDir`, `getPackageDir`, `VERSION`                                                 | several                        |                                                                     |
| `truncateToWidth`, `visibleWidth`, `stripTerminalSequences`, `replaceControlCharacters`   | pi-tui                         |                                                                     |

## Behavior pi's types do not show

All but the first item are undocumented; the first is here because it shapes the design.

### Only command handlers can switch sessions

This one is in pi's types: `switchSession` and `newSession` are on `ExtensionCommandContext` ("only
safe in user-initiated commands"), not on the `ExtensionContext` an event handler gets. So the startup
hook sends the `/hub` command instead of calling `showHub`. If pi ever gives event handlers these
methods, the bridge can go.

### A context dies after a session switch

The types only hint at it: `withSession` callbacks receive a fresh `ReplacedSessionContext`.
`switchSession` and `newSession` tear down the current extension instance,
so code must not use the old `context` afterwards. The one exception is `safeNotify`, which swallows
the error if the context is already gone; `/exit` uses it to report a canceled switch. Work in the new
session goes through the `withSession` callback, as `/exit` and `submitAsNewSessionPrompt` do.

### The hub editor gets pi's real submit handler

When an editor component is installed, interactive mode copies the default editor's `onSubmit` onto
it, along with the autocomplete provider and action handlers. That is why `submitAsCommand` can call
`this.onSubmit` and have built-ins, extension commands, templates, skills and `!bash` behave exactly
as in the normal editor. Without it, `sendUserMessage` would dispatch only registered commands, and
built-ins or bash would reach the model as a prompt; the hub refuses those instead
(`canRunWithoutEditorSubmit`).

On restore (`setEditorComponent(undefined)`), interactive mode copies the hub editor's text back into
the default editor, so esc keeps what was typed.

### Built-in command names are not exported

pi has no API for its built-in slash commands (`getCommands()` excludes them) and its package exports
block deep imports. `src/builtin-commands.ts` keeps a copy. A missing name is not a crash: typing that
command in the hub starts a new session with it as the prompt.

Drift detection: `installedBuiltinCommandNames` parses `dist/core/slash-commands.js` of the installed
pi for objects shaped `{ name: "x", description: ... }`. The hub shows a warning notice when a parsed
name is missing from the copy, or when parsing fails on a pi newer than
`BUILTIN_COMMANDS_LAST_VERIFIED_PI_VERSION`. `debug`, `arminsayshi`, `dementedelves` and `radius` are
handled only in interactive mode, are not in that file, and must be checked by hand (search the
installed pi's `dist/modes/interactive/interactive-mode.js` for `"/name"`).

### The live theme is a hidden global

pi shares its interactive theme only as `globalThis[Symbol.for("@earendil-works/pi-coding-agent:theme")]`.
The older `@mariozechner/...` key is kept for older pi versions. If neither is found, the hub renders
unstyled, and on a pi newer than `THEME_KEY_LAST_VERIFIED_PI_VERSION` it shows a warning notice.

### pi-tui stops the TUI on a line that is too wide

If any rendered line is wider than the terminal, pi-tui writes a crash log and stops. Every line the
hub draws goes through `truncateToWidth(line, width)`. The test in `test/hub-editor.test.ts` renders
at every width from 5 to 120 columns.

### Console output goes straight to the terminal

pi does not capture an extension's `console` output, so it would be written over the TUI. Report
problems as hub notices or with `safeNotify`, never with `console.*`.

## Files and settings

| Path                                               | Read or written  | Used for                                                               |
| -------------------------------------------------- | ---------------- | ---------------------------------------------------------------------- |
| `~/.pi/agent/settings.json`                        | read             | `packages` (update checks, git-package notice), `lastChangelogVersion` |
| `<pi package>/CHANGELOG.md`                        | read             | counting new changelog entries                                         |
| `<pi package>/dist/core/slash-commands.js`         | read             | built-in command drift detection                                       |
| `~/.pi/agent/npm/node_modules/<name>/package.json` | read             | installed version of each npm package                                  |
| `~/.pi/agent/hub-cache.json`                       | read and written | update check cache: `{ checkedAt, latest: { spec: version } }`         |
| `PI_OFFLINE`                                       | environment      | use only the cache                                                     |
| `PI_HUB_DEBUG`                                     | environment      | path of a JSON-lines log of input and selection events                 |

## Windows

- npm is a `.cmd` shim and `pi.exec` spawns without a shell, so `npm view` runs as
  `cmd.exe /d /s /c npm ...`. cmd.exe re-parses the whole line, so every spec from `settings.json` must
  pass `isSafeNpmSpec` first; that check is the defense against command injection.
- Home-path shortening compares paths ignoring case and treating `\` and `/` as the same.

## Upgrading pi

1. Set `@earendil-works/pi-coding-agent` in `devDependencies` to the new version and run
   `npm install`.
2. Run `npm run check`. The test "the mirror covers every built-in" fails if pi added a built-in;
   add it to `BUILTIN_COMMAND_NAMES`. A type error means an API the hub uses changed.
3. Check the four hand-kept commands still exist (see above), and remove any pi dropped.
4. Check the theme key: search the new pi's `dist` for `pi-coding-agent:theme`.
5. Update `BUILTIN_COMMANDS_LAST_VERIFIED_PI_VERSION` and `THEME_KEY_LAST_VERIFIED_PI_VERSION`, and the
   version at the top of this page.
6. Re-read this page's undocumented items against the new pi's changelog, then do the manual check in
   `testing-and-tooling.md`.
