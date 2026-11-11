import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, run, props, window, updates, layout, openOverlay } from "herdr";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;
// The sidebar wears a palette of its own: the deep navy of the reference, rather than whatever
// chrome the app's theme gives the rest of the window. Only the names the sidebar paints with are
// replaced — a status colour (working, blocked, done) still comes from the theme, so an agent
// means the same thing on both sides of the window.
const SIDE = {
  chrome: "#111729", background: "#111729", surface: "#161d31", raised: "#1a2234",
  popover: "#161d31", hover: "#1a2234", selected: "#20293a",
  border: "#1e2639", input: "#2a3349",
  foreground: "#edf2f7", muted: "#9ca2b5", dim: "#6d7385",
  idle: "#6d7385", unknown: "#4a5468",
};
const skin = () => ({ ...theme(), ...SIDE });


export default class WorkspaceChrome extends View {
  button(id, label, action) {
    const t = skin();
    return div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(action).child(label);
  }
  render() {
    const t = skin();
    const collapsed = narrow();
    if (props()?.footer) {
      const row = (id, icon, label, dim, action) => h_flex().id(id).h(28).px(8).gap(9).items_center().rounded(8)
        .text_color(dim ? t.dim : t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
        .on_click(action).child(svg(`mods/chrome-plain/${icon}.svg`).size(14))
        .when(!collapsed, el => el.child(label));
      return v_flex().size_full().bg(t.chrome).border_t(1).border_color(t.border).px(8).pt(4).pb(8).text_size(14)
        .child(row("settings", "settings", "Settings", false, () => run("app.settings"))
          .when(Boolean(updates().app.ready), el => el.child(div().size(6).rounded_full().bg(t.accent))));
      // Add machine is left out; the machines list in Settings adds one too.
    }
    // The sidebar's top row, as the Figma sidebar has it: the window's buttons, then search and
    // Settings as 24px icons at the right, 12 apart and 24 in from the edge. Settings carries the
    // update dot that its own row at the foot of the sidebar used to.
    // Each is a 32px target lit across all of it under the pointer, like the sidebar's chevrons and
    // + buttons; negative margins keep the 24px icons where the design puts them.
    const icon = (id, name, tip, action, extra) => div().id(id).relative().w(32).h(32).mx(-4).my(-4).flex_none()
      .flex().items_center().justify_center().rounded(6).cursor_pointer()
      .hover(s => s.bg("#ffffff1a")).tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(action)
      .child(svg(`mods/spaces-favicon/icons/${name}.svg`).size(24).text_color("#ffffff"))
      .when(Boolean(extra), el => el.child(extra));
    const ready = Boolean(updates().app.ready);
    return h_flex().size_full().bg(t.chrome).border_b(1).border_color("#ffffff1a").pl(collapsed ? 6 : 16).pr(24).gap(12).items_center()
      .when(window()?.platform === "macos" && !window()?.fullscreen && !collapsed, el => el.pl(92))
      .when(!collapsed, el => el.child(div().flex_1()))
      .when(!collapsed, el => el.child(icon("search", "search", "Search", () => run("mod.open", { name: "picker" }))))
      .when(!collapsed, el => el.child(icon("settings", "settings", "Settings", () => run("app.settings"),
        ready ? div().absolute().right(4).top(4).size(7).rounded_full().bg(t.accent) : null)));
  }
}
