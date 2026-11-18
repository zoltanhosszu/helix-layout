// The window's header: what is shown in the work area, and the switch between its two halves.
//
// It carries what the conversation used to put above itself — the agent's name and folder, its
// branch's pull request, a dev server it started, and Chat | Terminal — so the conversation starts
// at its first message. The switch is the layout's stack (STACK/CHAT/TERM), as in the chat mod.

import { View, div, svg } from "gpui-kit";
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

const STACK = "main", CHAT = "main-chat", TERM = "main-term", PULL = "main-pr";
const MODE = "chat.mode";           // the half the person last asked for, shared with the chat mod
const SERVERS = "chat.servers";     // folder → its dev server, published by the chat mod
const RUNNING = "chat.running";     // terminals running an agent, published by the spaces list
const PR_MS = 60000;                // between asking GitHub about the branch's pull request
const META = "chat.meta";          // terminal → what its log says, the linked pull request among it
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
// The picked half of Chat | Terminal | Pull request: the sidebar's picked row as it comes out on
// screen (15% white over its panel), solid, since the control's darker well would dim a tint.
const SEG_ON = "#3d4049";


const machineOf = (address) => (address && address.includes("/") ? address.slice(0, address.indexOf("/")) : null);

export default class Header extends View {
  init(_props, cx) {
    this.prs = new Map();   // prKey(pane) -> { pr, at }: each place's pull request, as last asked
    cx.timer.every(2000, (cx) => cx.spawn((cx) => this.checkPr(cx)));
    cx.timer.every(250, () => this.publishPr());
    cx.spawn((cx) => this.checkPr(cx));
    // "work-header.new_tab" (⌘T in keys.json): a terminal in a new tab of the shown space.
    // "work-header.pull_request": the tab's pull request in the main area, when it has one.
    // "work-header.focus_chat" (⌘L): the reply box, from anywhere. It goes through here because the
    // header is always up, and a command only reaches a mod that is shown — the chat may not be.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "new_tab") await this.newTab();
        else if (c === "focus_chat") this.focusChat();
        else if (c === "pull_request" && this.shownPr()) this.pick(PULL);
        cx.notify();
      }
    });
  }

  /** Shows the chat and asks it to take the keyboard (mods/chat watches "chat.focus"). */
  focusChat() {
    setShared("chat.mode", "chat");
    setShared("chat.focus", Date.now());
    run("layout.select", { stack: "main", child: "main-chat" });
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
  /** Which pull request a pane's would be, as a cache key: the branch on its machine, and the one
   *  its conversation is linked to. Every tab on one branch shares the answer, asked once a minute
   *  however many of them there are or however often they are switched between. Null where there
   *  is none to ask about. Only an agent's tab offers one: a plain terminal sitting in a repo is not
   *  working on its pull request. */
  prKey(p) {
    if (!this.isAgent(p)) return null;
    const linked = (shared(META) ?? {})[p?.terminal ?? ""]?.pr?.url ?? "";
    if (!p?.cwd || (!p?.branch && !linked)) return null;
    return `${machineOf(p.terminal) ?? ""}|${p.branch ?? ""}|${linked}`;
  }

  /** The pull request for the pane on screen: only ever its own, so one shown for another tab
   *  never lingers after switching away from it. */
  shownPr() {
    const key = this.prKey(this.pane());
    return key ? this.prs.get(key)?.pr ?? null : null;
  }

  async checkPr(cx) {
    const p = this.pane();
    const key = this.prKey(p);
    if (!key) return;
    const linked = (shared(META) ?? {})[p?.terminal ?? ""]?.pr?.url ?? "";
    const known = this.prs.get(key);
    if (known && Date.now() - known.at < PR_MS) return;
    this.prs.set(key, { pr: known?.pr ?? null, at: Date.now(), asking: !known });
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
    const was = this.prs.get(key)?.pr ?? null;
    this.prs.set(key, { pr, at: Date.now() });
    if (JSON.stringify(pr) !== JSON.stringify(was)) cx.notify();
  }

  /** The pull request on screen, for the panel that shows it (mods/pr-panel): where to ask about
   *  it from, as well as which. Only written when it changes. */
  publishPr() {
    const pr = this.shownPr(), p = this.pane();
    const next = pr ? { url: pr.url, number: pr.number, cwd: p?.cwd ?? null, on: machineOf(p?.terminal) } : null;
    if (JSON.stringify(next) !== JSON.stringify(shared("header.pr") ?? null)) setShared("header.pr", next);
    // The pull request half, on a tab that turns out to have none, gives way to the conversation
    // (or, with no agent, the terminal); one still being asked about keeps it meanwhile.
    if (this.stackChild() === PULL && !pr) {
      const key = this.prKey(p), known = key ? this.prs.get(key) : null;
      if (!key || (known && !known.asking)) this.pick(this.isAgent(p) ? CHAT : TERM);
    }
  }

  togglePanel(id) {
    const root = layout();
    const panel = find(root, "panel"), body = find(root, "panel-body");
    const on = Boolean(panel) && !panel.hidden && (body?.active ?? body?.children?.[0]?.id) === id;
    if (on) run("layout.hide", { id: "panel" });
    else { run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" }); }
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
    setShared(MODE, child === CHAT ? "chat" : child === PULL ? "pr" : "term");
    run("layout.select", { stack: STACK, child });
    const p = this.pane();
    if (child === TERM && p) run("pane.focus", { pane: p.pane });
  }

  segmented(t, pr) {
    const shown = this.stackChild();
    // At the sidebar's 16px, in the Display family's real Medium like the name beside it.
    const seg = (id, label, active, child) => div().id(id).px(12).h(30).flex().items_center().rounded(6)
      .text_size(16).font_family("SF Pro Display").font_medium()
      .bg(active ? SEG_ON : "#00000000").text_color(active ? "#ffffff" : "#ffffffb3")
      .when(!active, (el) => el.hover((s) => s.bg("#ffffff14").text_color("#ffffff")))
      // ⌘-click on the pull request opens it on GitHub instead.
      .on_click((e) => (child === PULL && e?.modifiers?.platform ? this.openUrl(pr.url) : this.pick(child)))
      .child(label);
    // The same outline the chips beside it wear, around a 1px inset.
    // On a darker well than the bar, so the halves not picked read clearly against it.
    return h_flex().flex_none().p(1).gap(2).rounded(8).bg("#0000004d")
      .border_1().border_color(t.input)
      .child(seg("head-chat", "Chat", shown === CHAT, CHAT))
      .child(seg("head-term", "Terminal", shown === TERM, TERM))
      .when(Boolean(pr), (el) => el.child(seg("head-pr", "Pull request", shown === PULL, PULL)
        .tooltip(`#${pr.number} ${pr.title ?? ""} (⌘-click to open on GitHub)`)));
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
      .on_click(() => this.togglePanel(id))
      .child(svg(icon).size(20));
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
    // An agent's dev server, from its conversation; a plain terminal in the same folder has none.
    // An agent's dev server: the address its conversation named, else the one the sidebar found its
    // terminal started (the port its row shows). A plain terminal in the same folder has none.
    const server = this.isAgent(p)
      ? (shared(SERVERS) ?? {})[p?.cwd ?? ""] ?? (shared("sidebar.servers") ?? {})[p?.tab ?? ""] ?? null : null;
    const pr = this.shownPr();
    // The Chat | Terminal control is 34px tall, centred in the 50px above the bar's bottom line, so
    // 8px clear of the top: the right edge keeps the same 8px.
    // The tab's name on the left, after a short hairline at the bar's left edge, which is the
    // sidebar's right edge.
    const f = focused();
    const name = spaces().flatMap((s) => s.tabs ?? []).find((c) => c.id === f?.tab)?.name ?? "";
    return h_flex().id("work-header").relative().size_full().pl(16).pr(8).gap(10).items_center()
      .border_b(1).border_color("#00000000").text_size(12.8)
      .child(div().absolute().left(0).top(15).w(1).h(20).bg(BAR.input))
      // The agent's name, logo and status are in the footer, by the reply box; this keeps the
      // buttons on the right.
      .child(div().flex_1().min_w(0).truncate().text_size(16).text_color(t.foreground).child(name))
      // Files and Changes are left out for now (panelButton draws them).
      .when(Boolean(server), (el) => el.child(this.chip(t, "head-server", "Open server", server,
        () => this.openUrl(server))))
      .when(this.isAgent(p), (el) => el.child(this.segmented(t, pr)));
  }
}
