// The window's header: what is shown in the work area, and the switch between its two halves.
//
// It carries what the conversation used to put above itself — the agent's name and folder, its
// branch's pull request, a dev server it started, and Chat | Terminal — so the conversation starts
// at its first message. The switch is the layout's stack (STACK/CHAT/TERM), as in the chat mod.

import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, focused, theme, run, layout, exec, shared, setShared, spaces, nextCommand } from "herdr";

const STACK = "main", CHAT = "main-chat", TERM = "main-term", CHANGES = "main-changes", PULL = "main-pr";
const MODE = "chat.mode";           // the half the person last asked for, shared with the chat mod
const SERVERS = "chat.servers";     // folder → its dev server, published by the chat mod
const RUNNING = "chat.running";     // terminals running an agent, published by the spaces list
const PR_MS = 60000;                // between asking GitHub about the branch's pull request
const META = "chat.meta";          // terminal → what its log says, the linked pull request among it
// The repo's main checkout for a folder (its worktrees share one git directory), or nothing for a
// folder outside git.
const MAIN_CHECKOUT = `cd "$0" 2>/dev/null || exit 1; d=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || exit 2; `
  + `[ "$(basename "$d")" = .git ] && d=$(dirname "$d"); printf '%s' "$d"`;
// The size of a checkout's Changes, as "added deleted": what changed since the branch left the default
// branch, committed or not, and the lines of the files git does not track yet (the first 50) — as
// mods/pr-panel measures it. With a branch as "$1", that branch's commits instead.
const COUNTS = String.raw`
cd "$0" 2>/dev/null || exit 1
base=$(git rev-parse --abbrev-ref origin/HEAD 2>/dev/null)
if [ -z "$base" ] || [ "$base" = origin/HEAD ]; then
  for b in main master; do git rev-parse -q --verify "$b" >/dev/null && base=$b && break; done
fi
if [ -n "$1" ]; then
  mb=$(git merge-base "$1" "$base") || exit 1
  git diff --numstat "$mb" "$1" | awk '$1 ~ /^[0-9]+$/ { a += $1; d += $2 } END { printf "%d %d", a, d }'
  exit 0
fi
mb=$(git merge-base HEAD "$base" 2>/dev/null || git rev-parse HEAD) || exit 1
{ git diff --numstat "$mb"
  git ls-files --others --exclude-standard | head -n 50 | while IFS= read -r f; do
    printf '%s\t0\n' "$(wc -l < "$f" 2>/dev/null || echo 0)"
  done
} | awk '$1 ~ /^[0-9]+$/ { a += $1; d += $2 } END { printf "%d %d", a, d }'
`;
// Where a pull request the agent linked lives on its machine, as "$0" the agent's folder, "$1"
// owner/name and "$2" its branch: that folder's own repository, else one of that name beside it or
// in the usual places — and in it, the worktree on the branch if there is one. An agent often
// works in a checkout other than the folder it was started in. A second line names the branch to
// measure when no folder has it checked out (it may only be on origin).
const CHECKOUT = String.raw`
mine() { git -C "$1" remote get-url origin 2>/dev/null | grep -Eiq "[/:]$2(\.git)?/?$"; }
name=$(basename "$1")
top=$(git -C "$0" rev-parse --show-toplevel 2>/dev/null)
for d in "$top" "$0/$name" "$(dirname "$0")/$name" "$HOME/Work/$name" "$HOME/Code/$name" "$HOME/src/$name" "$HOME/$name"; do
  [ -n "$d" ] && [ -d "$d" ] && mine "$d" "$1" || continue
  w=$(git -C "$d" worktree list --porcelain | awk -v b="branch refs/heads/$2" '/^worktree /{p=substr($0,10)} $0==b{print p; exit}')
  [ -n "$w" ] && { printf %s "$w"; exit 0; }
  ref=
  if [ -n "$2" ]; then
    if git -C "$d" rev-parse -q --verify "refs/heads/$2" >/dev/null; then ref=$2
    elif git -C "$d" rev-parse -q --verify "refs/remotes/origin/$2" >/dev/null; then ref=origin/$2; fi
  fi
  printf '%s\n%s' "$d" "$ref"; exit 0
done
exit 1
`;
const COUNTS_MS = 5000;             // between measuring the shown checkout's Changes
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
    this.counts = new Map();   // "machine|folder" -> { add, del, at }: each checkout's Changes, as last measured
    cx.timer.every(2000, (cx) => cx.spawn((cx) => this.checkPr(cx)));
    cx.timer.every(250, () => this.publishPr());
    cx.timer.every(1000, (cx) => cx.spawn((cx) => this.countChanges(cx)));
    cx.spawn((cx) => this.checkPr(cx));
    // "work-header.new_tab" (⌘T in keys.json): a terminal in a new tab of the shown space.
    // "work-header.pull_request" and "work-header.changes": the tab's pull request, or its own
    // changes, in the main area.
    // "work-header.focus_chat" (⌘L): the reply box, from anywhere. It goes through here because the
    // header is always up, and a command only reaches a mod that is shown — the chat may not be.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "new_tab") await this.newTab();
        else if (c === "focus_chat") this.focusChat();
        else if (c === "pull_request" && this.shownPr()) this.pick(PULL);
        else if (c === "changes" && this.hasChanges(this.pane())) this.pick(CHANGES);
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
    this.prs.set(key, { pr: known?.pr ?? null, at: Date.now() });
    let pr = null;
    try {
      const r = await exec("gh", ["pr", "view", ...(linked ? [linked] : []), "--json", "url,number,title,state,isDraft,headRefName"],
        { cwd: p.cwd, on: machineOf(p.terminal) });
      const d = r.code === 0 ? JSON.parse(r.stdout || "{}") : {};
      if (d.url) {
        pr = { url: d.url, number: d.number, title: d.title ?? "", head: d.headRefName ?? "",
               state: d.isDraft ? "DRAFT" : String(d.state ?? "").toUpperCase() };
      }
    } catch { /* no gh, no GitHub remote, or no pull request for this branch */ }
    // A linked one is offered even when GitHub can't be asked about it, as Claude Code does.
    const link = (shared(META) ?? {})[p.terminal ?? ""]?.pr;
    if (!pr && linked && link) pr = { url: link.url, number: link.number, title: "", state: "", head: "" };
    // Changes are measured where a linked one was made, which need not be the agent's folder.
    const repo = linked && pr ? /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(pr.url)?.[1] : null;
    if (repo) {
      try {
        const r = await exec("sh", ["-c", CHECKOUT, p.cwd, repo, pr.head], { on: machineOf(p.terminal) ?? undefined, timeout: 15000 });
        const [checkout, ref] = r.code === 0 ? r.stdout.split("\n") : [];
        if (checkout?.trim()) { pr.checkout = checkout.trim(); pr.ref = ref?.trim() || null; }
      } catch { /* the machine is away */ }
    }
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
    // The Changes half shows the branch's own changes, from its checkout.
    const diff = this.hasChanges(p) ? { cwd: this.changesCwd(p), ref: this.changesRef(p), on: machineOf(p.terminal) } : null;
    if (JSON.stringify(diff) !== JSON.stringify(shared("header.diff") ?? null)) setShared("header.diff", diff);
    // Either half, on a tab without it, gives way to the conversation (or, with no agent, the
    // terminal).
    const shown = this.stackChild();
    if ((shown === PULL && !pr) || (shown === CHANGES && !diff)) this.pick(this.isAgent(p) ? CHAT : TERM);
  }

  /** Measures the shown tab's Changes for its button, when they are older than COUNTS_MS. */
  async countChanges(cx) {
    const p = this.pane();
    if (!this.hasChanges(p)) return;
    const cwd = this.changesCwd(p), ref = this.changesRef(p), on = machineOf(p.terminal), key = `${on ?? ""}|${cwd}|${ref ?? ""}`;
    const known = this.counts.get(key);
    if (known && Date.now() - known.at < COUNTS_MS) return;
    this.counts.set(key, { add: known?.add ?? null, del: known?.del ?? null, at: Date.now() });
    try {
      const r = await exec("sh", ["-c", COUNTS, cwd, ref ?? ""], { on: on ?? undefined, timeout: 15000 });
      const [add, del] = r.code === 0 ? r.stdout.trim().split(" ").map(Number) : [null, null];
      if (add !== known?.add || del !== known?.del) {
        this.counts.set(key, { add, del, at: Date.now() });
        cx.notify();
      }
    } catch { /* the machine is away: what it had stays */ }
  }

  /** Whether a tab offers Changes: an agent's, in a git checkout. */
  hasChanges(p) {
    return this.isAgent(p) && Boolean(this.changesCwd(p));
  }

  /** The checkout whose Changes a tab shows: where its linked pull request was made, else its own
   *  folder when that is in git. */
  changesCwd(p) {
    const key = this.prKey(p);
    const pr = key ? this.prs.get(key)?.pr : null;
    return pr?.checkout ?? (p?.cwd && p?.branch ? p.cwd : null);
  }

  /** The branch to measure there when that checkout is on another one, else null: the working tree. */
  changesRef(p) {
    const key = this.prKey(p);
    return (key ? this.prs.get(key)?.pr?.ref : null) ?? null;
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
    setShared(MODE, child === CHAT ? "chat" : child === PULL ? "pr" : child === CHANGES ? "changes" : "term");
    run("layout.select", { stack: STACK, child });
    const p = this.pane();
    if (child === TERM && p) run("pane.focus", { pane: p.pane });
  }

  segmented(t, pr) {
    const shown = this.stackChild();
    // At the sidebar's 16px, in the Display family's real Medium like the name beside it.
    const seg = (id, label, active, child, extra) => div().id(id).px(12).h(30).flex().items_center().rounded(6)
      .text_size(16).font_family("SF Pro Display").font_medium()
      .bg(active ? SEG_ON : "#00000000").text_color(active ? "#ffffff" : "#ffffffb3")
      .when(!active, (el) => el.hover((s) => s.bg("#ffffff14").text_color("#ffffff")))
      // ⌘-click on the pull request opens it on GitHub instead.
      .on_click((e, cx) => (child === PULL && pr && e?.modifiers?.platform ? cx.open_url(pr.url) : this.pick(child)))
      .child(label)
      .when(Boolean(extra), (el) => el.gap(6).child(extra));
    // The same outline the chips beside it wear, around a 1px inset.
    // On a darker well than the bar, so the halves not picked read clearly against it.
    return h_flex().flex_none().p(1).gap(2).rounded(8).bg("#0000004d")
      .border_1().border_color(t.input)
      .child(seg("head-chat", "Chat", shown === CHAT, CHAT))
      .child(seg("head-term", "Terminal", shown === TERM, TERM))
      .when(this.hasChanges(this.pane()), (el) => el.child(seg("head-changes", "Changes", shown === CHANGES, CHANGES, this.changeCounts())))
      // Only for a branch that has one.
      .when(Boolean(pr), (el) => el.child(seg("head-pr", "Pull request", shown === PULL, PULL)
        .tooltip(`#${pr.number} ${pr.title ?? ""} (⌘-click to open on GitHub)`)));
  }

  /** "+12 −3" after the Changes label, in GitHub's greens and reds for a dark ground; nothing until
   *  measured, or when there is nothing to show. */
  changeCounts() {
    const p = this.pane();
    const c = p && this.counts.get(`${machineOf(p.terminal) ?? ""}|${this.changesCwd(p)}|${this.changesRef(p) ?? ""}`);
    if (!c || c.add == null || (!c.add && !c.del)) return null;
    return h_flex().gap(4).text_size(14).font_family("SF Mono")
      .child(div().text_color("#3fb950").child(`+${c.add}`))
      .child(div().text_color("#f85149").child(`−${c.del}`));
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
      .when(Boolean(server), (el) => el.child(this.chip(t, "head-server", "Open server", server,
        (_e, cx) => cx.open_url(server))))
      .when(this.isAgent(p), (el) => el.child(this.segmented(t, pr)));
  }
}
