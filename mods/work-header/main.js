// The window's header: what is shown in the work area, and the switch between its two halves.
//
// It carries what the conversation used to put above itself — the agent's name and folder, its
// branch's pull request, a dev server it started, and Chat | Terminal — so the conversation starts
// at its first message. The switch is the layout's stack (STACK/CHAT/TERM), as in the chat mod.

import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, focused, theme, run, layout, exec, shared, setShared, spaces, nextCommand, window as win } from "herdr";

/** A node of the shown layout, by id. */
function find(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const c of node.children ?? []) {
    const hit = find(c, id);
    if (hit) return hit;
  }
  return null;
}

const STACK = "main", CHAT = "main-chat", TERM = "main-term";
const MODE = "chat.mode";           // the half the person last asked for, shared with the chat mod
const SERVERS = "chat.servers";     // folder → its dev server, published by the chat mod
const RUNNING = "chat.running";     // terminals running an agent, published by the spaces list
const SEEN = "chat.seen";           // agents whose finished turn has been read in the chat, same source
const WORKING = "chat.working";     // statusless agents mid-turn, read off their screen by that list
const PR_MS = 60000;                // between asking GitHub about the branch's pull request
const PR_TINT = { OPEN: "working", MERGED: "accent", CLOSED: "blocked", DRAFT: "dim" };
const META = "chat.meta";          // terminal → what its log says, the linked pull request among it
const PROGRAMS = "chat.programs";  // terminal → program found running there, for one that reports nothing
// The icon for an agent Herdr's program table does not name: by what Herdr calls it, or by the
// program the spaces list found. Each is one of Herdr's own icons (icons/<name>.svg).
// Each is one colour, so it is drawn as a vector in that colour (svg) — an image of an SVG is
// rasterized at the file's own small size and goes blurry when drawn bigger.
const LOGOS = {
  "claude-code": ["claude", "#d97757"], claude: ["claude", "#d97757"], codex: ["codex", "#ffffff"],
  cursor: ["cursor", "#ffffff"], "cursor-agent": ["cursor", "#ffffff"],
};
const ICON_FOR = { "claude-code": "claude", claude: "claude", codex: "codex", amp: "amp", cursor: "cursor",
  "cursor-agent": "cursor", pi: "pi", opencode: "opencode" };
// The repo's main checkout for a folder (its worktrees share one git directory), or nothing for a
// folder outside git.
const MAIN_CHECKOUT = `cd "$0" 2>/dev/null || exit 1; d=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || exit 2; `
  + `[ "$(basename "$d")" = .git ] && d=$(dirname "$d"); printf '%s' "$d"`;
const AGENT_RUN = /^(claude|codex|aider|pi|goose|amp|cursor-agent)$/;
// The bar above the conversation wears the sidebar's navy, so the two run together across the top
// of the window, with white at the sidebar's strengths on it (5% a sunk control, 10% hover and
// outline, 15% the chosen one, 50% secondary text). The conversation under it keeps the theme's
// own white. Only these names are replaced — a status colour still comes from the theme.
const BAR = {
  chrome: "#111729", foreground: "#ffffff", muted: "#ffffffb3", dim: "#ffffff80",
  background: "#ffffff26", raised: "#ffffff0d", input: "#ffffff1a",
  selected: "#ffffff26", hover: "#ffffff1a", border: "#111729",
};
const skin = () => ({ ...theme(), ...BAR });


const machineOf = (address) => (address && address.includes("/") ? address.slice(0, address.indexOf("/")) : null);

