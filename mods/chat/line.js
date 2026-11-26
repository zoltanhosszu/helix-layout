// The agent's line — which model is answering, and under which permission mode — as the footer
// draws it, and as an empty conversation draws it under the agent's logo instead (chat mod).
// The same file is in both mods — one cannot import from the other's folder — so a change to
// either goes into the other too.

import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Popover } from "gpui-base";
import { shared, openOverlay } from "herdr";

const META = "chat.meta";          // terminal → { model, effort, mode }, from the chat mod
const PROGRAMS = "chat.programs";  // terminal → the program found running there, same source

// What an agent is called, by the program behind it. Herdr names the reporting ones; for one
// started by hand the spaces list says which program it found.
const CALLED = {
  "claude-code": "Claude", claude: "Claude", codex: "Codex", aider: "Aider",
  goose: "Goose", amp: "Amp", pi: "Pi", "cursor-agent": "Cursor",
};
// The logo for one, from the app's icons, when the program brings none of its own.
const ICON_FOR = { "claude-code": "claude", claude: "claude", codex: "codex", amp: "amp", cursor: "cursor",
  "cursor-agent": "cursor", pi: "pi", opencode: "opencode" };
const EFFORT_ROWS = 5;
// Claude Code runs in one of two context windows and its log names neither, so the biggest the
// conversation has ever been says which: past the small one, it is in the large one.
const SMALL = 200000, LARGE = 1000000;
const short = (n) => (n >= 1000000 ? `${(n / 1000000).toFixed(n % 1000000 ? 1 : 0)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));   // low … max, as footer-pick lists them
const titled = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : "");

/** "claude-opus-5" → "Opus 5"; "claude-sonnet-4-5-20250929" → "Sonnet 4.5". */
export function modelName(id) {
  const s = String(id ?? "").replace(/^claude-/, "").replace(/-\d{8}$/, "");
  const m = /^(opus|sonnet|haiku|fable)-(\d+(?:-\d+)?)/.exec(s);
  // Codex's: "gpt-5.6-sol" → "GPT-5.6 Sol".
  const gpt = /^gpt-([\d.]+)(?:-(.+))?$/.exec(s);
  if (gpt) return [`GPT-${gpt[1]}`, ...(gpt[2] ?? "").split("-").filter(Boolean).map(titled)].join(" ");
  return m ? `${titled(m[1])} ${m[2].replace("-", ".")}` : s.replace(/-/g, " ");
}

/** "medium" → "Medium", "xhigh" → "Extra high". */
export function effortName(effort) {
  const s = String(effort ?? "");
  return s === "xhigh" ? "Extra high" : titled(s);
}

/** "acceptEdits" → "Accept edits", "auto" → "Auto". */
export function modeName(mode) {
  const s = String(mode ?? "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  return s === "default" ? "Ask" : titled(s);
}

// Logos given for the layout, ahead of anything else: mods/chat/logos.
// Each is one colour, so it is drawn as a vector in that colour (svg) — an image of an SVG is
// rasterized at the file's own small size and goes blurry when drawn bigger.
const LOGOS = {
  "claude-code": ["claude", "#d97757"], claude: ["claude", "#d97757"], codex: ["codex", "#111111"],
  cursor: ["cursor", "#26251e"], "cursor-agent": ["cursor", "#26251e"],
};

/** The agent's logo at a size, or null. */
export function agentLogo(p, t, size) {
  const given = LOGOS[p?.app ?? ""] ?? LOGOS[(shared(PROGRAMS) ?? {})[p?.terminal ?? ""] ?? ""];
  if (given) return svg(`mods/chat/logos/${given[0]}.svg`).size(size).flex_none().text_color(given[1]);
  const own = p?.program?.icon;
  if (own) return p.program.tint ? svg(own).size(size).flex_none().text_color(t.foreground) : image(own).w(size).h(size).flex_none();
  const name = ICON_FOR[p?.app ?? ""] ?? ICON_FOR[(shared(PROGRAMS) ?? {})[p?.terminal ?? ""] ?? ""];
  return name ? svg(`icons/${name}.svg`).size(size).flex_none().text_color(t.foreground) : null;
}

/** A part of the line that opens the switch for it (footer-pick), at the pointer. */
function picker(t, part, p, hover) {
  const rows = 4;   // four models, four modes
  const extra = part.pick === "model" ? 9 + 21 + EFFORT_ROWS * 29 : 0;   // the effort list under the models
  return div().id(`foot-${part.pick}`).px(8).h(28).flex().items_center().rounded(6).text_size(14)
    .cursor_pointer().hover((st) => st.bg(hover))
    .tooltip(part.pick === "model" ? "Switch model" : "Switch permission mode")
    .on_click(() => openOverlay({ mod: "footer-pick", kind: "popup", width: 200, height: 44 + rows * 29 + 24 + extra,
      at: "pointer", props: { kind: part.pick, terminal: p.terminal, current: part.current,
        currentMode: part.pick === "mode" ? part.current : undefined, effort: part.effort } }))
    .child(part.text);
}

/** The line for a pane's agent, or null when there is nothing to say. */
export function agentLine(t, p, hover) {
  const meta = (shared(META) ?? {})[p?.terminal ?? ""] ?? {};
  const kind = CALLED[p?.app ?? ""] ?? CALLED[(shared(PROGRAMS) ?? {})[p?.terminal ?? ""] ?? ""]
    ?? titled(String(p?.app ?? "").replace(/-code$/, ""));
  // The effort the model answers with goes after its name: "Opus 5.5 Medium".
  const model = [modelName(meta.model), effortName(meta.effort)].filter(Boolean).join(" ");
  const mode = modeName(meta.mode);
  // The model and the mode of a Claude Code agent open a menu that switches them; while it is
  // asking you something, a keystroke would answer that instead, so they stay plain text then.
  const switchable = kind === "Claude" && p?.status !== "blocked";
  // The agent's own name ("Claude") is left out: the logo beside the conversation already says it.
  const parts = [
    model && { text: model, pick: "model", current: modelName(meta.model), effort: meta.effort },
    mode && { text: mode, pick: "mode", current: meta.mode },
  ].filter(Boolean);
  const pie = usage(t, p, meta, hover);
  if (!parts.length && !pie) return null;
  const row = h_flex().gap(4).items_center().text_color(t.foreground);
  for (const part of parts) row.child(switchable && part.pick ? picker(t, part, p, hover) : div().px(8).text_size(14).child(part.text));
  return pie ? row.child(pie) : row;
}

/** How much of the context window is spent, as a small pie (a slice per twentieth, from
 *  mods/chat/pie) that opens the numbers when clicked. Null before the first answer. */
function usage(t, p, meta, hover) {
  const used = Number(meta.used) || 0;
  if (!used) return null;
  const limit = Number(meta.limit) || (Math.max(Number(meta.peak) || 0, used) > SMALL ? LARGE : SMALL);
  const part = Math.max(0, Math.min(1, used / limit));
  const tint = part >= 0.9 ? t.blocked : part >= 0.7 ? t.working : t.muted;
  const pct = Math.round(part * 100);
  const trigger = div().id("usage-pie").size(28).flex().items_center().justify_center().rounded(6)
    .cursor_pointer().hover((st) => st.bg(hover))
    .child(div().relative().size(16)
      .child(div().absolute().inset_0().rounded(8).border_1().border_color(`${tint}80`))
      .child(svg(`mods/chat/pie/${Math.round(part * 20) * 5}.svg`).absolute().inset_0().size(16).text_color(tint)));
  const row = (label, value) => h_flex().w_full().gap(16).justify_between()
    .child(div().text_color(t.muted).child(label))
    .child(div().font_medium().text_color(t.foreground).child(value));
  const card = v_flex().w(220).p(12).gap(6).rounded(10).border_1().border_color(t.border)
    .bg(t.popover).shadow_lg().text_size(13)
    .child(div().text_size(11.5).font_semibold().text_color(t.dim).child("CONTEXT WINDOW"))
    .child(h_flex().items_baseline().gap(6)
      .child(div().text_size(20).font_semibold().text_color(tint === t.muted ? t.foreground : tint).child(`${pct}%`))
      .child(div().text_color(t.muted).child("used")))
    .child(div().w_full().h(6).rounded(3).bg(`${t.dim}33`)
      .child(div().h_full().w(Math.max(2, Math.round(196 * part))).rounded(3).bg(tint)))
    .child(row("Used", `${short(used)} tokens`))
    .child(row("Left", `${short(Math.max(0, limit - used))} tokens`));
  return Popover.new(`usage-${p?.terminal ?? ""}`).anchor("bottom_right").trigger(trigger).content(card);
}
