# Architecture

How the hub is put together and what happens at runtime. Read `AGENTS.md` first for the rules;
read `pi-integration.md` before changing anything that talks to pi.

## Modules

| Module                    | Responsibility                                                                                                    | Depends on                                                                                                            |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `index.ts`                | Entry point pi loads. Registers `--no-hub`, `/hub`, `/exit` and the `session_start` hook.                         | `sessions`, `show-hub`, `errors`                                                                                      |
| `src/show-hub.ts`         | Gathers sessions, notices and command names, then installs the hub editor.                                        | `hub-editor`, `notices`, `update-check`, `sessions`, `builtin-commands`                                               |
| `src/hub-editor.ts`       | `HubEditor`: the editor component. Input routing, session list and filter, rendering.                             | `sessions`, `session-preview`, `session-tree`, `session-text`, `theme`, `hub-state-probe`, `notices` (type), `errors` |
| `src/hub-state-probe.ts`  | Writes the hub's state as JSON to the `PI_HUB_STATE` file, for end-to-end tests and the driver.                   | none                                                                                                                  |
| `src/session-preview.ts`  | Reads a session file's last exchange for the preview, and the delayed, cached loading of it.                      | none                                                                                                                  |
| `src/sessions.ts`         | Listing sessions, finding one by id or prefix, switching to it, renaming one, `safeNotify`.                       | `session-text`, `errors`                                                                                              |
| `src/notices.ts`          | The `Notice` type and the notices computed at hub start: version, changelog, trust, git packages, drift warnings. | `builtin-commands`, `settings`, `theme`, `versions`                                                                   |
| `src/update-check.ts`     | Background npm update check with its cache; appends notices while the hub is open.                                | `npm-specs`, `settings`, `session-text`, `versions`, `notices` (type)                                                 |
| `src/builtin-commands.ts` | The hand-kept copy of pi's built-in command names and the drift detection against the installed pi.               | none                                                                                                                  |
| `src/theme.ts`            | Finds pi's live theme, or falls back to unstyled text.                                                            | `notices` (type)                                                                                                      |
| `src/session-tree.ts`     | Orders sessions as a fork tree (forks under their source, newest activity first) with tree prefixes.              | `session-text`                                                                                                        |
| `src/session-text.ts`     | Pure text helpers: labels, descriptions, short ages, path keys, home paths, escape stripping, the session filter. | none                                                                                                                  |
| `src/settings.ts`         | Reads `~/.pi/agent/settings.json` and JSON files without throwing.                                                | none                                                                                                                  |
| `src/npm-specs.ts`        | Validates and splits npm package specs from settings.                                                             | none                                                                                                                  |
| `src/versions.ts`         | Semver-style version comparison.                                                                                  | none                                                                                                                  |
| `src/errors.ts`           | `describeError` for user-facing messages.                                                                         | none                                                                                                                  |

Dependencies only point down this table, apart from type-only imports of `Notice` and `NoticeColor`.
The modules marked "none" import no other hub module, so they can be tested on their own;
`versions.ts`, `npm-specs.ts`, `errors.ts`, `session-preview.ts` and `hub-state-probe.ts` import nothing
from pi either.

## Runtime flows

### Startup

1. pi starts a new, empty session and fires `session_start` with reason `startup`.
2. `index.ts` checks: TUI mode, a UI, `--no-hub` not set, and no messages in the session (so `pi -c`,
   `-r`, `--session` and `--fork` skip the hub).
3. It sends `/hub` as a user message. The automatic hub goes through the command because only a
   command handler's context can switch sessions (see `pi-integration.md`).

### `/hub`

1. With an argument, `/hub <id>` calls `switchToSessionById` and stops there.
2. Otherwise it requires TUI mode, aborts any running turn and waits for idle, then calls `showHub`.
3. `showHub` lists the non-empty sessions for the current directory (newest first), builds the local
   notices, collects command names (built-ins plus `pi.getCommands()`), and installs the editor with
   `context.ui.setEditorComponent(factory)`.