export default class Header extends View {
  init(_props, cx) {
    this.pr = null;
    cx.timer.every(2000, (cx) => cx.spawn((cx) => this.checkPr(cx)));
    cx.spawn((cx) => this.checkPr(cx));
    // "work-header.new_tab" (⌘T in keys.json): a terminal in a new tab of the shown space.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "new_tab") await this.newTab();
        cx.notify();
      }
    });
  }

  /** A new terminal tab that starts in the space's main checkout — the repo's own folder, where
   *  master/main lives — rather than in whatever worktree the focused terminal is in, which is
   *  where Herdr's tab.new would put it. The same rule as the + menus (new-menu-installed). */
  async newTab() {
    const space = spaces().find((s) => s.active);
    const start = this.pane()?.cwd ?? space?.folder;
    let folder;
    if (start) {
      try {
        const r = await exec("sh", ["-c", MAIN_CHECKOUT, start], { on: space?.machine ?? undefined });
        if (r.code === 0 && (r.stdout ?? "").trim()) folder = r.stdout.trim();
      } catch { /* not reachable: Herdr's own choice of folder stands */ }
    }
    run("tab.new", { space: space?.id, folder });
  }

  /** The pane the header speaks for: the focused one, else the shown tab's first terminal. */
  pane() {
    const f = focused();
    const all = panes();
    return all.find((p) => p.pane === f?.pane) ?? all.find((p) => p.tab === f?.tab && p.terminal) ?? null;
  }

  /** Whether that pane runs an agent, and so has a conversation to switch to. */
  isAgent(p) {
    if (!p?.terminal) return false;
    if (p.app || p.program?.agent) return true;
    return (shared(RUNNING) ?? []).includes(p.terminal);
  }

  /** The pull request the header offers: the one the agent's conversation is linked to, which is
   *  the one Claude Code's own status line names (published by the chat mod with the rest of what
   *  its log says), else the one for the pane's branch, from the checkout itself. */
  async checkPr(cx) {
    const p = this.pane();
    const linked = (shared(META) ?? {})[p?.terminal ?? ""]?.pr?.url ?? "";
    const key = `${p?.cwd ?? ""}|${p?.branch ?? ""}|${linked}`;
    if (!p?.cwd || (!p?.branch && !linked)) {
      if (this.pr) { this.pr = null; cx.notify(); }
      return;
    }
    if (key === this.prKey && Date.now() - (this.prAt ?? 0) < PR_MS) return;
    this.prKey = key;
    this.prAt = Date.now();
    let pr = null;
    try {
      const r = await exec("gh", ["pr", "view", ...(linked ? [linked] : []), "--json", "url,number,title,state,isDraft"],
        { cwd: p.cwd, on: machineOf(p.terminal) });
      const d = r.code === 0 ? JSON.parse(r.stdout || "{}") : {};
      if (d.url) {
        pr = { url: d.url, number: d.number, title: d.title ?? "",
               state: d.isDraft ? "DRAFT" : String(d.state ?? "").toUpperCase() };
      }
    } catch { /* no gh, no GitHub remote, or no pull request for this branch */ }
    // A linked one is offered even when GitHub can't be asked about it, as Claude Code does.
    const link = (shared(META) ?? {})[p.terminal ?? ""]?.pr;
    if (!pr && linked && link) pr = { url: link.url, number: link.number, title: "", state: "" };
    if (JSON.stringify(pr) !== JSON.stringify(this.pr)) { this.pr = pr; cx.notify(); }
  }

  openUrl(url) {
    const platform = win()?.platform ?? "macos";
    const argv = platform === "macos" ? ["open", [url]]
      : platform === "windows" ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
    exec(argv[0], argv[1]).catch(() => {});
  }

  /** Which half the stack shows, or null when this layout has no such stack. */
  stackChild() {
    let stack = null;
    const walk = (n) => {
      if (!n || typeof n !== "object") return;
      if (n.type === "stack" && (n.children ?? []).some((c) => c?.content?.mod === "chat")) stack = n;
      for (const c of n.children ?? []) walk(c);
    };
    walk(layout());
    return stack ? (stack.active ?? stack.children?.[0]?.id) : null;
  }

  pick(child) {
    if (this.stackChild() === child) return;
    setShared(MODE, child === CHAT ? "chat" : "term");
    run("layout.select", { stack: STACK, child });
    const p = this.pane();
    if (child === TERM && p) run("pane.focus", { pane: p.pane });
  }

  segmented(t) {
    const on = this.stackChild() === CHAT;
    // At the sidebar's 16px, in the Display family's real Medium like the name beside it.
    const seg = (id, label, active, child) => div().id(id).px(12).h(30).flex().items_center().rounded(6)
      .text_size(16).font_family("SF Pro Display").font_medium()
      .bg(active ? t.background : "#00000000").text_color(active ? t.foreground : t.dim)
      .when(!active, (el) => el.hover((s) => s.text_color(t.foreground)))
      .on_click(() => this.pick(child))
      .child(label);
    // The same outline the chips beside it wear, around a 1px inset.
    return h_flex().flex_none().p(1).gap(2).rounded(8).bg(t.raised)
      .border_1().border_color(t.input)
      .child(seg("head-chat", "Chat", on, CHAT))
      .child(seg("head-term", "Terminal", !on, TERM));
  }

  /** A side panel's button: the icon alone, with its name on hover. One panel is shown at a time,
   *  and pressing the one already shown puts it away. */
  panelButton(t, id, label, icon) {
    const root = layout();
    const panel = find(root, "panel"), body = find(root, "panel-body");
    const on = Boolean(panel) && !panel.hidden && (body?.active ?? body?.children?.[0]?.id) === id;
    // As tall as the Chat | Terminal control (30 inside, a 1px inset and a 1px border: 34).
    return h_flex().id(`panel-${id}`).size(34).flex_none().items_center().justify_center().rounded(8)
      .bg(on ? t.selected : "#00000000").text_color(on ? t.foreground : t.muted)
      .hover((st) => st.bg(t.hover).text_color(t.foreground)).tooltip(label)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(() => {
        if (on) run("layout.hide", { id: "panel" });
        else { run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" }); }
      })
      .child(svg(icon).size(20));
  }

  /** The agent's own icon, before its name: Herdr's, from its program table, as the pane header
   *  draws it; for a claude started by hand (whose process may not even be called claude), the
   *  one for the program it turned out to be. */
  icon(p, t) {
    if (!this.isAgent(p)) return null;
    // A logo given for the layout comes first (mods/chat/logos, as the empty conversation uses).
    const given = LOGOS[p.app ?? ""] ?? LOGOS[(shared(PROGRAMS) ?? {})[p.terminal] ?? ""];
    if (given) return svg(`mods/chat/logos/${given[0]}.svg`).size(18).flex_none().text_color(given[1]);
    const own = p.program?.icon;
    if (own) return p.program.tint ? svg(own).size(15).flex_none().text_color(t.foreground) : image(own).w(15).h(15).flex_none();
    const name = ICON_FOR[p.app ?? ""] ?? ICON_FOR[(shared(PROGRAMS) ?? {})[p.terminal] ?? ""];
    return name ? svg(`icons/${name}.svg`).size(15).flex_none().text_color(t.foreground) : null;
  }

  chip(t, id, label, tip, action, icon) {
    // Sized and set like the Chat | Terminal control beside it.
    return div().id(id).flex_none().px(12).h(34).gap(8).flex().items_center().rounded(8)
      .border_1().border_color(t.input).bg(t.background)
      .text_size(16).font_family("SF Pro Display").font_medium().text_color(t.muted).cursor_pointer()
      .hover((st) => st.text_color(t.foreground).border_color(t.accent))
      .tooltip(tip)
      .on_click(action)
      .when(Boolean(icon), (el) => el.child(icon))
      .child(label);
  }

  render() {
    const t = skin();
    const p = this.pane();
    // An agent found by looking at what runs in the terminal (started from the + menu, or by hand)
    // goes by its program's name too, not the terminal's title.
    const name = (p && (((p.program?.agent || this.isAgent(p)) && p.program?.name) || p.title)) || "Herdr";
    const server = (shared(SERVERS) ?? {})[p?.cwd ?? ""] ?? null;
    // An agent started by hand reports no status, so the spaces list reads its screen instead.
    const working = p?.status === "working" || (shared(WORKING) ?? []).includes(p?.terminal);
    // Herdr clears a "done" when the agent's terminal comes on screen; reading the same turn in
    // the chat counts too, and the spaces list keeps that tally (see its lookSeen).
    const done = p?.status === "done" && !(shared(SEEN) ?? []).includes(p.terminal);
    // The Chat | Terminal control is 34px tall, centred in the 50px above the bar's bottom line, so
    // 8px clear of the top: the right edge keeps the same 8px.
    return h_flex().id("work-header").size_full().pl(16).pr(8).gap(10).items_center()
      .bg(t.chrome).border_b(1).border_color(t.border).text_size(12.8)
      // A slot of its own, so the name does not shift as the status comes and goes.
      .when(working || done, (el) => el.child(h_flex().w(14).flex_none().items_center().justify_center()
        .when(working, (e2) => e2.child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900)))
        .when(done, (e2) => e2.child(div().size(7).rounded(4).bg(t.done)))))
      .when(p?.status === "blocked", (el) => el.child(div().flex_none().px(7).h(18).flex().items_center().rounded(5)
        .bg(`${t.blocked}26`).text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(Boolean(this.icon(p, t)), (el) => el.child(this.icon(p, t)))
      // The sidebar's size for a name, in the Display family's real Medium (the UI's variable
      // "SF Pro" draws its in-between weights as bold).
      .child(div().flex_none().max_w(320).truncate().text_size(16).font_family("SF Pro Display").font_medium()
        .text_color(t.foreground).child(name))
      // The folder is in the footer now; this keeps the buttons on the right.
      .child(div().flex_1())
      .child(this.panelButton(t, "files", "Files", "mods/files/file.svg"))
      .child(this.panelButton(t, "changes", "Changes", "mods/changes/changes.svg"))
      .when(Boolean(this.pr), (el) => el.child(this.chip(t, "head-pr", `#${this.pr.number}`,
        this.pr.title || this.pr.url, () => this.openUrl(this.pr.url),
        svg("mods/work-header/pr.svg").size(16).text_color(t[PR_TINT[this.pr.state] ?? "muted"] ?? t.muted))))
      .when(Boolean(server), (el) => el.child(this.chip(t, "head-server", "Open server", server,
        () => this.openUrl(server))))
      .when(this.isAgent(p), (el) => el.child(this.segmented(t)));
  }
}
