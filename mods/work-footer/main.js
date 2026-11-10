// The line under the conversation: who is answering, with what, and under which permission mode.
// All three belong to the agent the work area is showing, and all three are read from its session
// log by the `chat` mod, which is the one that opens it — this draws what that mod publishes
// (`chat.meta`), so nothing is read twice. An empty conversation shows the line itself, under the
// agent's logo (`chat.empty`), and the footer stays blank then.

import { View } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, focused, theme, shared } from "herdr";
import { agentLine } from "./line.js";

const RUNNING = "chat.running";    // terminals running an agent that reports no status
const EMPTY = "chat.empty";        // terminals whose conversation the chat shows empty

// The bar matches the window's header rather than the theme's chrome (see work-header).
const BAR = {
  chrome: "#f1f2f4", foreground: "#0f172a", muted: "#475569", dim: "#64748b",
};
const skin = () => ({ ...theme(), ...BAR });

export default class WorkFooter extends View {
  /** The pane the work area is showing: the focused one, else this tab's first terminal. */
  pane() {
    const f = focused();
    const all = panes();
    return all.find((p) => p.pane === f?.pane) ?? all.find((p) => p.tab === f?.tab && p.terminal) ?? null;
  }

  isAgent(p) {
    if (!p?.terminal) return false;
    if (p.app || p.program?.agent) return true;
    return (shared(RUNNING) ?? []).includes(p.terminal);
  }

  render() {
    const t = skin();
    const p = this.pane();
    const empty = (shared(EMPTY) ?? []).includes(p?.terminal) && shared("chat.mode") !== "term";
    const row = this.isAgent(p) && !empty ? agentLine(t, p, "#e2e5ea") : null;
    return h_flex().size_full().px(14).gap(8).items_center().justify_end()
      .bg(t.chrome).border_t(1).border_color(t.border).text_size(12.8)
      .when(Boolean(row), (el) => el.child(row));
  }
}
