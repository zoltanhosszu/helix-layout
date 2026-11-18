import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, run, props, updates, layout, shared, setShared } from "herdr";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 100;
// The button at the bar's right end folds the sidebar to icons (mods/spaces-favicon draws that):
// two rails wide, the machines' and the panel's; opened, it is its usual width again.
const COLLAPSED = "sidebar.collapsed";
const RAIL = 64, WIDE = 395;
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
        .text_color(dim ? t.dim : t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(action).child(svg(`mods/chrome-plain/${icon}.svg`).size(14))
        .when(!collapsed, el => el.child(label));
      return v_flex().size_full().bg(t.chrome).border_t(1).border_color(t.border).px(8).pt(4).pb(8).text_size(14)
        .child(row("settings", "settings", "Settings", false, () => run("app.settings"))
          .when(Boolean(updates().app.ready), el => el.child(div().size(6).rounded_full().bg(t.accent))));
      // Add machine is left out; the machines list in Settings adds one too.
    }
    // The sidebar's top row: the window's own buttons, then the name of the machine the panel below
    // shows (published by mods/spaces-favicon), on the same edge as the panel's text —
    // 88px in: the 64px rail, the panel's 8px and a row's 16px. Search and Settings live at the
    // foot of the rail.
    const title = shared("sidebar.title") ?? "";
    const folded = Boolean(shared(COLLAPSED));
    const toggle = () => {
      if (folded) {
        // The sidebar (mods/spaces-favicon) leaves the collapsed view itself once it is this wide;
        // clearing the flag first would have it snap shut again while still narrow.
        run("layout.resize", { id: "sidebar", px: WIDE });
      } else {
        setShared(COLLAPSED, true);
        run("layout.resize", { id: "sidebar", px: RAIL * 2 });
      }
    };
    // Its right edge 16px in: centred over the panel when that is a rail's width.
    const fold = h_flex().id("sidebar-fold").size(32).flex_none().items_center().justify_center().rounded(8)
      // The same white as the header's Files and Changes buttons (mods/work-header), and their hover.
      .text_color("#ffffffb3").hover((st) => st.bg("#ffffff1a").text_color("#ffffff"))
      .tooltip(folded ? "Expand sidebar" : "Collapse sidebar")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(toggle)
      .child(svg("mods/chrome-plain/panel-left.svg").size(20));
    // A new space is the New under the machine's spaces in the panel (mods/spaces-favicon).
    return h_flex().size_full().pl(folded ? 0 : 88).pr(16).gap(8).items_center()
      .when(!collapsed && !folded && Boolean(title), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(16).text_color("#ffffff").child(title)))
      .when(collapsed || folded || !title, (el) => el.child(div().flex_1()))
      .when(!collapsed, (el) => el.child(fold));
  }
}
