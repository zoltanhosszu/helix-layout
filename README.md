# Helix

A Herdr layout: every agent tab is a chat you read and reply in, with the terminal one click away.

- `layouts/Helix.json` — the window: sidebar, header, and the Chat / Terminal / Changes / Pull
  request stack. The window is frosted glass (`window_blur`): a 90% navy tint over the blurred
  desktop, with the theme's `background` and `canvas` made transparent so the desktop shows
  through. As Herdr only applies the root's colours, the terminal pane sits on the theme's
  `surface` instead.
  `layouts/Helix.svg` is the picture Settings shows for it.
  There is no tab bar: every tab is a row in the sidebar, and the two halves fill the work area.
- `mods/chat` — the conversation, read from the terminal's own Claude Code session (found through
  `~/.claude/sessions/<pid>.json`) or Codex session (`~/.codex/sessions`, the file the process has
  open), with the reply box and a card for the agent's questions — a permission prompt with the
  exact command, or a multiple-choice question with each option's description — answered with 1–9,
  Enter, or (for a question) a typed reply. Under the reply box, the agent's logo and name, and its
  model with its effort and its permission mode, read from the session log; those two open
  `mods/footer-pick`, which switches them in the agent itself (`/model` and `/effort`, or Claude
  Code's Shift+Tab cycle, pressed all at once and checked once). At the line's end, a small pie of
  the context window spent (`mods/chat/pie`) opens the tokens used and left when clicked; Codex
  says how big its window is, Claude Code's is taken from the most the conversation has held.
  Messages typed while the agent works show dimmed at the end until it takes them in. An
  empty conversation shows the
  agent's logo with that line under it. The conversation is a white sheet with rounded corners on
  the window's navy. Commands run with `!` show as code, without their output. Typing `/`
  offers Claude Code's commands and the agent machine's skills (`commands.js`); a known `/skill`
  and `code` in the reply box are drawn as chips, which turn back into text where the cursor or a
  click reaches them. Pasted images show as thumbnails in the message they went with. The logos
  are in `mods/chat/logos`.
- `mods/work-header` — the window header: the tab's name, a dev server it started, and the
  Chat | Terminal | Changes | Pull request switch. Changes carries its +/− line counts; Pull
  request shows only when there is one (the one Claude Code linked to the conversation, else the
  branch's; ⌘-click opens it on GitHub).
- `mods/pr-panel` — both of those halves. Pull request: its state, checks, description and
  conversation, read with `gh` on the agent's machine. Changes (the `changes` prop): the branch's
  diff since the default branch, committed or not, with untracked files — measured where a linked
  pull request was made (its worktree, or the branch itself when no folder has it checked out),
  else in the agent's folder. Rows can be picked by dragging or Shift-click and copied with ⌘C.
- `mods/go-to` — the ⌘P Go to window (a clone of Herdr's `picker`): at the layout's text size,
  500px tall and centred over a dimmed window, drawing its own frame, with the list scrolling up
  under the search field. Spaces wear the sidebar's favicons, and a "done" read in the chat counts
  as seen, as in the sidebar.
- `mods/pane-chat` — the pane header (a clone of Herdr's `pane`), for the Terminal half's splits.
- `mods/spaces-favicon` — the sidebar (a clone of Herdr's `spaces`): a rail of the machines (a dot
  on one whose agents wait on you or are done, a spinner while one works), with search and Settings at its foot; beside it, a
  panel with the picked machine's spaces, each under its name and project icon (the fold chevron
  takes the icon's place on hover) with a + for a new tab, and New for a new space under them. A
  tab shows its agent's logo, its branch (where the agent works, which can be a worktree its
  terminal never moved to), its pull request, the port of a dev server it started since the
  conversation began, and its status. At the panel's foot, the picked machine's CPU and memory
  as rings (yellow from 80%), its hottest CPU die and its network in Mbps; cells that don't fit
  the width are left out. Collapsed (the button in the bar above, or dragging the sidebar under
  260px), the panel is a rail of icons: each space's, each tab's agent. Going back to a machine returns to its last tab, and closing
  a tab stays on its machine. A "done" read in the chat counts as seen. It shares the favicons it
  finds as `space.icons` for the Go to window. Its icons are in `icons/`.
- `mods/row-menu` — the right-click menu of a tab's row: Rename, Close and Copy branch name.
- `mods/quiet-toast` — keeps in-app banners off (sounds stay); the layout names it as its `toast`.
- `mods/chrome-plain` — the sidebar's top (a clone of Herdr's `workspace-chrome`): the name of the
  machine or space the sidebar shows, on the panel's text edge, and the button that collapses it. It, the spaces list and the window
  header wear the sidebar's own dark palette, so the theme dresses only the conversation.
- `mods/spacer` — an empty block, for a margin on one side only (layout padding is per axis).
- `mods/new-menu-installed` — Herdr's new menu (the + buttons), listing only installed agents.
- `keys.json` — the key bindings, including `cmd-k` for the agent's suggested reply, and in this
  layout `cmd-l` for the reply box from anywhere, `cmd-p` for the Go to window, `cmd-1`…`cmd-9` for the Nth tab the sidebar shows across the machine's spaces and
  `cmd-alt-1`…`cmd-alt-9` for the Nth machine in the rail (holding ⌘, or ⌘⌥, in the reply box shows
  the numbers).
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

Clicks (sidebar width, theme pick) live in
`~/.config/herdr-app/layouts/.state/Helix.json`, and the copied favicons in
`~/.config/herdr-app/data/spaces-favicon/`. Both are rebuilt by using the layout, so they are left out.
