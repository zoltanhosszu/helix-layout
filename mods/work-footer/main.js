// The line under the conversation: the model answering, and under which permission mode.
// All three belong to the agent the work area is showing, and all three are read from its session
// log by the `chat` mod, which is the one that opens it — this draws what that mod publishes
// (`chat.meta`), so nothing is read twice. An empty conversation shows the line itself, under the
// agent's logo (`chat.empty`), and the footer stays blank then.

import { View } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, focused, theme, shared, layout } from "herdr";
import { agentLine } from "./line.js";

const RUNNING = "chat.running";    // terminals running an agent that reports no status
const EMPTY = "chat.empty";        // terminals whose conversation the chat shows empty
const INSET = "chat.inset";        // how far in from the chat's right edge its reply box ends

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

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
    // Under the chat, the line sits on the conversation's own background and ends where the reply
    // box above it does: the chat says how far in that is, and an open side panel (this bar runs
    // under it too) adds its width.
    const chat = shared("chat.mode") !== "term";
    const panel = find(layout(), "panel");
    const right = chat && shared(INSET) != null
      ? shared(INSET) + (panel && !panel.hidden ? panel.size?.px ?? 0 : 0) : 14;
    // The conversation's white continues here and turns the bottom-left corner the way the chat
    // turns the top-left one, on the sidebar panel's colour the block wears (layouts/Helix.json).
    return h_flex().size_full().pl(14).pr(right).gap(8).items_center().justify_end()
      .bg(theme().background).rounded_bl(12).text_size(12.8)
      .when(Boolean(row), (el) => el.child(row));
  }
}
