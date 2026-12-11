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
| `pi.setSessionName`, `SessionManager.open(path).appendSessionInfo(name)`                  | `sessions.ts`                  | rename: the open session, or another one                            |
| `CustomEditor.actionHandlers` (`app.session.resume`)                                      | `hub-editor.ts`                | tab opens pi's picker                                               |
| `context.newSession({ withSession })`                                                     | `index.ts`, `hub-editor.ts`    | returns `{ cancelled }`; no `parentSession`, see below              |
| `context.isIdle`, `abort`, `waitForIdle`, `shutdown`, `mode`, `hasUI`, `isProjectTrusted` | several                        |                                                                     |
| `context.sessionManager` (`getEntries`, `getCwd`, `getSessionDir`, `getSessionFile`)      | `sessions.ts`, `show-hub.ts`   |                                                                     |
| `SessionManager.list(cwd, sessionDir)`                                                    | `sessions.ts`                  | sessions for one directory only                                     |
| `CustomEditor`                                                                            | `hub-editor.ts`                | base class of `HubEditor`                                           |
| `getAgentDir`, `getPackageDir`, `VERSION`                                                 | several                        |                                                                     |
| `truncateToWidth`, `visibleWidth`, `stripTerminalSequences`, `replaceControlCharacters`   | pi-tui                         |                                                                     |
| `tui.terminal.rows`                                                                       | `hub-editor.ts`                | the row budget                                                      |
| keybinding ids `tui.select.*`, `tui.editor.cursorLineStart`/`End`, `tui.input.submit`     | `hub-editor.ts`                | so users' rebinds apply in the hub                                  |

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

It also copies the default editor's action handlers into `actionHandlers`, including
`app.session.resume`, which interactive mode registers even when no key is bound to it. Tab in the hub
calls it: pi's picker replaces the hub in the editor slot, closing the picker puts the hub back, and
picking a session runs pi's own resume (project trust, missing folders). The picker always opens on
the current folder and its scope toggle is private, so the hub wraps `tui.setFocus` for the duration
of the call to catch the component pi focuses, then passes it the same tab keypress, which is the
picker's own key for switching to all folders. If pi stops focusing the picker that way, tab opens it
on the current folder. Before any session switch, pi
removes extension editors (`resetExtensionUI`), so the hub does not carry over. Without the handler,
tab falls back to `/resume`, which leaves the hub first.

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

### Full-screen mode takes page keys first

In full-screen (alternate screen) mode, pi-tui uses page up/down to scroll the transcript before the
focused component sees them, unless the component's `capturesViewportInput` is true. pi's editor sets
it only while autocomplete is open; the hub also sets it while its list takes the selection keys.
Without it, page keys never reach the hub, which the unit tests cannot see because they call
`handleInput` directly; the end-to-end page-key scenario does.

### pi-tui stops the TUI on a line that is too wide

If any rendered line is wider than the terminal, pi-tui writes a crash log and stops. Every line the
hub draws goes through `truncateToWidth(line, width)`. The test in `test/hub-editor.test.ts` renders
at every width from 5 to 120 columns.

### The session file format

The preview reads the last 256 KiB of a session file itself instead of loading it through pi: pi has
no API for one session's last messages, and `SessionManager.open` reads the whole file. It relies on
the format pi's own session listing reads: JSON lines, message entries shaped
`{ type: "message", message: { role, content } }`, and `content` either a string or blocks where
`{ type: "text", text }` holds the text. Unknown lines are skipped, so a format change only empties
the preview. Check `buildSessionInfo` and `extractTextContent` in `dist/core/session-manager.js` when
upgrading.

### Deleting a session

pi has no API for deleting a session. `deleteSessionFile` copies what pi's `/resume` picker does: run
the `trash` command without a shell, with `--` before a path that starts with `-`; if it fails and the
file is still there, delete the file. On a system without a `trash` program (most Windows setups), a
delete is permanent, in pi's picker and in the hub alike. The open session cannot be deleted.

ctrl+d is bound to both `app.exit` ("exit when the editor is empty") and `app.session.delete`.
`CustomEditor` would run `app.exit` on an empty editor, so the hub handles ctrl+d before passing keys
to it.

### Renaming another session

