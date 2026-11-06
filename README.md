# Helix

A Herdr layout: every agent tab is a chat you read and reply in, with the terminal one click away.

- `layouts/Helix.json` — the window: sidebar, tab bar, the Chat/Terminal stack, the side panels.
- `mods/chat` — the conversation, read from Claude Code's own session log, with the reply box.
- `mods/github` — the Pull requests panel: the PRs a conversation names.
- `mods/pane-chat` — the pane header (a clone of Herdr's `pane`) carrying the Chat | Terminal switch.
- `mods/tabs-github` — the tab bar (a clone of Herdr's `tabs`) with the Pull requests button.
- `mods/spaces-favicon` — the spaces list (a clone of Herdr's `spaces`) showing each web app's favicon.
- `mods/chrome-plain` — the sidebar's top and footer (a clone of Herdr's `workspace-chrome`), without
  the brand badge and without Add machine.
- `mods/status-plain` — the bottom bar (a clone of Herdr's `workspace-status`), without the agent count.
- `keys.json` — the key bindings, including `cmd-k` for the agent's suggested reply.

The `.d.ts` and `jsconfig.json` files Herdr writes into every mod folder are left out; it puts them
back on its own.

## Putting it back

```sh
cp -R layouts/. ~/.config/herdr-app/layouts/
cp -R mods/.    ~/.config/herdr-app/mods/
cp keys.json    ~/.config/herdr-app/keys.json   # replaces your bindings; merge by hand if you have your own
herdr-app do layout.switch --name Helix
```

Herdr applies all of it live — no restart. `herdr-app status` lists any file it refused.

## What it does not carry

Clicks (sidebar width, theme pick, which side panel each space had open) live in
`~/.config/herdr-app/layouts/.state/Helix.json`, and the copied favicons in
`~/.config/herdr-app/data/spaces-favicon/`. Both are rebuilt by using the layout, so they are left out.
