// Go to a tab. Drops from the Terminals layout's space chip (popup, at: "top"). Spaces with
// something that needs you come first, quiet spaces (no agent running)
// fold into "earlier". Type to filter, ↑/↓ and Enter to go, ctrl+d to close
// a tab, Esc to leave. Last rows: new work (a tab here, a space on this
// computer or on each connected machine).
//
// Helix's copy of Herdr's picker (mod.clone): set at the sidebar's 16px rather than 13, and drawing
// its own frame (mod.json's frame "none"), since Herdr's square border showed past the corners.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { agents, spaces, terminals, run, hc, theme, settings, props, closeOverlay, openOverlay, shared, setShared } from "herdr";

const SHADOW = 16;
const TALL = 500;
const SEARCH = 42;    // the search field's height
const LEAD = SEARCH + 8;   // where the list's first row starts: under the search field, which floats over it     // the box's height, list and all   // the room left around the frame for its shadow (mod.json's size counts it)
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };

// Space colors, kept by space id in shared "space.colors": a theme
// color name ("ansi6") or a picked #rrggbb. A space seen without one gets
// the theme color fewest spaces use, once; every mod does the same in the
// same order, so they agree, and adding or renaming spaces moves nothing.
const PROJECT_COLORS = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
function spaceColors() {
  const ids = new Set(spaces().map((p) => p.id));
  const kept = Object.fromEntries(Object.entries(shared("space.colors") ?? {}).filter(([id]) => ids.has(id)));
  let changed = Object.keys(kept).length !== Object.keys(shared("space.colors") ?? {}).length;
  for (const p of spaces()) {
    if (kept[p.id] || p.name === "~") continue;
    const uses = (c) => Object.values(kept).filter((v) => v === c).length;
    kept[p.id] = PROJECT_COLORS.reduce((best, c) => (uses(c) < uses(best) ? c : best));
    changed = true;
  }
  if (changed) setShared("space.colors", kept);
  return kept;
}
function spaceColor(t, p) {
  if (p.name === "~") return t.dim;
  const c = spaceColors()[p.id] ?? PROJECT_COLORS[0];
  return c.startsWith("#") ? c : (MARK[c] ?? t[c]);
}

// A tab's status as the sidebar (mods/spaces-favicon) draws it, so the two agree: a "done" already
// read in the chat ("chat.seen") is plain idle, and an agent that reports no status is working
// while its screen says so ("chat.working").
function tabStatus(ctx, mine) {
  if (!mine.length) return ctx.status;
  const seen = shared("chat.seen") ?? [], busy = shared("chat.working") ?? [];
  const here = mine.map((a) => (a.status === "done" && seen.includes(a.terminal ?? a.address) ? "idle" : a.status));
  if (mine.some((a) => busy.includes(a.terminal ?? a.address))) here.push("working");
  return ["blocked", "done", "working", "idle"].find((x) => here.includes(x)) ?? null;
}

export default class Picker extends View {
  init(_props, cx) {
    this.filter = "";
    this.input = InputState.new({ placeholder: "Go to a tab, space or agent…" });
    this.input.on("change", (_e, cx) => {
      this.filter = this.input.value();
      this.at = this.filter ? Math.max(0, this.rows().filter(r => r.kind !== "head").findIndex(r => r.kind === "ctx")) : 0;
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.go(this.rows().filter(r => r.kind !== "head")[this.at], cx));
    this.input.focus();
    cx.timer.after(600, () => this.input.focus());
    this.at = null;
    this.scroll = 0;
    this.showEarlier = false;
    this.machines = [];
    this.handle = cx.focus_handle();
    cx.spawn(async (cx) => {
      try {
        const r = await hc(["machine", "ls", "--json"]);
        if (r.code === 0) this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => m.state === "connected" && !m.temporary).map((m) => m.name);
      } catch {}
      cx.notify();
    });
  }

  close() {
    closeOverlay(props().overlay);
  }

  rows() {
    const f = this.filter.toLowerCase();
    const all = agents();
    const live = terminals().filter((x) => x.state === "live");
    const teamOf = (addrs) => {
      let n = 0;
      const walk = (a) => live.filter((x) => x.parent === a).forEach((k) => (n++, walk(k.address)));
      addrs.forEach(walk);
      return n;
    };
    const groups = spaces().map((w) => {
      const ctxs = w.tabs
        .map((ctx) => {
          const mine = all.filter((a) => a.tab === ctx.id);
          return { w, ctx, mine, status: tabStatus(ctx, mine), team: teamOf(mine.map((a) => a.address)) };
        })
        .filter((c) => !f || [w.name, c.ctx.name, ...c.mine.map((a) => a.program?.name ?? "")].join(" ").toLowerCase().includes(f));
      return { w, ctxs };
    });
    const busy = groups.filter((p) => p.w.status && p.ctxs.length);
    const quiet = groups.filter((p) => !p.w.status && p.ctxs.length);
    busy.sort((a, b) => (b.w.status === "blocked") - (a.w.status === "blocked"));
    const out = [];
    const add = (p) => {
      out.push({ kind: "head", w: p.w });
      for (const c of p.ctxs) out.push({ kind: "ctx", ...c });
    };
    busy.forEach(add);
    if (quiet.length) {
      out.push({ kind: "earlier", count: quiet.length });
      if (this.showEarlier || f) quiet.forEach(add);
    }
    out.push({ kind: "new" });
    out.push({ kind: "space", machine: null });
    for (const m of this.machines) out.push({ kind: "space", machine: m });
    return out;
  }

