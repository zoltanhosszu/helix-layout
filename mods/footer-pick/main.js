// The small menu the footer's model and permission mode open: pick one and it is done in the agent
// itself, the way a person would — "/model <id>" typed at its prompt, or Shift+Tab, Claude Code's
// own mode cycle (there is no command that sets a mode mid-session). The cycle's order is known, so
// the presses it takes are sent together and the screen is read once, to confirm; only when that
// misses is it walked a press at a time, which teaches the order this agent really has.
//
// Props: { kind: "model" | "mode", terminal, current, currentMode (the mode the footer last saw),
// effort (the model's, for the effort row under the models), overlay }.

import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, theme, hc, shared, setShared } from "herdr";

export const MODELS = [
  { id: "claude-opus-5-5", label: "Opus 5.5" },
  { id: "claude-sonnet-5-5", label: "Sonnet 5.5" },
  { id: "claude-haiku-5-5", label: "Haiku 5.5" },
  { id: "claude-fable-5-1", label: "Fable 5.1" },
];
// "/effort <level>", Claude Code's own: how long the model thinks before it answers.
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const EFFORT_LABEL = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };
export const MODES = [
  { id: "default", label: "Ask" },
  { id: "acceptEdits", label: "Accept edits" },
  { id: "plan", label: "Plan" },
  { id: "auto", label: "Auto" },
];
const PROMPT = "❯ ";
const CYCLE_MAX = 8;   // presses before giving up: the cycle has at most six stops
const STEP_MS = 120;   // between a press and reading what it did, on the slow walk
const SETTLE_MS = 180; // after the presses go together, before the one read that confirms them
// Claude Code's Shift+Tab order, until a walk round an agent's cycle shows another.
const CYCLE = "footer-pick.cycle";
const GUESS = ["default", "acceptEdits", "plan", "auto"];
const wait = (cx, ms) => new Promise((ok) => cx.timer.after(ms, ok));

// As the chat mod reads it: the line under the prompt box names the mode; none is the default.
function screenMode(lines) {
  const at = lines.map((l, i) => (l.startsWith(PROMPT) ? i : -1)).filter((i) => i >= 0).pop();
  if (at === undefined || at < 0) return null;
  const below = lines.slice(at + 1, at + 8).join("\n").toLowerCase();
  if (/auto mode on/.test(below)) return "auto";
  if (/plan mode on/.test(below)) return "plan";
  if (/accept edits on/.test(below)) return "acceptEdits";
  if (/bypass(?:ing)? permissions/.test(below)) return "bypassPermissions";
  return "default";
}

export default class FooterPick extends View {
  init(_props, cx) {
    this.busy = false;
    this.note = "";
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  done() { closeOverlay(props()?.overlay); }

  async modeNow(t) {
    const r = await hc(["read", t, "--json"]);
    return screenMode(String(JSON.parse(r.stdout || "{}").text ?? "").split("\n"));
  }

  /** Sets the effort, and leaves the menu up so the model can be picked too. */
  async effort(level, cx) {
    const p = props() ?? {};
    if (this.busy || !p.terminal) return;
    this.busy = true;
    this.note = "";
    cx.notify();
    try {
      const r = await hc(["send", p.terminal, `/effort ${level}`]);
      if (r.code !== 0) throw new Error((r.stderr ?? "").trim() || "The agent did not take it.");
      this.chosenEffort = level;
    } catch (e) {
      this.note = String(e?.message ?? e);
    } finally {
      this.busy = false;
      cx.notify();
    }
  }

  async pick(choice, cx) {
    const p = props() ?? {};
    if (this.busy || !p.terminal) return;
    this.busy = true;
    this.note = "";
    cx.notify();
    try {
      if (p.kind === "model") {
        const r = await hc(["send", p.terminal, `/model ${choice.id}`]);
        if (r.code !== 0) throw new Error((r.stderr ?? "").trim() || "The agent did not take it.");
        return this.done();
      }
      const start = p.currentMode ?? await this.modeNow(p.terminal);
      if (start === null) throw new Error("The agent is showing a dialog; answer it first.");
      if (start === choice.id) return this.done();
      // The quick way: every press at once, then one look.
      const cycle = shared(CYCLE) ?? GUESS;
      const from = cycle.indexOf(start), to = cycle.indexOf(choice.id);
      if (from >= 0 && to >= 0) {
        const n = (to - from + cycle.length) % cycle.length;
        await hc(["keys", p.terminal, ...Array(n).fill("shift+tab")]);
        await wait(cx, SETTLE_MS);
        if (await this.modeNow(p.terminal) === choice.id) return this.done();
      }
      // Missed, or a mode the order does not have: walk the cycle a press at a time from where the
      // agent is now, noting each stop. Coming round to the start again means the mode is not
      // offered (and the agent is back as it was); a full round is this agent's real order.
      const first = await this.modeNow(p.terminal);
      const seen = [first];
      let now = first;
      for (let i = 0; i < CYCLE_MAX && now !== choice.id; i++) {
        await hc(["keys", p.terminal, "shift+tab"]);
        await wait(cx, STEP_MS);
        now = await this.modeNow(p.terminal);
        if (now === first) {
          setShared(CYCLE, seen);
          break;
        }
        seen.push(now);
      }
      if (now !== choice.id) throw new Error(`${choice.label} is not offered here.`);
      // Reached without a full round: what was seen in order still fixes the stops it covered.
      if (seen.length > 1) {
        const known = cycle.filter((m) => !seen.includes(m));
        setShared(CYCLE, [...seen, ...known]);
      }
      this.done();
    } catch (e) {
      this.note = String(e?.message ?? e);
    } finally {
      this.busy = false;
      cx.notify();
    }
  }

  render(cx) {
    const t = theme();
    const p = props() ?? {};
    const list = p.kind === "model" ? MODELS : MODES;
    const row = (c) => h_flex().id(`pick-${c.id}`).h(28).px(9).gap(8).items_center().rounded(6)
      .cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => cx.spawn((cx) => this.pick(c, cx)))
      .child(div().w(12).flex_none().text_color(t.accent).child(c.id === p.current || c.label === p.current ? "✓" : ""))
      .child(div().flex_1().text_color(t.foreground).child(c.label));
    return v_flex().id("footer-pick").track_focus(this.handle).size_full().p(5).gap(1)
      .bg(t.popover).text_size(12.8)
      .child(div().px(9).pt(4).pb(4).text_size(11).text_color(t.dim)
        .child(this.busy ? "Switching…" : p.kind === "model" ? "Model" : "Permission mode"))
      .children(list.map(row))
      // Under the models, the effort they answer with, as a list of its own.
      .when(p.kind === "model", (el) => {
        const on = this.chosenEffort ?? p.effort;
        const level = (lv) => h_flex().id(`effort-${lv}`).h(28).px(9).gap(8).items_center().rounded(6)
          .cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => cx.spawn((cx) => this.effort(lv, cx)))
          .child(div().w(12).flex_none().text_color(t.accent).child(lv === on ? "✓" : ""))
          .child(div().flex_1().text_color(t.foreground).child(EFFORT_LABEL[lv]));
        return el.child(div().h(1).mx(4).my(4).bg(t.border))
          .child(div().px(9).pt(2).pb(4).text_size(11).text_color(t.dim).child("Effort"))
          .children(EFFORTS.map(level));
      })
      .when(Boolean(this.note), (el) => el.child(div().px(9).pt(4).text_size(11.5).text_color(t.blocked).child(this.note)));
  }
}
