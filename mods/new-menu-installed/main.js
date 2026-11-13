import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, spaces, panes, knownAgents, run, openOverlay, closeOverlay, props, window, keys, shared, setShared, exec } from "herdr";

// A new tab or agent starts in the space's main checkout — the repo's own folder, not the worktree
// the focused terminal happens to be in — which is where master/main lives. Herdr would start it
// wherever the focused terminal is. The checkout is not switched to master/main: that would move
// whatever is being worked on there; it is simply the folder that branch is kept in.
const MAIN_CHECKOUT = `cd "$0" 2>/dev/null || exit 1; d=$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null) || exit 2; `
  + `[ "$(basename "$d")" = .git ] && d=$(dirname "$d"); printf '%s' "$d"`;

// The agents the Figma design has a logo for (mods/spaces-favicon/icons/agent-<name>.svg, as the
// sidebar draws them), and the colour each is drawn in; null, the menu's own text colour.
const LOGOS = [[/claude/i, "claude", "#d97757"], [/codex/i, "codex", null], [/cursor/i, "cursor", null]];
const logo = (name, color, t) => svg(`mods/spaces-favicon/icons/agent-${name}.svg`).size(16).text_color(color ?? t.foreground);
function agentIcon(a, t) {
  const hit = LOGOS.find(([re]) => re.test(`${a.key ?? ""} ${a.name ?? ""}`));
  if (hit) return logo(hit[1], hit[2], t);
  return a.tint ? svg(a.icon).size(16).text_color(t.foreground) : image(a.icon).size(16);
}

const RADIUS = 12;   // the menu's corners, the sidebar's and the chat's rounding

// The last agents each machine reported, shown at once while knownAgents() checks again.
const KNOWN = "new-menu.agents";

function shortcut(name) {
  const k = keys().find(b => b.section === "global" && b.action === name);
  if (!k?.keys.trim()) return "";
  const mac = window()?.platform === "macos";
  const names = mac ? { ctrl: "⌃", alt: "⌥", shift: "⇧", cmd: "⌘", fn: "fn" } : { ctrl: "Ctrl", alt: "Alt", shift: "Shift", cmd: "Super", fn: "Fn" };
  const alias = { secondary: mac ? "cmd" : "ctrl", super: "cmd", win: "cmd" };
  return k.keys.trim().split(/\s+/).map(stroke => {
    const parts = stroke.split("-");
    let key = parts.pop();
    if (key === "") { key = "-"; parts.pop(); }
    const held = new Set(parts.map(m => alias[m.toLowerCase()] ?? m.toLowerCase()));
    if (/^[A-Z]$/.test(key)) held.add("shift");
    const label = key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1).toLowerCase();
    return [...Object.keys(names).filter(m => held.has(m)).map(m => names[m]), label].join(mac ? "" : "+");
  }).join(" ");
}

export default class NewMenu extends View {
  init(_props, cx) {
    const machine = spaces().find(s => s.active)?.machine;
    const where = machine ?? "";
    this.agents = shared(KNOWN)?.[where] ?? [];
    this.handle = cx.focus_handle();
    this.handle.focus();
    // Where new tabs go, worked out while the menu is up. Not a repo (or no folder): Herdr's own
    // choice stands.
    const space = spaces().find(s => s.active);
    const start = panes().find(p => p.focused && p.cwd)?.cwd ?? panes().find(p => space?.tabs?.some(t => t.id === p.tab) && p.cwd)?.cwd ?? space?.folder;
    this.home = null;
    this.homeReady = !start ? Promise.resolve() : exec("sh", ["-c", MAIN_CHECKOUT, start], { on: machine ?? undefined })
      .then(r => { if (r.code === 0 && (r.stdout ?? "").trim()) this.home = r.stdout.trim(); })
      .catch(() => {});
    cx.spawn(async cx => {
      try {
        this.agents = await knownAgents({ on: machine });
        setShared(KNOWN, { ...shared(KNOWN), [where]: this.agents });
      }
      catch { this.failed = true; }
      cx.notify();
    });
  }
  row(id, icon, name, action, hint = "", enabled = true) {
    const t = theme();
    return h_flex().id(id).h(34).px(10).gap(10).rounded(RADIUS - 6).items_center().flex_none()
      .text_color(enabled ? t.foreground : t.dim).when(enabled, el => el.hover(s => s.bg(t.selected)))
      .on_click((_e, cx) => { if (enabled) cx.spawn(async () => { await this.homeReady; closeOverlay(props().overlay); action(); }); })
      .child(icon).child(div().flex_1().child(name)).child(div().text_size(12).text_color(t.dim).child(hint));
  }
  render() {
    const t = theme();
    const space = spaces().find(s => s.active);
    const installed = this.agents.filter(a => a.installed);
    // Only agents this machine can start: Herdr's menu also offers two it could not, marked
    // "not installed", which are dropped here.
    const choices = installed;
    // As tall as its rows: every agent is listed in full, none behind a scroll. The popup takes this
    // height, up to the most it is opened with.
    // It draws its own frame (opened with frame: "none"): corners rounded and clipped, so a lit row
    // at the top or bottom stays inside them, rows inset by 6px with corners 6px tighter, so their
    // curves run alongside the frame's. Text at the window's own 14px.
    return v_flex().w_full().bg(t.popover).rounded(RADIUS).border_1().border_color(t.border).shadow_lg()
      .overflow_hidden().p(6).text_size(14)
      .id("new-menu").track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.modifiers.control || e.modifiers.platform || e.modifiers.alt) return;
        const agent = /^[1-9]$/.test(e.key) ? installed[Number(e.key) - 1] : null;
        if (!agent) return;
        cx.spawn(async () => {
          await this.homeReady;
          closeOverlay(props().overlay);
          run("tab.new", { name: agent.name, space: space?.id, argv: agent.run, folder: this.home ?? undefined });
        });
      })
      .child(this.row("terminal", logo("terminal", null, t), "Terminal", () => run("tab.new", { space: space?.id, folder: this.home ?? undefined }), shortcut("tab.new")))
      .child(div().px(10).pt(8).pb(4).text_size(12).text_color(t.dim).child("Start an agent"))
      .child(v_flex().flex_none()
        .children(choices.map((a, i) => this.row(a.key, agentIcon(a, t), a.name,
          () => run("tab.new", { name: a.name, space: space?.id, argv: a.run, folder: this.home ?? undefined }), a.installed ? (i < 9 ? String(i + 1) : "") : "not installed", a.installed)))
        .when(this.agents.length === 0, el => el.child(div().px(9).py(6).text_color(t.dim).child(this.failed ? "Could not load agents" : "Checking installed agents…"))))
      .child(div().h(1).mx(4).my(6).bg(t.border))
      .child(this.row("space", div().w(16).flex().justify_center().child("+"), "New space", () => run("space.new"), shortcut("space.new")))
      .child(this.row("worktree", svg("mods/workspace-chrome/branch.svg").size(16), "New worktree…", () => openOverlay({ mod: "worktree", kind: "dialog", width: 460, height: 280, props: { space: space?.id, folder: panes().find(p => p.focused)?.cwd, action: "new" } }), "", Boolean(space)))
      .child(this.row("worktree-open", svg("mods/workspace-chrome/branch.svg").size(16), "Open worktree\u2026", () => openOverlay({ mod: "worktree", kind: "dialog", width: 560, height: 480, props: { space: space?.id, folder: panes().find(p => p.focused)?.cwd, action: "open" } }), "", Boolean(space)));
  }
}
