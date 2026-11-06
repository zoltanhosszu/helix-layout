// The pull requests a conversation names, as a side panel beside Files and Changes. Its folder
// is still `github`: the layout, the button and this mod's state all hang on that name.
//
// The chat mod reads the agent's log and publishes what it finds there (full github.com/.../pull/N
// links, and #numbers against the agent's own origin) under the shared key below. This panel has
// no log of its own: it draws that list, asks `gh` for each title once, and opens one in the
// browser when it is clicked.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { shared, theme, layout, exec, window as appWindow } from "herdr";

const PRS = "github.prs";
const LOOK_MS = 1500;     // between title lookups, so a long list arrives in order and unhurried

const STATE_COLOR = (t) => ({
  OPEN: t.working, MERGED: t.accent, CLOSED: t.blocked, DRAFT: t.dim,
});

export default class GitHub extends View {
  init(_props, cx) {
    this.titles = new Map();   // url → { title, state } | "missing"
    this.busy = false;
    cx.timer.every(LOOK_MS, (cx) => cx.spawn((cx) => this.look(cx)));
  }

  feed() {
    const d = shared(PRS);
    return d && Array.isArray(d.items) ? d : { items: [], addr: null, cwd: null, machine: null };
  }

  /** Newest mention first, without the ones GitHub says are not there. A bare #number is read
   *  against the agent's own repository, so a number belonging to some other repo would otherwise
   *  show here as a link that goes nowhere. */
  items() {
    return [...this.feed().items].reverse().filter((i) => this.titles.get(i.url) !== "gone");
  }

  /** Whether this panel is the one the side panel shows. */
  shown() {
    let panel = null, body = null;
    const walk = (n) => {
      if (!n || typeof n !== "object") return;
      if (n.id === "panel") panel = n;
      if (n.id === "panel-body") body = n;
      for (const c of n.children ?? []) walk(c);
    };
    walk(layout());
    if (!panel || !body) return true;
    return !panel.hidden && (body.active ?? body.children?.[0]?.id) === "github";
  }

  /** One title at a time, from the agent's own machine so `gh` is the one that is signed in. */
  async look(cx) {
    if (this.busy || !this.shown()) return;
    const feed = this.feed();
    const next = this.items().find((i) => !this.titles.has(i.url));
    if (!next) return;
    this.busy = true;
    try {
      const r = await exec("gh", ["pr", "view", String(next.number), "--repo", next.repo,
        "--json", "title,state,isDraft"], { cwd: feed.cwd ?? undefined, on: feed.machine ?? undefined });
      const d = JSON.parse(r.stdout || "{}");
      const err = String(r.stderr ?? "");
      this.titles.set(next.url, d.title
        ? { title: d.title, state: d.isDraft ? "DRAFT" : String(d.state ?? "").toUpperCase() }
        : /could not resolve|no pull requests|not found/i.test(err) ? "gone" : "missing");
    } catch {
      this.titles.set(next.url, "missing");   // no gh here, or no access to that repo
    } finally {
      this.busy = false;
      cx.notify();
    }
  }

  open(url) {
    const platform = appWindow()?.platform ?? "macos";
    const argv = platform === "macos" ? ["open", [url]]
      : platform === "windows" ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
    exec(argv[0], argv[1]).catch(() => {});
  }

  row(t, item, i) {
    const got = this.titles.get(item.url);
    const known = got && got !== "missing" ? got : null;
    const colors = STATE_COLOR(t);
    return h_flex().id(`pr-${i}`).w_full().px(8).py(7).gap(8).items_start().rounded(7).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(() => this.open(item.url))
      .child(svg("mods/github/pr.svg").size(13).flex_none().mt(2)
        .text_color(known ? colors[known.state] ?? t.muted : t.dim))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(h_flex().w_full().gap(6).items_center()
          .child(div().flex_none().font_medium().text_size(12.5).text_color(t.foreground).child(`#${item.number}`))
          .child(div().flex_1().truncate().text_size(12.5).text_color(known ? t.foreground : t.dim)
            .child(known ? known.title : "…")))
        .child(div().truncate().text_size(11).text_color(t.dim).child(item.repo)));
  }

  render() {
    const t = theme();
    const items = this.items();
    return v_flex().id("github-panel").size_full().min_h(0).rounded(10).overflow_hidden()
      .bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().flex_1().truncate().font_semibold().child("Pull requests"))
        .when(items.length > 0, (el) => el.child(div().text_size(12).text_color(t.dim).child(String(items.length)))))
      .when(items.length === 0, (el) => el.child(v_flex().flex_1().items_center().justify_center().px(20)
        .child(div().text_size(12).text_color(t.muted).child("No pull requests mentioned yet."))))
      .when(items.length > 0, (el) => el.child(v_flex().id("github-list").flex_1().min_h(0).p(6).gap(1)
        .overflow_y_scrollbar().children(items.map((item, i) => this.row(t, item, i)))));
  }
}
