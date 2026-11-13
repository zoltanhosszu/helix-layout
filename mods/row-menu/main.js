// The right-click menu of a tab's row in the sidebar (mods/spaces-favicon): Herdr's own tab items
// (as its `menu` mod has them) and, for a tab on a git branch, Copy branch name. Opened as a popup
// with props { target: { id, space }, branch }. ↑/↓ move, Enter runs, Esc closes.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, theme, keys, exec, notify, window as win } from "herdr";

/** [label, icon, what it does] for each item. */
function items(p) {
  const tg = p?.target ?? {};
  return [
    ["Rename", "square-pen", () => run("tab.rename", { id: tg.id })],
    ["New tab", "plus", () => run("tab.new", { space: tg.space }), "tab.new"],
    ...(p?.branch ? [["Copy branch name", "git-branch", () => copy(p.branch)]] : []),
    ["Close", "x", () => run("tab.close", { id: tg.id }), "tab.close"],
  ];
}

/** Puts text on the clipboard, as the chat copies a code block (pbcopy, clip or xclip). */
async function copy(text) {
  const platform = win()?.platform ?? "macos";
  const tool = platform === "macos" ? "pbcopy" : platform === "windows" ? "clip" : "xclip -selection clipboard";
  try {
    const r = await exec("sh", ["-c", `printf %s '${text.replace(/'/g, "'\\''")}' | ${tool}`]);
    notify(r.code === 0 ? { title: "Copied", body: text, timeout: 1500 }
      : { title: "Could not copy", body: (r.stderr ?? "").trim().slice(0, 80), level: "error" });
  } catch (e) {
    notify({ title: "Could not copy", body: String(e?.message ?? e).slice(0, 80), level: "error" });
  }
}

// The key bound to a command, for the hint on the right.
function shortcut(name) {
  const k = name && keys().find((b) => b.section === "global" && b.action === name);
  return k ? k.keys : "";
}

export default class RowMenu extends View {
  init(_props, cx) {
    this.at = 0;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  choose(i, cx) {
    const it = items(props())[i];
    if (!it) return;
    closeOverlay(props()?.overlay);
    cx.spawn(async () => { await it[2](); });
  }

  render() {
    const t = theme();
    const list = items(props());
    return v_flex().id("row-menu").track_focus(this.handle).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % list.length;
        else if (e.key === "up") this.at = (this.at + list.length - 1) % list.length;
        else if (e.key === "enter") this.choose(this.at, cx);
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.notify();
      })
      .children(list.map((it, i) => v_flex()
        // Close stands apart, under a rule, as in Herdr's menu.
        .when(i > 0 && it[0] === "Close", (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
        .child(h_flex().id(`ri-${i}`).h(31).px(8).gap(9).rounded(7).items_center().justify_between()
          .text_color(t.foreground)
          .when(i === this.at, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.choose(i, cx))
          .child(svg(`mods/workspace-chrome/${it[1]}.svg`).size(14).flex_none().text_color(t.muted))
          .child(div().flex_1().child(it[0]))
          .child(div().text_size(11).text_color(t.dim).child(shortcut(it[3]))))));
  }
}