4. The factory creates the `HubEditor` and starts `refreshUpdateNotices` in the background.

### Input in the hub

`HubEditor.handleInput` routes each key:

The text in the editor is a **filter** when it is one line that does not start with `/` or `!`
(`filterFromEditorText`). A filter narrows the list to sessions whose name or first message contains
it, or whose id starts with it, ignoring case. A match is **picked** once ↑↓ or a page key is pressed
while filtering; changing the text clears the pick.

| Input                                                       | Condition                                                        | Result                                                                                                                                                                                                                              |
| ----------------------------------------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| enter                                                       | autocomplete open                                                | passed to the base editor (accepts the suggestion)                                                                                                                                                                                  |
| enter                                                       | empty text, or a filter with a picked match                      | opens the selected session                                                                                                                                                                                                          |
| enter                                                       | text starts with `!`, or `/name` where `name` is a known command | `submitAsCommand`: restore the normal editor, then run through pi's own submit handler                                                                                                                                              |
| enter                                                       | any other text                                                   | `submitAsNewSessionPrompt`: new session with the text as its first prompt, or send directly when the current session is empty                                                                                                       |
| ↑ / ↓, page up / page down                                  | empty text, or a filter with matches; no autocomplete            | move the selection (the first press while filtering picks the top match); refresh the session list (at most every 250 ms)                                                                                                           |
| home / end                                                  | empty text, no autocomplete                                      | select the first or last session                                                                                                                                                                                                    |
| tab                                                         | empty text, no autocomplete                                      | `openResumePickerForAllFolders`: pi's own session picker on all folders, in place of the hub (see `pi-integration.md`)                                                                                                              |
| ctrl+r (`app.session.rename`)                               | empty text, or a filter with a picked match                      | rename mode: the input holds the session's name; enter saves it with `renameSession`, esc cancels and restores the text                                                                                                             |
| ctrl+d (`app.session.delete`), ctrl+backspace on empty text | empty text, or a filter with a picked match                      | delete mode: enter (`tui.select.confirm`) deletes with `deleteSessionFile`, esc or ctrl+c (`tui.select.cancel`) keeps it; refused for the open session. On empty text ctrl+d is always taken, so pi's exit never fires from the hub |
| esc                                                         |                                                                  | restore the normal editor; pi copies the typed text back                                                                                                                                                                            |
| anything else                                               |                                                                  | base editor behavior (typing, history, autocomplete); a changed filter resets the selection to the top match                                                                                                                        |

While the list takes these keys (`listTakesSelectionKeys`), the hub also reports `capturesViewportInput`,
so pi's full-screen mode passes page up/down on instead of scrolling the transcript.

Every path that leaves the hub calls `restoreEditor()` first, except a switch from pi's picker opened
with tab, where pi removes the hub itself; the update check and preview loading then run to completion
in the background, without effect. It sets `restored` only after
`setEditorComponent(undefined)` succeeds, so a failed restore can be retried with esc.

### `/exit`

1. Outside TUI mode, or in a session with no messages, it shuts pi down.
2. Otherwise it waits for idle and calls `context.newSession`, without a parent session: like pi's `/new`,
   the new session is not a fork of the one left.
3. When the hub is enabled, the new session's `withSession` callback sends `/hub`, which re-enters the
   `/hub` flow above.
4. If pi reports the switch as canceled, it says so.

### Update check

`refreshUpdateNotices` runs once per hub opening:

1. Adds a "checking for updates…" notice and re-renders.
2. With `PI_OFFLINE` set, uses only `~/.pi/agent/hub-cache.json` and labels the result with its age.
3. Otherwise:
   - reuses cached versions younger than six hours;
   - fetches only specs missing from the cache (new packages, earlier failures) with
     `npm view <name> dist-tags.<tag> --json`, one package at a time, 8 s timeout each;
   - stops early when the hub closes;
   - merges the result into the cache, keeping the cache's original timestamp.
