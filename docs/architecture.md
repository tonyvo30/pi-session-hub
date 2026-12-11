# Architecture

How the hub is put together and what happens at runtime. Read `AGENTS.md` first for the rules;
read `pi-integration.md` before changing anything that talks to pi.

## Modules

| Module                    | Responsibility                                                                                                    | Depends on                                                              |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `index.ts`                | Entry point pi loads. Registers `--no-hub`, `/hub`, `/exit` and the `session_start` hook.                         | `sessions`, `show-hub`, `errors`                                        |
| `src/show-hub.ts`         | Gathers sessions, notices and command names, then installs the hub editor.                                        | `hub-editor`, `notices`, `update-check`, `sessions`, `builtin-commands` |
| `src/hub-editor.ts`       | `HubEditor`: the editor component. Input routing, session list, rendering.                                        | `sessions`, `session-text`, `theme`, `notices` (type), `errors`         |
| `src/sessions.ts`         | Listing sessions, finding one by id or prefix, switching to it, `safeNotify`.                                     | `session-text`                                                          |
| `src/notices.ts`          | The `Notice` type and the notices computed at hub start: version, changelog, trust, git packages, drift warnings. | `builtin-commands`, `settings`, `theme`, `versions`                     |
| `src/update-check.ts`     | Background npm update check with its cache; appends notices while the hub is open.                                | `npm-specs`, `settings`, `session-text`, `versions`, `notices` (type)   |
| `src/builtin-commands.ts` | The hand-kept copy of pi's built-in command names and the drift detection against the installed pi.               | none                                                                    |
| `src/theme.ts`            | Finds pi's live theme, or falls back to unstyled text.                                                            | `notices` (type)                                                        |
| `src/session-text.ts`     | Pure text helpers: labels, descriptions, relative times, home-path shortening, escape stripping.                  | none                                                                    |
| `src/settings.ts`         | Reads `~/.pi/agent/settings.json` and JSON files without throwing.                                                | none                                                                    |
| `src/npm-specs.ts`        | Validates and splits npm package specs from settings.                                                             | none                                                                    |
| `src/versions.ts`         | Semver-style version comparison.                                                                                  | none                                                                    |
| `src/errors.ts`           | `describeError` for user-facing messages.                                                                         | none                                                                    |

Dependencies only point down this table, apart from type-only imports of `Notice` and `NoticeColor`.
The modules marked "none" import no other hub module, so they can be tested on their own;
`versions.ts`, `npm-specs.ts` and `errors.ts` import nothing from pi either.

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

| Input         | Condition                                                        | Result                                                                                                                        |
| ------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| enter         | autocomplete open                                                | passed to the base editor (accepts the suggestion)                                                                            |
| enter         | empty text                                                       | opens the selected session                                                                                                    |
| enter         | text starts with `!`, or `/name` where `name` is a known command | `submitAsCommand`: restore the normal editor, then run through pi's own submit handler                                        |
| enter         | any other text                                                   | `submitAsNewSessionPrompt`: new session with the text as its first prompt, or send directly when the current session is empty |
| ↑ / ↓         | empty text, no autocomplete                                      | move the selection; refresh the session list (at most every 250 ms)                                                           |
| esc           |                                                                  | restore the normal editor; pi copies the typed text back                                                                      |
| anything else |                                                                  | base editor behavior (typing, history, autocomplete)                                                                          |

Every path that leaves the hub calls `restoreEditor()` first. It sets `restored` only after
`setEditorComponent(undefined)` succeeds, so a failed restore can be retried with esc.

### `/exit`

1. Outside TUI mode, or in a session with no messages, it shuts pi down.
2. Otherwise it waits for idle and calls `context.newSession` with the current session as parent.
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
  kept by session id across refreshes.
- Nothing else persists. The update cache is the only file the hub writes, besides the optional
  `PI_HUB_DEBUG` log.

## Rendering

`HubEditor.render(width)` returns, top to bottom:

1. title line: `pi hub`, pi version, shortened current directory;
2. one line per notice;
3. a blank line;
4. the session list: a header, up to 3–8 rows depending on terminal height, and a "more" line;
5. the base editor's own lines (input box and autocomplete);
6. the key-hint footer.

Every hub line is cut to `width` at the end, because pi-tui stops the whole TUI on a line that is too
wide. Session names and first messages pass through `stripTerminalControlText` first, so they cannot
inject terminal escape sequences.

## Where to change things

| Change                                    | Start in                                                                           |
| ----------------------------------------- | ---------------------------------------------------------------------------------- |
| A new key or input behavior               | `HubEditor.handleInput` / `handleSubmitKey`                                        |
| What a session row shows                  | `session-text.ts` (`sessionLabel`, `sessionDescription`), then `renderSessionList` |
| A new notice computed at start            | `notices.ts` (`buildLocalNotices`)                                                 |
| A new notice from the network             | `update-check.ts`                                                                  |
| A new command or flag                     | `index.ts`                                                                         |
| Behavior after pi adds a built-in command | `builtin-commands.ts`; see the upgrade checklist in `pi-integration.md`            |
