# pi session hub

A startup and session-switching hub extension for the pi coding agent.

## What it does

The hub is a full pi editor with the sessions for the current directory listed above the input line.
It opens:

- on plain `pi` startup, in a new empty session: pick a session to continue, or press esc to stay in
  the fresh session;
- after `/exit`, which starts a new session and returns you to the hub;
- on demand with `/hub`.

In the hub:

- ↑↓ select a session and enter opens it. The list shows each session's name (or first message), when
  its message count and how long ago it last changed, most recent first; sessions forked or cloned
  from another one (`/fork`, `/clone`) are nested under it, as in pi's `/resume`. Page up/down and
  home/end move further.
  Below the list, a preview shows the selected session's last message and reply.
- Typing filters the list by name, first message or id. ↓ picks a match, and enter then opens it;
  without a pick, enter starts a new session with the text.
- Tab (with the input empty) opens pi's own session picker on all folders, where you can search and
  delete sessions; tab there switches back to this folder, and esc returns to the hub.
- ctrl+r renames the selected session.
- ctrl+d deletes the selected session after you confirm with enter (esc keeps it), as in `/resume`. Like
  pi, the hub uses the `trash` command when one is installed and otherwise deletes the file for good.
  In the hub, ctrl+d never quits pi; use `/quit`.
- Slash commands (built-in, extension, prompt templates, skills) run as if typed in the normal editor,
  with the usual autocomplete. `!command` runs as bash.
- Any other text starts a new session and sends the text as its first prompt. In an already-empty
  session it is sent directly.
- esc returns to the normal editor and keeps what you typed.

The hub also shows notices: the pi version and new changelog entries, an untrusted-project warning, and
update checks for pi and for the npm packages in `settings.json`. Update checks run in the background,
are cached for six hours in `~/.pi/agent/hub-cache.json`, and use only the cache when `PI_OFFLINE` is
set.

## Commands and flags

- `/hub`: show the hub. `/hub <sessionId>` opens a session by id or by a prefix of 8+ characters.
- `/exit`: leave the session and return to the hub. In an empty session it quits pi.
- `pi --no-hub`: skip the automatic hub at startup and after `/exit`. `/hub` still works.
- `PI_HUB_DEBUG=<file>`: append input and selection events to a debug log.
- `PI_HUB_STATE=<file>`: write the hub's current state as JSON, for end-to-end tests. The file holds
  the typed text and session ids in plain text and stays after pi exits.

## Limitations

- Pi does not export its built-in command list, so the hub keeps a copy in `src/builtin-commands.ts`.
  A built-in added in a newer pi is treated as prompt text until the copy is updated; the hub shows a
  notice when it detects one.
- `pi -c`, `pi -r`, `--session` and `--fork` load a session with messages, so the hub is skipped.
- Only sessions stored for the exact current directory are listed; use `/resume` for the others.

## Install

Pi loads extensions from `~/.pi/agent/extensions/<name>/index.ts`, so clone the repository there:

```sh
git clone https://github.com/tonyvo30/pi-session-hub.git ~/.pi/agent/extensions/hub
```

The extension needs no `npm install` to run.

## Development

```sh
npm install
npm run check
npm run e2e
```

`npm run e2e` drives the real hub in pi headlessly, with a fake model and a throwaway agent folder.
`npm run drive -- --help` shows how to drive it step by step and see each screen.

See `AGENTS.md` for the checks, layout and code rules.