4. Compares each spec's newest version on its dist-tag with the installed version under
   `~/.pi/agent/npm/node_modules`, and pi's with the running `VERSION`.
5. Removes the checking notice and re-renders, unless the hub has closed.

Any failure only means fewer notices; the check never surfaces an error.

## State

- `HubEditorOptions.notices` is one array shared by the editor and the update check. The check mutates
  it in place and asks the TUI to re-render; the editor reads it on every render.
- `HubEditorOptions.sessions` is reassigned, not mutated, when the list refreshes. The selection is
  an index into the filtered list, kept by session id across refreshes.
- While a delete waits for confirmation, `deleteTarget` holds the session; every key but confirm and
  cancel is ignored, and the list does not move.
- While renaming, `renameTarget` holds the session and `textBeforeRename` the text to restore; the
  filter keeps using that text, so the list does not change under the rename.
- `SessionPreviewCache` keeps each session's preview in memory, keyed by path and modified time. It
  reads a file 120 ms after the selection settles, so holding ↑↓ reads nothing, and stops when the hub
  closes.
- Nothing else persists. The update cache is the only file the hub writes, besides the optional
  `PI_HUB_DEBUG` log and `PI_HUB_STATE` snapshot.
- With `PI_HUB_STATE` set, `render` and `restoreEditor` record the state through `HubStateProbe`, which
  writes only when the JSON changes. `docs/testing-and-tooling.md` lists the fields.
- `showHub` subscribes the editor to `session_shutdown`: when pi removes the hub itself (a session picked
  in pi's picker), `markClosedByPi` sets `restored`, stops the preview loading and update check, and
  records the state. The subscription ends at the first shutdown.

## Rendering

`HubEditor.render(width)` returns, top to bottom:

1. title line: `pi hub`, pi version, shortened current directory;
2. one line per notice;
3. a blank line;
4. the session list: a header, 3–8 rows, and a "more" line. Each row is the marker, the tree prefix
   (`├─`, `└─`, `│`) for forks, the label, and on the right the message count and age (`3 messages · 5m`,
   `1 message · 3mo`), with ages in pi's short format. While filtering, matches are a flat list and the header counts them; no match
   shows a pointer to `/resume`;
5. the preview: two lines with the selected session's last user message (`›`) and the last reply text
   after it (`‹`), blank until loaded;
6. the base editor's own lines (input box and autocomplete);
7. the key-hint footer, which changes while filtering and renaming, and shows the user's own keys for
   tab and rename.

The row budget is the TUI's height (`tui.terminal.rows`) minus every other line the hub draws and four
rows for pi's footer below the editor. The list gets at least 3 rows; the preview is drawn only when
the list can keep those 3; the rest goes to the list, up to 8.

Every hub line is cut to `width` at the end, because pi-tui stops the whole TUI on a line that is too
wide. Session names and first messages pass through `stripTerminalControlText` first, so they cannot
inject terminal escape sequences.

## Where to change things

| Change                                    | Start in                                                                           |
| ----------------------------------------- | ---------------------------------------------------------------------------------- |
| A new key or input behavior               | `HubEditor.handleInput` / `handleSubmitKey`                                        |
| What a session row shows                  | `session-text.ts` (`sessionLabel`, `sessionDescription`), then `renderSessionList` |
| How forks are ordered and drawn           | `session-tree.ts` (`buildSessionTreeRows`)                                         |
| What the filter matches                   | `session-text.ts` (`filterFromEditorText`, `sessionMatchesFilter`)                 |
| What the preview shows                    | `session-preview.ts` (`findLastExchange`), then `renderPreview`                    |
| A new notice computed at start            | `notices.ts` (`buildLocalNotices`)                                                 |
| A new notice from the network             | `update-check.ts`                                                                  |
| A new command or flag                     | `index.ts`                                                                         |
| Behavior after pi adds a built-in command | `builtin-commands.ts`; see the upgrade checklist in `pi-integration.md`            |