  go(r, cx) {
    if (!r) return;
    if (r.kind === "earlier") {
      this.at = this.rows().filter(r => r.kind !== "head").findIndex(r => r.kind === "earlier");
      this.showEarlier = !this.showEarlier;
      this.input.focus();
      cx.notify();
      return;
    }
    this.close();
    if (r.kind === "ctx") run("tab.select", { id: r.ctx.id });
    else if (r.kind === "new") run("tab.new");
    else if (r.kind === "space") run("space.new", { machine: r.machine ?? "" });
  }

  /** A space's icon, as the sidebar draws it (mods/spaces-favicon shares its favicons as
   *  "space.icons"): its favicon, or its initial on its colour. */
  avatar(t, w, size) {
    const favicon = (shared("space.icons") ?? {})[w.id];
    return favicon
      ? h_flex().size(size).flex_none().rounded(5).overflow_hidden().child(image(favicon).size(size).rounded(5))
      : h_flex().size(size).flex_none().rounded(5).bg(spaceColor(t, w)).items_center().justify_center()
        .text_size(size * 0.6).font_bold().text_color("#ffffff").child([...w.name][0]?.toUpperCase() ?? "?");
  }

  glyph(t, st) {
    if (st === "working") return svg("mods/workspace-chrome/spinner.svg").size(14).flex_none().text_color(t.working).spin(900);
    return div().w(14).flex_none().text_color(t[st] ?? t.dim).child(st === "idle" ? "○" : st ? "●" : "·");
  }

  render() {
    const t = theme();
    const rows = this.rows();
    const pickable = rows.filter((r) => r.kind !== "head");
    // Opens on where you are.
    if (this.at === null) this.at = Math.max(0, pickable.findIndex((r) => r.kind === "ctx" && r.w.active && r.ctx.active));
    this.at = Math.min(this.at, pickable.length - 1);
    const sel = pickable[this.at];
    // One continuous strip: each row (and the group title before it) at a fixed
    // y. Scrolling moves the strip only as far as it takes to keep the selected
    // row in view, so the arrows can't run the selection off the list.
    // The strip starts at the search field's top and runs on under it, as the chat's conversation
    // runs under its reply box: rows start below it and scroll up behind it.
    const H = { head: 36, earlier: 44, new: 42, ctx: 38, space: 38 };
    const tops = [];
    let y = LEAD;
    rows.forEach((r) => { tops.push(y); y += H[r.kind] ?? 38; });
    const total = y + 10;   // a little room under the last row
    // The list takes the popup's height under the search field, scrolling right to its bottom edge.
    const height = this.listHeight ?? 400;
    const maxScroll = Math.max(0, total - height);
    this.scroll = Math.max(0, Math.min(this.scroll, maxScroll));
    const si = rows.indexOf(sel);
    if (si >= 0) {
      if (tops[si] - LEAD < this.scroll) this.scroll = tops[si] - LEAD;
      if (tops[si] + (H[sel.kind] ?? 38) > this.scroll + height) this.scroll = tops[si] + (H[sel.kind] ?? 38) - height;
    }
    const place = (el, i) =>
      el.absolute().left(0).right(0).top(tops[i] - this.scroll).bottom(height - (tops[i] + (H[rows[i].kind] ?? 38) - this.scroll));
    const visible = (i) => (tops[i] + (H[rows[i].kind] ?? 38) > this.scroll && tops[i] < this.scroll + height);

    const row = (r) => {
      if (r.kind === "head") {
        return h_flex()
          .h(H.head)
          .px(10)
          .pb(3)
          .gap(8)
          .items_end()
          .text_size(13.5)
          .font_semibold()
          .text_color(t.dim)
          .child(this.avatar(t, r.w, 22))
          .child(r.w.name);
      }
      if (r.kind === "earlier") {
        return h_flex()
          .id("pk-earlier")
          .mt(6)
          .h(H.earlier - 6)
          .px(10)
          .items_center()
          .border_t(1)
          .border_color(t.border)
          .text_size(14.5)
          .text_color(t.dim)
          .cursor_pointer()
          .when(r === sel, (el) => el.bg(t.hover).text_color(t.foreground))
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => this.go(r, cx))
          .child(`earlier: ${r.count} quiet space${r.count > 1 ? "s" : ""} ${this.showEarlier ? "▴" : "▾"}`);
      }
      const on = r === sel;
      if (r.kind === "new" || r.kind === "space") {
        const label = r.kind === "new" ? "new tab" : r.machine ? `new space on ${r.machine}` : "new space";
        return h_flex()
          .id(r.kind === "new" ? "pk-new" : `pk-space-${r.machine ?? "here"}`)
          .mx(4)
          .when(r.kind === "new", (el) => el.mt(4))
          .px(10)
          .h(38)
          .items_center()
          .rounded(8)
          .gap(8)
          .text_color(t.muted)
          .cursor_pointer()
          .when(on, (el) => el.bg(t.hover))
          .hover((s) => s.bg(t.hover))
          .on_click(() => this.go(r))
          .child(div().w(14).child("+"))
          .child(label);
      }
      const who = r.mine.map((a) => a.program?.name ?? "agent").join(" · ");
      const here = r.w.active && r.ctx.active;
      return h_flex()
        .id(`pk-${r.ctx.id}`)
        .mx(4)
        .px(10)
        .h(38)
        .rounded(8)
        .gap(10)
        .items_center()
        .cursor_pointer()
        .when(on, (el) => el.bg(t.hover))
        .hover((s) => s.bg(t.hover))
        .on_click(() => this.go(r))
        .child(this.glyph(t, r.status))
        .child(div().flex_1().truncate().text_color(t.foreground).when(here, (d) => d.font_semibold()).child(r.ctx.name))
        .when(r.status === "blocked", (el) => el.child(div().text_size(13.5).text_color(t.blocked).child("needs you")))
        .when(r.status === "done", (el) => el.child(div().text_size(13.5).text_color(t.done).child("finished")))
        .child(div().text_size(13.5).text_color(t.dim).child(who + (r.team ? `  +${r.team}` : "")));
    };

