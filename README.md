# pi session hub

A startup and session-switching hub extension for the pi coding agent.

It shows the sessions for the current directory above a full pi editor: pick
one to continue, or type a prompt, slash command or `!bash` command. It opens on
plain `pi` startup, after `/exit`, and on demand with `/hub`. Run pi with
`--no-hub` to skip the automatic hub.

See the header comment in `index.ts` for the full behavior and limitations.

## Install

Pi loads extensions from `~/.pi/agent/extensions/<name>/index.ts`, so clone the
repository there:

```sh
git clone https://github.com/tonyvo30/pi-session-hub.git ~/.pi/agent/extensions/hub
```
