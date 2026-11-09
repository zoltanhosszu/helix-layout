// The line under the conversation: who is answering, with what, under which permission mode, and
// how much of its context window is spent. All four belong to the agent the work area is showing,
// and all four are read from its session log by the `chat` mod, which is the one that opens it —
// this draws what that mod publishes (`chat.meta`), so nothing is read twice.

import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, focused, theme, shared, openOverlay } from "herdr";

const META = "chat.meta";          // terminal → { model, mode, used, limit }, from the chat mod
const RUNNING = "chat.running";    // terminals running an agent that reports no status
const PROGRAMS = "chat.programs";  // terminal → the program found running there, same source
// Claude Code runs in one of two context windows and a log names neither, so the biggest the
// conversation has ever been says which: a session that has held more than the small one is in
// the large one. Until it passes that mark the small one is the safe guess.
const SMALL = 200000, LARGE = 1000000;

// The bar matches the window's header rather than the theme's chrome (see work-header).
const BAR = {
  chrome: "#f1f2f4", foreground: "#0f172a", muted: "#475569", dim: "#64748b",
};
const skin = () => ({ ...theme(), ...BAR });

// What an agent is called, by the program behind it. Herdr names the reporting ones; for one
// started by hand the spaces list says which program it found.
const CALLED = {
  "claude-code": "Claude", claude: "Claude", codex: "Codex", aider: "Aider",
  goose: "Goose", amp: "Amp", pi: "Pi", "cursor-agent": "Cursor",
};
const titled = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : "");

/** "claude-opus-5" → "Opus 5"; "claude-sonnet-4-5-20250929" → "Sonnet 4.5". */
export function modelName(id) {
  const s = String(id ?? "").replace(/^claude-/, "").replace(/-\d{8}$/, "");
  const m = /^(opus|sonnet|haiku|fable)-(\d+(?:-\d+)?)/.exec(s);
  return m ? `${titled(m[1])} ${m[2].replace("-", ".")}` : s.replace(/-/g, " ");
}

/** "acceptEdits" → "Accept edits", "auto" → "Auto". */
export function modeName(mode) {
  const s = String(mode ?? "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return s === "default" ? "Ask" : titled(s);
}

const short = (n) => (n >= 1000000 ? `${(n / 1000000).toFixed(n % 1000000 ? 1 : 0)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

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

  /** The spent part of the context window, as a ring: a circle for the whole of it and an arc
   *  over it for what is gone. The arc is an icon per twentieth, so it costs no drawing of its
   *  own and takes the theme's color like any other. */
  ring(t, used, limit) {
    const part = Math.max(0, Math.min(1, used / limit));
    const step = Math.round(part * 20) * 5;
    const tint = part >= 0.9 ? t.blocked : part >= 0.7 ? t.working : t.muted;
    return div().id("ctx").relative().size(14).flex_none()
      .tooltip(`${short(used)} of ${short(limit)} tokens used`)
      .child(div().absolute().inset_0().rounded(7).border_1().border_color(`${t.dim}59`))
      .child(svg(`mods/work-footer/ring-${step}.svg`).absolute().inset_0().size(14).text_color(tint));
  }

  /** A part of the line that opens the switch for it, just above the footer. */
  picker(t, part, p) {
    const rows = 4;   // four models, four modes
    return div().id(`foot-${part.pick}`).px(6).h(22).flex().items_center().rounded(5)
      .cursor_pointer().hover((st) => st.bg("#e2e5ea"))
      .tooltip(part.pick === "model" ? "Switch model" : "Switch permission mode")
      .on_click(() => openOverlay({ mod: "footer-pick", kind: "popup", width: 190, height: 44 + rows * 29 + 24,
        at: "pointer", props: { kind: part.pick, terminal: p.terminal, current: part.current,
          currentMode: part.pick === "mode" ? part.current : undefined } }))
      .child(part.text);
  }

  render() {
    const t = skin();
    const p = this.pane();
    const meta = (shared(META) ?? {})[p?.terminal ?? ""] ?? {};
    const kind = CALLED[p?.app ?? ""] ?? CALLED[(shared(PROGRAMS) ?? {})[p?.terminal ?? ""] ?? ""]
      ?? titled(String(p?.app ?? "").replace(/-code$/, ""));
    const model = modelName(meta.model);
    const mode = modeName(meta.mode);
    const used = Number(meta.used) || 0;
    const limit = Math.max(Number(meta.peak) || 0, used) > SMALL ? LARGE : SMALL;
    // A dot between the parts, and only between the ones that are there. The model and the mode
    // of a Claude Code agent open a menu that switches them (footer-pick); while it is asking
    // you something, a keystroke would answer that instead, so they stay plain text then.
    const switchable = kind === "Claude" && p?.status !== "blocked";
    const parts = [
      kind && { text: kind },
      model && { text: model, pick: "model", current: model },
      mode && { text: mode, pick: "mode", current: meta.mode },
    ].filter(Boolean);
    const row = h_flex().gap(4).items_center().text_color(t.foreground);
    parts.forEach((part, i) => {
      if (i) row.child(div().px(2).text_color(t.dim).child("·"));
      row.child(switchable && part.pick ? this.picker(t, part, p) : div().px(6).child(part.text));
    });
    return h_flex().size_full().px(14).gap(8).items_center().justify_end()
      .bg(t.chrome).border_t(1).border_color(t.border).text_size(12.8)
      .when(this.isAgent(p) && parts.length > 0, (el) => el.child(row))
      .when(this.isAgent(p) && used > 0, (el) => el.child(this.ring(t, used, limit)));
  }
}
