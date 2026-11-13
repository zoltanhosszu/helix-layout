# Helix

A Herdr layout: every agent tab is a chat you read and reply in, with the terminal one click away.

- `layouts/Helix.json` — the window: sidebar, header, the Chat/Terminal stack, the side panels.
  There is no tab bar: every tab is a row in the sidebar, and the two halves fill the work area.
- `mods/chat` — the conversation, read from the terminal's own Claude Code session (found through
  `~/.claude/sessions/<pid>.json`) or Codex session (`~/.codex/sessions`, the file the process has
  open), with the reply box and a card for the agent's questions — a permission prompt with the
  exact command, or a multiple-choice question with each option's description — answered with 1–9,
  Enter, or (for a question) a typed reply. An empty conversation shows the agent's logo with the
  footer's line under it. Commands run with `!` show as code, without their output. Typing `/`
  offers Claude Code's commands and the agent machine's skills (`commands.js`). The logos are in
  `mods/chat/logos`.
- `mods/work-header` — the window header: the agent's name, Files and Changes, its pull request
  (the one Claude Code linked to the conversation, else the branch's), a dev server it started, and
  the Chat | Terminal switch.
- `mods/pane-chat` — the pane header (a clone of Herdr's `pane`), for the Terminal half's splits.
- `mods/spaces-favicon` — the sidebar (a clone of Herdr's `spaces`): a rail of machines, each
  followed by its spaces (a web app's favicon, else a coloured initial, with a dot for an agent
  working, waiting or done) and a + for a new one, with search and Settings at its foot; beside it,
  a panel with the tabs of the picked machine's spaces, or of the one picked space. A tab shows its
  agent's logo, its branch (where the agent works, which can be a worktree its terminal never moved
  to), its pull request, the port of a dev server it started since the conversation began (click to
  open it at the machine's Tailscale address; Basecamp opens at an account, past Launchpad's
  sign-in), and its status. A "done" read in the chat counts as seen. A machine's CPU and memory
  load are in its tooltip. Its icons are in `icons/`.
- `mods/quiet-toast` — keeps in-app banners off (sounds stay); the layout names it as its `toast`.
- `mods/chrome-plain` — the sidebar's top (a clone of Herdr's `workspace-chrome`): the name of the
  machine or space the sidebar shows, on the panel's text edge. It, the spaces list and the window
  header wear the sidebar's own dark palette, so the theme dresses only the conversation.
- `mods/work-footer` — the line under the conversation, ending where the reply box does: model with
  its effort, and permission mode, all read from the session log by the chat. The model and the mode open
  `mods/footer-pick`, which switches them in the agent itself (`/model` and `/effort`, or Claude
  Code's Shift+Tab cycle, pressed all at once and checked once). The line is drawn by `line.js`,
  kept identical in `mods/chat` too, since a mod cannot import from another's folder.
- `mods/new-menu-installed` — Herdr's new menu (the + buttons), listing only installed agents.
- `keys.json` — the key bindings, including `cmd-k` for the agent's suggested reply.
- `programs.json` — runs Codex as plain `codex`: the `--no-daemon` Herdr adds is refused by current Codex.

The `.d.ts` and `jsconfig.json` files Herdr writes into every mod folder are left out; it puts them
back on its own.

## Putting it back

```sh
cp -R layouts/. ~/.config/herdr-app/layouts/
cp -R mods/.    ~/.config/herdr-app/mods/
cp keys.json    ~/.config/herdr-app/keys.json   # replaces your bindings; merge by hand if you have your own
cp programs.json ~/.config/herdr-app/programs.json
herdr-app do layout.switch --name Helix
```

Herdr applies all of it live — no restart. `herdr-app status` lists any file it refused.

## What it does not carry

Clicks (sidebar width, theme pick, which side panel each space had open) live in
`~/.config/herdr-app/layouts/.state/Helix.json`, and the copied favicons in
`~/.config/herdr-app/data/spaces-favicon/`. Both are rebuilt by using the layout, so they are left out.