    // Inset in its popup, which clips: room for the shadow all round.
    // The dialog is as tall as what it holds, centred in the window, so the box sets its own
    // height: TALL, or less in a short window (0.8 of it at most).
    const zoom = Number(settings()?.zoom) || 1;
    const tall = Math.min(TALL, Math.floor((window.viewport_size?.()?.height ?? 900) / zoom * 0.8) - 2 * SHADOW);
    return div().w_full().p(SHADOW).child(v_flex()
      .id("picker")
      .track_focus(this.handle)
      .w_full()
      .h(tall)
      .min_h(0)
      .pt(20)
      .px(20)
      .gap(8)
      .bg(t.popover)
      .rounded(14)
      .border_1()
      .border_color(t.border)
      .shadow_lg()
      .overflow_hidden()
      .text_size(16)
      .on_key_down((e, cx) => {
        const k = e.key;
        if (k === "escape") return this.close();
        if (k === "down") this.at = (this.at + 1) % pickable.length;
        else if (k === "up") this.at = (this.at + pickable.length - 1) % pickable.length;
        else if (k === "d" && e.modifiers.control) {
          if (sel?.kind === "ctx") {
            this.close();
            run("tab.close", { id: sel.ctx.id });
          }
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().items_center().child(div().flex_1().text_size(18).font_semibold().text_color(t.foreground).child("Go to…")).child(div().id("picker-esc").px(6).py(2).rounded(5).text_size(13.5).text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => this.close()).child("Esc")))
      .child(div().relative().flex_1().min_h(0).child(
        v_flex()
          .id("pk-list")
          .absolute()
          .inset_0()
          .on_size_change((size, cx) => {
            this.listHeight = size.height / settings().zoom;
            cx.notify();
          })
          .overflow_hidden()
          .when(maxScroll > 0, (el) =>
            el.on_scroll_wheel((e, cx) => {
              this.scroll = Math.max(0, Math.min(this.scroll - e.delta.y, maxScroll));
              // The selection follows the wheel, so the next frame doesn't scroll back to it.
              while (this.at < pickable.length - 1 && tops[rows.indexOf(pickable[this.at])] - LEAD < this.scroll) this.at++;
              while (this.at > 0 && tops[rows.indexOf(pickable[this.at])] + (H[pickable[this.at].kind] ?? 38) > this.scroll + height) this.at--;
              cx.notify();
            }))
          .children(rows.map((r, i) => (visible(i) ? place(row(r), i) : null)).filter(Boolean)))
        // Behind the field, the popup's own colour: the field's is see-through, and the rows under it
        // showed through it and in its rounded corners.
        .child(div().absolute().top(0).left(0).right(0).h(SEARCH).bg(t.popover))
        .child(
          h_flex().absolute().top(0).left(0).right(0).h(SEARCH).px(12).gap(10).items_center().rounded(10)
            .border_1().border_color(t.accent).bg(t.background)
            .child(svg("mods/workspace-chrome/search.svg").size(18).text_color(t.dim))
            .child(Input.new(this.input).flex_1().h_full().text_size(16).text_color(t.foreground)))));
  }
}