Interactive mode keeps the open session's name in memory, so renaming it goes through
`pi.setSessionName`. Any other session gets a `session_info` entry appended to its file through
`SessionManager.open(path).appendSessionInfo(name)`, as pi's `/resume` picker does; this appends one
line and does not rewrite the file. A session open in another pi process does not see the new name
until it reloads, which is the same as with pi's picker.

### A parent session means a fork

pi records `parentSession` in a session's header only for `/fork` and `/clone` (and for extensions
that pass it to `newSession`); `/new` records none. pi's `/resume` picker nests sessions under their
parent, and the hub's list does the same (`session-tree.ts`, a port of pi's `buildSessionTree` and
`flattenSessionTree`), so the hub creates sessions without a parent on `/exit` and for prompts typed in
it. Hub versions before this one did pass the session left as parent, so sessions they created show
as forks in both lists. A clone keeps its source's message times, so its age matches the source's
until it gets a new message. Ages use pi's short format (`formatSessionDate` in pi's picker).

### Console output goes straight to the terminal

pi does not capture an extension's `console` output, so it would be written over the TUI. Report
problems as hub notices or with `safeNotify`, never with `console.*`.

## Files and settings

| Path                                               | Read or written       | Used for                                                               |
| -------------------------------------------------- | --------------------- | ---------------------------------------------------------------------- |
| `~/.pi/agent/settings.json`                        | read                  | `packages` (update checks, git-package notice), `lastChangelogVersion` |
| `<pi package>/CHANGELOG.md`                        | read                  | counting new changelog entries                                         |
| `<pi package>/dist/core/slash-commands.js`         | read                  | built-in command drift detection                                       |
| `~/.pi/agent/npm/node_modules/<name>/package.json` | read                  | installed version of each npm package                                  |
| `~/.pi/agent/hub-cache.json`                       | read and written      | update check cache: `{ checkedAt, latest: { spec: version } }`         |
| session files (`*.jsonl`) of the listed sessions   | read (tail), appended | the preview; rename appends a `session_info` entry                     |
| `PI_OFFLINE`                                       | environment           | use only the cache                                                     |
| `PI_HUB_DEBUG`                                     | environment           | path of a JSON-lines log of input and selection events                 |
| `PI_HUB_STATE`                                     | environment           | path of a JSON file with the hub's current state, for end-to-end tests |

### Extensions can cancel a new session

`newSession` resolves to `{ cancelled: true }` when any extension's `session_before_switch` handler
returns `{ cancel: true }`. The context stays usable then. `/exit` reports it; a prompt typed in the
hub is put back into the editor, since the hub had already cleared it.

### pi removes the hub without telling it

Before a session switch pi removes extension editors (`resetExtensionUI`) without calling anything
on them. The hub learns of it through `session_shutdown`, which `pi.on` lets it subscribe to after
loading; `pi.on` returns a function that ends the subscription.

## What the end-to-end driver relies on

`e2e/driver/` starts pi as a program, so it depends on pi's command line rather than its types:

- The CLI entry is `dist/bundle/cli.js` in the pi package, found through `getPackageDir()`; the
  package's `exports` do not include `package.json`.
- `PI_CODING_AGENT_DIR` moves the whole agent folder (settings, auth, sessions), which is what keeps
  test runs out of `~/.pi`.
- `--no-extensions` still loads extensions named with `--extension`. `--no-skills` and
  `--no-prompt-templates` are needed as well: skills are also found outside the agent folder.
- pi only starts its TUI when stdin is a terminal, hence the pseudo-terminal.
- `fauxProvider` from `@earendil-works/pi-ai`, passed to `pi.registerProvider`, gives a model that
  needs no key. Its responses are a queue that it takes from before running a reply factory, so a
  request that fails early uses one up; the fake model queues 10,000 replies.
- Enter while autocomplete is open goes to pi's submit handler without leaving the hub, so `/model`
  picked from autocomplete opens pi's picker while the hub stays installed.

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
4. Check the theme key: search the new pi's `dist` for `pi-coding-agent:theme`, and the session file
   format (see above).
5. Update `BUILTIN_COMMANDS_LAST_VERIFIED_PI_VERSION` and `THEME_KEY_LAST_VERIFIED_PI_VERSION`, and the
   version at the top of this page.
6. Re-read this page's undocumented items against the new pi's changelog, then do the manual check in
   `testing-and-tooling.md`, starting with `npm run e2e`; it fails on most behavior changes above.
