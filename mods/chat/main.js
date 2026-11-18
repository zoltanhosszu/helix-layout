// A reading view for the agent in this tab: its conversation as a chat, in place of the terminal.
//
// The layout puts this mod and the terminals in one stack (STACK, with the children CHAT and
// TERM below), so the segmented control in the header is a `layout.select` between the two. The
// same control sits in every `pane-chat` pane header, which is what switches back.
//
// What it shows comes from Claude Code's session log (log.js), never from the terminal's screen:
// the screen is wrapped to the pane and scrolled away, the log is the whole conversation.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Textarea, TextareaState, Scrollbar, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { panes, focused, theme, run, layout, hc, exec, home, appHome, settings, props, shared, setShared, nextCommand, notify, window as win } from "herdr";
import { Log, findServer, machineOf } from "./log.js";
import { Commands } from "./commands.js";
import { column, rowHeight, rowView, scale, body, box, SCREEN } from "./ui.js";
import { agentLine, agentLogo } from "./line.js";

const STACK = "main", CHAT = "main-chat", TERM = "main-term";
const MODE = "chat.mode";           // "chat" | "term": the half the person last asked for
const FOCUS = "chat.focus";         // when the reply box was last asked for (⌘L, mods/work-header)
const DRAFTS = "chat.drafts";       // what is typed and not sent, per agent, kept across restarts
const SETTLE_MS = 1200;             // typing settles this long before a draft is written away
const SERVER_MS = 60000;            // between asking a dev server whether it is still answering
const SERVERS = "chat.servers";     // folder → its dev server, kept once seen and while it answers
const META = "chat.meta";           // terminal → what the footer says: model, mode, tokens spent
const PR_MS = 60000;                // between asking GitHub about the branch's pull request
const PR_TINT = { OPEN: "working", MERGED: "accent", CLOSED: "blocked", DRAFT: "dim" };
const HINT_MS = 2500;               // how often the agent's own prompt line is read
// Claude Code's prompt marker. What it has typed or suggested follows a non-breaking space; a
// message already sent is echoed in the scrollback after an ordinary one, which is how the live
// line is told from the history.
const PROMPT = "\u276f\u00a0";
const EMPTY = "chat.empty";
const SEEN = "chat.seen";
const CMD_HELD = "chat.cmd";        // ⌘ held while typing in the reply box, for the sidebar's ⌘1–9 keys
const AGENT_LOGO = { "claude-code": ["claude", "#d97757"], claude: ["claude", "#d97757"], codex: ["codex", null],
  cursor: ["cursor", null], "cursor-agent": ["cursor", null] };           // agents whose finished turn has been read here, kept by the spaces list
const ASK_KEYS = "ChatAsk";   // key context of the reply box while a question is up and it is empty   // terminals shown empty here, whose footer line moves into the view
const RULE = /^[\u2500\u2501\u2550_-]{8,}$/;
// A question the agent is waiting on: "❯ 1. Yes" / "  2. No", under the line that asks it. Only
// read as a question when the agent is actually waiting — a numbered list in an answer looks the
// same — which is what the status and the dialog's own footer say.
const OPTION = /^\s*[\u276f>]?\s*(\d+)[.)]\s+(.+?)\s*$/;
const WAITING = /esc to cancel|to amend|enter to confirm|esc to interrupt the/i;
// A box's side is drawn with │. A plain | is left alone: in a shell command it is a pipe.
const unbox = (l) => String(l).replace(/^[\s\u2502]+/, "").replace(/[\s\u2502]+$/, "");

// A question the agent put to you (AskUserQuestion): a tab line of headers ("☐ Overlap"), the
// question, then numbered options, each with its description indented under it, and last "Type
// something." and, under a rule, "Chat about this". Its footer says "Enter to select". Options
// that come with a drawing have it boxed (┌ … └) to the right of the list, from the first
// option's line down — the highlighted option's, the one ❯ points at.
const CHOICE_FOOT = /enter to select/i;
const CHOICE_TABS = /^\s*[\u2190\u2192]?\s*[\u2610\u2612\u2611\u2714\u2713]/;
const TYPED = /^type something\.?$/i;
const CHAT_ABOUT = /^chat about this$/i;

/** A question of the agent's own with its choices, or null. */
function readChoice(lines) {
  const tail = lines.slice(-60);
  let foot = -1;
  for (let i = tail.length - 1; i >= Math.max(0, tail.length - 4); i--) if (CHOICE_FOOT.test(tail[i])) { foot = i; break; }
  if (foot < 0) return null;
  let tabs = -1;
  for (let i = foot - 1; i >= 0; i--) if (CHOICE_TABS.test(tail[i])) { tabs = i; break; }
  if (tabs < 0) return null;
  // The header of the question being asked; with several, the others are tabs beside it.
  const title = unbox(tail[tabs]).replace(/^[\u2190\s]+|[\u2192\s]+$/g, "").split(/\s{2,}/)
    .map((h) => h.replace(/^[\u2610\u2612\u2611\u2714\u2713]\s*/, "")).filter((h) => !/^submit$/i.test(h))[0] ?? "";
  // Where the drawing's box starts, past a gap after the first option: everything from there
  // right is the drawing, and left of it the list, on each line from the first option down.
  let first = -1, col = -1;
  for (let i = tabs + 1; i < foot; i++) if (OPTION.test(unbox(tail[i]))) { first = i; break; }
  for (let i = Math.max(first, 0); first >= 0 && i < foot && col < 0; i++) {
    const m = /\s{2,}\u250c/.exec(tail[i]);
    if (m) col = m.index + m[0].length - 1;
  }
  const preview = col < 0 ? null : drawing(tail.slice(first, foot).map((l) => l.slice(col)));
  const asked = [], options = [];
  let typed = 0;
  for (let i = tabs + 1; i < foot; i++) {
    const l = unbox(col >= 0 && i >= first ? tail[i].slice(0, col) : tail[i]);
    if (RULE.test(l.trim())) continue;
    const m = OPTION.exec(l);
    if (m) {
      const label = m[2].replace(/^\[[ x\u2714\u2713]?\]\s*/i, "").trim();
      const on = /^\s*[\u276f>]/.test(tail[i]);
      if (TYPED.test(label)) { typed = Number(m[1]); continue; }
      if (CHAT_ABOUT.test(label)) continue;
      options.push({ n: Number(m[1]), label, desc: "", on });
    } else if (l.trim() && !CHAT_ABOUT.test(l.trim())) {
      // Beside a drawing the list has no descriptions: what runs on is the label, wrapped.
      const o = options[options.length - 1];
      if (o && col >= 0) o.label = `${o.label} ${l.trim()}`;
      else if (o) o.desc = `${o.desc} ${l.trim()}`.trim();
      else asked.push(l.trim());
    }
  }
  if (!options.length) return null;
  return { question: asked.join(" "), options, title, note: "", screenCmd: "", choice: true, typed, preview };
}

/** The lines inside a drawing's box (┌ │…│ └), without the box. */
function drawing(right) {
  const top = right.findIndex((l) => l.trimStart().startsWith("\u250c"));
  if (top < 0) return null;
  const out = [];
  for (let i = top + 1; i < right.length; i++) {
    const l = right[i].trimEnd();
    if (l.trimStart().startsWith("\u2514")) break;
    const a = l.indexOf("\u2502"), b = l.lastIndexOf("\u2502");
    out.push(a >= 0 && b > a ? l.slice(a + 1, b).replace(/^ /, "").trimEnd() : l.trim());
  }
  while (out.length && !out[out.length - 1]) out.pop();
  return out;
}

/** The question at the end of a screen, or null. */
export function readAsk(lines, blocked) {
  const choice = readChoice(lines);
  if (choice) return choice;
  const tail = lines.slice(-14);
  if (!blocked && !WAITING.test(tail.join("\n"))) return null;
  let end = -1;
  for (let i = tail.length - 1; i >= 0; i--) if (OPTION.test(unbox(tail[i]))) { end = i; break; }
  if (end < 0) return null;
  let start = end;
  while (start > 0 && OPTION.test(unbox(tail[start - 1]))) start--;
  const options = [];
  for (let i = start; i <= end; i++) {
    const m = OPTION.exec(unbox(tail[i]));
    if (m) options.push({ n: Number(m[1]), label: m[2].trim(), on: /[\u276f>]/.test(tail[i]) });
  }
  if (options.length < 2) return null;
  const clean = (l) => unbox(l).replace(/^[\s\u2500\u256d\u2570\u2574-]+|[\s\u2500\u256e\u256f-]+$/g, "").trim();
  let question = "", asked = -1;
  for (let i = start - 1; i >= 0 && i > start - 5; i--) {
    if (clean(tail[i])) { question = clean(tail[i]); asked = i; break; }
  }
  return { question, options, ...askContext(lines, lines.length - tail.length + asked) };
}

// What the question is about. Above "Do you want to proceed?" Claude Code draws the request, up to
// the rule that opens the prompt: the tool ("Bash command"), the description, then — between dashed
// rules (╌) — the command in a │ gutter, and under it a note on why it is asking ("Reads outside the
// working directories are blocked…"). The command is not taken from here: the screen wraps it at its
// width, and the session log holds it whole (see pending). Only what the log lacks is read off the
// screen — the tool's title and the note — plus the command as a fallback for when the log has none.
const EDGE = /^\s*(?:[\u2500\u2501\u2550_]{8,}|[\u256d\u2570\u250c\u2514].*)\s*$/;
const DASHED = /^\s*[\u254c\u254d\u2504\u2505\u2508\u2509-]{8,}\s*$/;
const CONTEXT_LINES = 30;
// The permission mode, from the line under the prompt box: "⏵⏵ auto mode on", "⏸ plan mode on",
// "⏵⏵ accept edits on"; nothing there is the default. Null when the prompt box is not on screen (a
// dialog over it), so that what the log says stands.
export function screenMode(lines) {
  const at = lines.map((l, i) => (l.startsWith(PROMPT) ? i : -1)).filter((i) => i >= 0).pop();
  if (at === undefined || at < 0) return null;
  const below = lines.slice(at + 1, at + 8).join("\n").toLowerCase();
  if (/auto mode on/.test(below)) return "auto";
  if (/plan mode on/.test(below)) return "plan";
  if (/accept edits on/.test(below)) return "acceptEdits";
  if (/bypass(?:ing)? permissions/.test(below)) return "bypassPermissions";
  return "default";
}

// The model as Claude Code's banner names it at the top of a session — "Opus 5.5 with medium
// effort · Claude Team" — for a conversation whose log has not named one yet. The banner scrolls
// away, so this is only a stand-in until the first reply says it. Null when it is not on screen.
const BANNER = /\b(Opus|Sonnet|Haiku|Fable) (\d+(?:\.\d+)?)(?: \([^)]*\))?(?: with (\w+) effort)?/;
export function screenModel(lines) {
  for (const l of lines.slice(0, 6)) {
    const m = BANNER.exec(l);
    if (m) return { model: `claude-${m[1].toLowerCase()}-${m[2].replace(".", "-")}`, ...(m[3] ? { effort: m[3].toLowerCase() } : {}) };
  }
  return null;
}

// A long command shows its first lines until asked for all of it: a heredoc can run to hundreds.
// A font by name: the generic "monospace" is not resolved here and falls back to the UI font.
const MONO = "Menlo";
const CODE_LINES = 8, CODE_CHARS = 700;
function clip(code, open) {
  const lines = String(code).split("\n");
  const long = lines.length > CODE_LINES || code.length > CODE_CHARS;
  if (!long) return { text: code, more: "" };
  const more = lines.length > CODE_LINES ? `${lines.length - CODE_LINES} lines` : `${code.length - CODE_CHARS} characters`;
  if (open) return { text: code, more };
  return { text: lines.slice(0, CODE_LINES).join("\n").slice(0, CODE_CHARS).replace(/\s*$/, " …"), more };
}
const prose = (ls) => ls.map((l) => unbox(l).trim()).filter(Boolean).join(" ");

function askContext(lines, asked) {
  const none = { title: "", note: "", screenCmd: "" };
  if (asked < 1) return none;
  const block = [];
  for (let i = asked - 1; i >= 0 && i >= asked - CONTEXT_LINES; i--) {
    if (EDGE.test(lines[i]) || lines[i].startsWith(PROMPT)) break;
    block.unshift(lines[i]);
  }
  // Sections between dashed rules: [title and description, command, note].
  const parts = [[]];
  for (const l of block) DASHED.test(l) ? parts.push([]) : parts[parts.length - 1].push(l);
  const head = parts[0].map((l) => unbox(l).trim()).filter(Boolean);
  if (!head.length) return none;
  // A wrapped command line breaks at a space, so joining the pieces with one restores it closely
  // enough for a fallback.
  return { title: head[0], note: parts.length > 2 ? prose(parts.slice(2).flat()) : "",
    screenCmd: parts.length > 1 ? prose(parts[1]) : head.slice(1).join("\n") };
}

// What the prompt shows when it holds nothing of its own.
const NOT_A_HINT = [/^press up to edit/i, /^try "/i, /^ask /i, /^\/ for commands/i];
const RESTORES = 8;                 // how often to put the chat back before leaving the stack alone
const POLL_MS = 1500;    // while the chat is the shown half
const SWITCH_MS = 50;    // how soon a tab switch is noticed
const CARET_MS = 40;     // how soon a chip the caret comes up against turns back into text
const WARM_MS = 3000;    // between background reads of another waiting agent's question
const IDLE_MS = 15000;   // while the terminal is
const MODE_MS = 120;     // how often the shown half is checked (no redraw unless it acts): the app
                         // reveals the focused terminal again within a frame or two of the switch,
                         // so the keyboard has to be taken quickly or the two visibly fight
const FOREGROUND_MS = 10000;  // how long "this terminal is running claude" is taken on trust

// Shown with a spinner while the agent works, in place of the reply it is writing.
const BUSY_WORDS = ["Noodling", "Percolating", "Pondering", "Tinkering", "Puzzling", "Brewing", "Mulling", "Whirring"];
const CODE_INK = { light: "#c2410c", dark: "#fb923c" };   // `code` in the reply box
const SLASH_INK = { light: "#2563eb", dark: "#60a5fa" };  // a /command in the reply box
const SLASH_KEYS = "ChatSlash";   // key context of the reply box while commands are offered
const SLASH_WORD = /(?:^|\s)\/([\w.:-]*)$/;   // a /command being typed: the last word, at the start or after a space

/** `now` is `was` with one line break put in — the box's own doing when Enter was pressed. */
function insertedNewline(now, was) {
  if (typeof was !== "string" || now.length !== was.length + 1) return false;
  for (let i = 0; i < now.length; i++) {
    if (now[i] === "\n" && now.slice(0, i) + now.slice(i + 1) === was) return true;
  }
  return false;
}
// The conversation is a white sheet with its top-left corner rounded like the sidebar's panel
// beside it. A layout block can only round all four corners, so the block wears the sidebar
// panel's colour (layouts/Helix.json) and this draws the sheet on it, rounded on that one corner.
const PANE = { radius: 12 };
const EDGE_LINE = "#ffffff26";    // 15% white, as the sidebar panel's outline it continues
const PANEL = "#ffffff12";        // the sidebar panel's colour: 7% white over the window's frosted navy
const SHEET = { light: "#fcfdfe", dark: "#11141c" };   // the conversation's own background, not the theme's

const folder = (cwd) => {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
};

export default class Chat extends View {
  init(_props, cx) {
    this.logs = new Map();     // terminal address → Log
    this.fg = new Map();       // terminal address → { at, claude }: what it is running, asked of hc
    this.open = new Set();     // rows unfolded by a click
    this.width = 900;
    this.follow = true;        // stay at the newest message
    this.busy = false;
    this.lastPoll = 0;
    this.sending = false;
    this.note = null;
    this.scroll = VirtualListScrollHandle.new();
    this.restores = 0;
    this.last = this.prev = "";
    // Kept in shared state rather than in memory: a reload of this mod (or of the app) must not
    // lose what someone was in the middle of writing.
    this.drafts = new Map(Object.entries(shared(DRAFTS) ?? {}));
    this.files = [];           // images pasted into this message, waiting to go with it
    this.pasted = new Set();   // the names of those kept in data/chat, which a message can show

    this.asks = new Map();     // terminal -> { at, ask }: the question last read on its screen
    this.input = TextareaState.new({ placeholder: "", rows: 1 });
    this.input.set_auto_grow(1, 8);
    this.input.on("change", (_e, cx) => {
      this.prev = this.last;
      this.last = this.input.value();
      // With a question up and the box empty, a digit answers it, as in the terminal: the key
      // picks that option instead of being typed. Anything else is a reply as usual.
      const pick = this.pickKey(this.prev, this.last);
      if (pick) {
        this.input.set_value("");
        this.last = "";
        cx.spawn((cx) => this.answer(pick, cx));
        return;
      }
      this.typedAt = Date.now();
      if (this.note) this.note = null;   // typing again puts the last failure behind us
      this.markCode();
      this.markSlash();
      // A new name being typed after "/" starts the offer from its top, and fetches the list.
      const q = SLASH_WORD.exec(this.last)?.[1];
      if (q !== undefined && q !== this.slashQ) { this.slashQ = q; this.slashOn = 0; this.commandsOf(cx); }
      cx.notify();
    });
    // Enter sends. Shift+Enter is the box's own new line: it reports the submit but handles the
    // key. Alt+Enter cannot be told apart here — the submit reports shift and nothing else, and
    // neither the modifier change nor the chord reached this mod — so a key bound to
    // "chat:newline" is the way to put a line break in with something other than Shift.
    this.input.on("submit", (e, cx) => {
      if (e?.shift) return;
      // Enter on an offered command that isn't typed out yet takes it, as in the terminal.
      const menu = this.slashMenu(this.pending());
      const pick = menu?.list[menu.on];
      if (pick && !this.pending().endsWith(`/${pick.name}`)) { this.takeSlash(pick.name, this.pending()); cx.notify(); return; }
      // Enter on an empty box takes the highlighted option, as Enter does in the terminal.
      const ask = this.currentAsk();
      const chosen = ask && !this.input.value().trim() ? ask.options.find((o) => o.on) : null;
      if (chosen) { cx.spawn((cx) => this.answer(chosen.n, cx)); return; }
      cx.spawn((cx) => this.send(cx));
    });
    // A paste the box could not take as text is an image (or a file): it goes to the message.
    this.input.on("paste_other", (_e, cx) => cx.spawn((cx) => this.pasteImage(cx)));
    // Leaving the box lets go of ⌘ as far as the sidebar knows (its key-up is not heard elsewhere),
    // unless the box has the keyboard back a moment later: ⌘1–9 switches tabs, the chat hands the
    // keyboard back to the box, and ⌘ is still down with no new event to say so.
    this.input.on("focus", () => { this.inputFocused = true; });
    this.input.on("blur", (_e, cx) => {
      this.inputFocused = false;
      cx?.timer?.after(1500, () => { if (!this.inputFocused) this.holdCmd(false); });
    });
    // Bound on the box itself ("Input"), under the context the composer sets while a question is
    // up: bound later than the box's own arrows, at the same depth, these win.
    cx.bind_keys([
      { keystroke: "up", action: "chat:ask-up", context: `${ASK_KEYS} > Input` },
      { keystroke: "down", action: "chat:ask-down", context: `${ASK_KEYS} > Input` },
      { keystroke: "up", action: "chat:slash-up", context: `${SLASH_KEYS} > Input` },
      { keystroke: "down", action: "chat:slash-down", context: `${SLASH_KEYS} > Input` },
      { keystroke: "tab", action: "chat:slash-take", context: `${SLASH_KEYS} > Input` },
      { keystroke: "escape", action: "chat:slash-shut", context: `${SLASH_KEYS} > Input` },
    ]);
    this.commands = new Commands();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("ls", [`${appHome()}/data/chat`]);
        for (const n of (r.stdout ?? "").split("\n")) if (n.trim()) this.pasted.add(n.trim());
        cx.notify();
      } catch { /* none kept yet */ }
    });

    // A key can drive the same switch, but a command only reaches a shown copy: "chat:toggle" while
    // the chat is up, "pane-chat:chat" (in the pane header) while the terminal is.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "accept") { this.accept(); }
        else if (c === "clear") { this.restore("", []); this.drafts.delete(this.showing); this.saveDrafts(); }
        else if (c === "newline") { this.newline(); }
        else if (c === "toggle") this.pick(this.stackChild() === CHAT ? TERM : CHAT);
        else if (c === "chat") this.pick(CHAT);
        else if (c === "terminal") this.pick(TERM);
        cx.notify();
      }
    });
    cx.timer.every(MODE_MS, (cx) => this.watchMode(cx));
    this.focusAsked = shared(FOCUS);
    cx.timer.every(CARET_MS, (cx) => {
      // Asked for from anywhere: taken once the chat is the shown half (a tab with no agent shows
      // its terminal instead, and keeps the keyboard there).
      const ask = shared(FOCUS);
      if (ask !== this.focusAsked && !this.asPane() && this.stackChild() === CHAT) {
        this.focusAsked = ask;
        this.held = true;
        this.input.focus();
        cx.notify();
      }
      if (this.clickedAt != null) {
        // A chip clicked: the box put the caret at its edge, so it goes to the character clicked.
        const at = { start: this.clickedAt, end: this.clickedAt };
        this.clickedAt = null;
        this.openChip(at);
        try { this.input.set_selected_range(at); } catch { /* gone */ }
        cx.notify();
        return;
      }
      if (this.inputFocused && (this.openChip() || this.markCode() || this.markSlash())) cx.notify();
    });
    // A tab switch is caught within a frame or so, not on the next poll.
    cx.timer.every(SWITCH_MS, (cx) => {
      if (this.tab() === this.polledTab) return;
      if (this.currentAsk()) cx.notify();
      cx.spawn(async (cx) => {
        try { await this.poll(cx); } catch (e) { this.bootErr = `poll: ${e?.message ?? e}`; cx.notify(); }
      });
    });
    cx.timer.every(WARM_MS, (cx) => cx.spawn((cx) => this.warmAsks(cx)));
    cx.timer.every(POLL_MS, (cx) => cx.spawn(async (cx) => {
      try { await this.poll(cx); } catch (e) { this.bootErr = `poll: ${e?.message ?? e}`; cx.notify(); }
    }));
    cx.spawn(async (cx) => {
      try { await this.poll(cx); } catch (e) { this.bootErr = `poll: ${e?.message ?? e}`; cx.notify(); }
    });
  }

  /** The tab this copy is about: its own, as a pane; the focused one, as the stack's half. */
  tab() {
    const mine = props()?.pane ? panes().find((p) => p.pane === props().pane) : null;
    return mine?.tab ?? focused()?.tab ?? null;
  }

  /** Herdr marks a pane as an agent when its program reports a status (OSC 7501). A claude started
   *  by hand in a shell reports none, so the pane looks like a plain terminal; `probe` asks
   *  herdr-core what each one is really running, and that answer counts too. */
  isAgent(p) {
    return Boolean(this.kindOf(p));
  }

  /** Whose log a pane's agent keeps: "claude", "codex", or null for anything the chat can't read. */
  kindOf(p) {
    if (p.app === "claude-code") return "claude";
    if (p.app === "codex") return "codex";
    if (p.app) return null;
    return this.fg.get(p.terminal)?.kind ?? null;
  }

  /** The agent this tab is about: the focused pane when it is one, else the tab's first. */
  agent() {
    const tab = this.tab();
    const here = panes().filter((p) => p.tab === tab && p.terminal && this.isAgent(p));
    const f = focused();
    return here.find((p) => p.pane === f?.pane) ?? here[0] ?? null;
  }

  /** Asks herdr-core what this tab's plain-looking terminals are running. One `hc get` per
   *  terminal, at most every FOREGROUND_MS, and only for the tab on screen. */
  async probe() {
    const tab = this.tab();
    const now = Date.now();
    for (const p of panes()) {
      if (p.tab !== tab || !p.terminal || p.app) continue;
      const seen = this.fg.get(p.terminal);
      if (seen && now - seen.at < FOREGROUND_MS) continue;
      this.fg.set(p.terminal, { at: now, kind: seen?.kind ?? null });
      let kind = null;
      try {
        const r = await hc(["get", p.terminal, "--json"]);
        const fg = JSON.parse(r.stdout || "{}").foreground ?? {};
        const argv0 = String((fg.argv ?? [])[0] ?? "").split("/").pop();
        // The npm codex is node running its script: "node …/codex/bin/codex.js".
        const script = /^(node|bun|deno)$/.test(argv0) ? String((fg.argv ?? [])[1] ?? "").split("/").pop() : "";
        kind = /claude/.test(String(fg.name ?? "")) || /^claude/.test(argv0) ? "claude"
          : /^codex/.test(String(fg.name ?? "")) || /^codex/.test(argv0) || /^codex(\.[cm]?js)?$/.test(script) ? "codex" : null;
      } catch { /* a terminal that went away, or core not answering: not an agent for now */ }
      this.fg.set(p.terminal, { at: Date.now(), kind });
    }
  }

  log(a) {
    let l = this.logs.get(a.terminal);
    const kind = this.kindOf(a) ?? "claude";
    if (!l || (a.cwd && l.cwd !== a.cwd) || l.kind !== kind) { l = new Log(a.terminal, a.cwd, kind); this.logs.set(a.terminal, l); }
    return l;
  }

  /** Which half the stack is showing, or null when this layout has no such stack. */
  stackChild() {
    let stack = null;
    const walk = (n) => {
      if (!n || typeof n !== "object") return;
      if (n.type === "stack" && (n.children ?? []).some((c) => c?.content?.mod === "chat")) stack = n;
      for (const c of n.children ?? []) walk(c);
    };
    walk(layout());
    return stack ? (stack.active ?? stack.children[0]?.id) : null;
  }

  /** Whether the side panel (Files, Changes, GitHub) is on screen. */
  panelShown() {
    let panel = null;
    const walk = (n) => {
      if (!n || typeof n !== "object") return;
      if (n.id === "panel") panel = n;
      for (const c of n.children ?? []) walk(c);
    };
    walk(layout());
    return Boolean(panel && !panel.hidden);
  }

  /** This copy is a pane of its own (`pane.split {mod: "chat"}`) rather than the stack's half. */
  asPane() { return Boolean(props()?.pane); }

  /** Hidden, the mod polls rarely rather than not at all. A pane is shown when its tab is. */
  shown() {
    if (this.asPane()) return true;
    const on = this.stackChild();
    return on === null || on === CHAT;
  }

  // The app keeps a focused terminal on screen: while one holds the keyboard it reveals the block
  // it is in, which takes the stack off the chat a moment after anything selects it. So showing the
  // chat means taking the keyboard — the box does that — and a reveal that happens first is undone
  // here, a few times in a row at most, so a layout that insists is left alone rather than fought
  // over. A tab with no agent has no conversation to show, and keeps the terminal it was given.
  watchMode(cx) {
    // Checked here rather than only on the poll, so moving between agents takes effect at once.
    this.showAgent(this.agent(), cx);
    this.keepDraft();
    this.keepEnd(cx);
    if (this.asPane()) return;   // a pane copy is beside the terminal, not instead of it
    const on = this.stackChild();
    if (on === null) return;
    if (on === CHAT) {
      this.restores = 0;
      // A tab with no agent has no conversation to show, so it shows its terminal. The half asked
      // for is not forgotten: coming back to an agent brings the chat back with it.
      const a = this.agent();
      if (!a) {
        const term = panes().find((p) => p.tab === this.tab() && p.terminal);
        run("layout.select", { stack: STACK, child: TERM });
        if (term) run("pane.focus", { pane: term.pane });
        this.held = false;
        return;
      }
      if (!this.held) { this.held = true; this.input.focus(); }
      // Showing or hiding a side panel moves the keyboard off the box, and nothing would put it
      // back until the half was toggled.
      const panel = this.panelShown();
      if (this.panelWas !== undefined && this.panelWas !== panel) this.input.focus();
      this.panelWas = panel;
      return;
    }
    this.held = false;
    if ((shared(MODE) ?? "chat") !== "chat" || !this.agent() || this.restores >= RESTORES) return;
    this.restores++;
    run("layout.select", { stack: STACK, child: CHAT });
  }

  async poll(cx) {
    if (this.busy) return;
    // A tab just switched to, or one whose agent is not known yet (a new tab still starting it),
    // is looked at now and then often: the terminal it shows meanwhile is only standing in.
    const tab = this.tab();
    if (tab !== this.polledTab) { this.polledTab = tab; this.lastPoll = 0; }
    if (Date.now() - this.lastPoll < (this.shown() || !this.agent() ? POLL_MS : IDLE_MS)) return;
    this.busy = true;
    this.lastPoll = Date.now();
    try {
      // The probe comes first: a terminal running a claude that reports no status is only known
      // to be an agent once herdr-core has been asked, so this cannot wait on there being one.
      const before = this.agent();
      // An agent already known is shown, and its screen read, alongside the probe rather than
      // after it: that read is what brings up a question it is waiting on.
      if (before) this.showAgent(before, cx);
      const early = before && this.shown() ? this.readHint(before) : null;
      await this.probe();
      const a = this.agent();
      if ((a?.terminal ?? null) !== (before?.terminal ?? null)) cx.notify();
      if (early && await early) cx.notify();
      if (!a) return;
      this.showAgent(a, cx);
      if (this.shown() && await this.readHint(a)) cx.notify();
      const log = this.log(a);
      const changed = await log.pull();
      this.settle(log);
      this.publishMeta(a, log);
      await this.checkServer(findServer(log.rows), a, cx);
      if (changed) {
        if (this.follow) this.toNewest(log);
        cx.notify();
      }
    } finally {
      this.busy = false;
    }
  }

  // The end of the conversation belongs at the bottom of the view: bringing the last row to the
  // top instead left the rest of the pane empty above the reply box.
  toNewest(log) {
    if (log?.rows.length) this.scroll.scroll_to_bottom();
  }

  // Enter puts its new line in the box before the submit is reported, so what the person meant to
  // send is the value without it. The change may be reported either side of the submit: whichever
  // of the two last values is this one minus one line break is the text.
  pending() {
    const now = this.input.value();
    for (const was of [this.last, this.prev]) {
      if (typeof was !== "string" || now.length !== was.length + 1) continue;
      for (let i = 0; i < now.length; i++) {
        if (now[i] === "\n" && now.slice(0, i) + now.slice(i + 1) === was) return was;
      }
    }
    return now.replace(/\n$/, "");
  }

  /** A line break from a key bound to "chat:newline". Called twice in the same breath it is one
   *  press arriving twice, and the second is ignored. */
  newline() {
    const at = Date.now();
    if (at - (this.lastNewline ?? 0) < 150) return;
    this.lastNewline = at;
    const now = this.input.value();
    if (insertedNewline(now, this.last) || insertedNewline(now, this.prev)) return;
    try { this.input.replace("\n"); } catch { /* an older box: leave the text as typed */ }
    this.last = this.input.value();
  }

  /** What ⌘ is held for: "tab", "machine", or false. */
  holdCmd(on) {
    if ((shared(CMD_HELD) || false) !== on) setShared(CMD_HELD, on);
  }

  /** The commands the shown agent takes, fetched when not known or old. Without `cx`, only what is known. */
  commandsOf(cx) {
    const a = this.agent();
    if (!a || this.kindOf(a) !== "claude") return [];
    const cwd = (shared(META) ?? {})[a.terminal]?.cwd || a.cwd;
    return this.commands.of(machineOf(a.terminal), cwd, cx);
  }

  /** What "/" offers while a word starting with it is being typed, wherever in the message: the
   *  matches, and the highlighted one. */
  slashMenu(text = this.last ?? "") {
    const q = SLASH_WORD.exec(text)?.[1];
    if (q === undefined || this.slashShut === text) return null;
    const list = Commands.match(this.commandsOf(), q);
    return list.length ? { list, on: Math.min(this.slashOn ?? 0, list.length - 1) } : null;
  }

  slashStep(by) {
    const menu = this.slashMenu();
    if (!menu) return;
    this.slashOn = (menu.on + by + menu.list.length) % menu.list.length;
  }

  /** The half-typed "/word" at the end becomes the command, with a space to go on after. Only that
   *  word is replaced, so what is drawn as a chip before it stays one. */
  takeSlash(name, text = this.last ?? "") {
    const q = SLASH_WORD.exec(text)?.[1] ?? "";
    const start = text.length - q.length - 1;
    const next = `${text.slice(0, start)}/${name} `;
    try {
      this.input.set_selected_range({ start, end: this.input.value().length });
      this.input.replace(`/${name} `);
    } catch {
      try { this.input.set_value(next); } catch { return; }
    }
    this.last = this.prev = this.input.value();
    this.markSlash();
    this.toEnd();
    this.input.focus();
  }

  /** A chip is one block to the box: the caret jumps it and Backspace takes it whole. So the one
   *  the caret comes up against — at either edge, or inside a selection — goes back to plain text,
   *  to be edited a character at a time, and is drawn as a chip again once the caret leaves it. */
  openChip(at = null) {
    let content, sel;
    try { content = this.input.content(); sel = at ?? this.input.selected_range(); } catch { return false; }
    const tokens = content?.tokens ?? [];
    const keep = tokens.filter((t) => !this.atCaret(t.range, sel));
    if (keep.length === tokens.length) return false;
    try {
      this.input.set_value({ text: String(content.text ?? ""), tokens: keep });
      this.input.set_selected_range(sel);
    } catch { return false; }
    return true;
  }

  atCaret(range, sel = this.input.selected_range()) {
    return Boolean(range && sel) && sel.start <= range.end && sel.end >= range.start;
  }

  /** Where in a chip a press landed, as an offset in the text: `code` is drawn in a fixed-width
   *  font without its backticks, inside 4px either side; a /command as it is, so it is reckoned by
   *  its share of the width. */
  chipOffset(span, e) {
    const x = e?.local_position?.x, w = e?.bounds?.width;
    const text = String(span?.token?.text ?? ""), r = span?.range;
    if (x == null || !w || !r) return null;
    if (text.startsWith("`")) {
      const n = Math.max(0, text.length - 2);
      const i = Math.round((x - 4) / Math.max(1, (w - 8) / Math.max(1, n)));
      return r.start + 1 + Math.max(0, Math.min(n, i));
    }
    return r.start + Math.max(0, Math.min(text.length, Math.round((x / w) * text.length)));
  }

  /** A known /command, anywhere a word starts, is drawn in blue, by the same means as `code`. */
  markSlash() {
    let content;
    try { content = this.input.content(); } catch { return false; }
    const text = String(content?.text ?? "");
    const taken = (content?.tokens ?? []).map((t) => t.range).filter(Boolean);
    let sel = null;
    try { sel = this.input.selected_range(); } catch { /* no caret */ }
    const known = new Set(this.commandsOf().map((c) => c.name));
    for (const m of text.matchAll(/(?<=^|\s)\/([\w.:-]+)(?=\s)/g)) {
      const range = { start: m.index, end: m.index + m[0].length };
      if (!known.has(m[1]) || taken.some((r) => r.start < range.end && range.start < r.end)) continue;
      if (sel && this.atCaret(range, sel)) continue;   // being typed or edited: text until left
      return this.chip(range, { id: `slash-${range.start}`, text: m[0] }, sel);   // one at a time, as with code
    }
    return false;
  }

  /** Draws a range as a chip, leaving the caret where it was rather than where the box puts it. */
  chip(range, token, sel) {
    try {
      this.input.replace_range_with_token(range, token);
      if (sel) this.input.set_selected_range(sel);
    } catch { return false; }   // not this build
    return true;
  }

  /** `code` in the box is drawn as a chip. The characters stay in the text — what is sent is what
   *  was typed — and the token only says how that range is drawn. */
  markCode() {
    let content;
    try { content = this.input.content(); } catch { return false; }
    const text = String(content?.text ?? "");
    const taken = (content?.tokens ?? []).map((t) => t.range).filter(Boolean);
    let sel = null;
    try { sel = this.input.selected_range(); } catch { /* no caret */ }
    for (const m of text.matchAll(/`[^`\n]+`/g)) {
      const range = { start: m.index, end: m.index + m[0].length };
      if (taken.some((r) => r.start < range.end && range.start < r.end)) continue;
      if (sel && this.atCaret(range, sel)) continue;   // being typed or edited: text until left
      // One at a time: every range after it moves once the box has taken this one.
      return this.chip(range, { id: `code-${range.start}`, text: m[0] }, sel);
    }
    return false;
  }

  /** The clipboard's image, kept beside the message until it is sent (macOS: osascript). */
  async pasteImage(cx) {
    const name = `paste-${Date.now()}.png`;
    const script = [
      `set p to POSIX file ${JSON.stringify(`${appHome()}/data/chat/${name}`)}`,
      "set d to (the clipboard as «class PNGf»)",
      "set f to open for access p with write permission",
      "set eof f to 0",
      "write d to f",
      "close access f",
    ];
    try {
      const r = await exec("osascript", script.flatMap((x) => ["-e", x]));
      if (r.code !== 0) return;
    } catch { return; }   // no image on the clipboard, or no osascript here
    this.files = [...this.files, { name, src: `data/chat/${name}`, path: `${appHome()}/data/chat/${name}` }];
    this.pasted.add(name);
    cx.notify();
  }

  /** The agent's own prompt line: what Claude Code suggests there, or what was typed into the
   *  terminal and left. Offered under the empty box, and taken by a click or "chat:accept".
   *  Read from the screen because the session log never carries it — every log on this machine
   *  records the suggestion field empty. */
  async readHint(a) {
    if (Date.now() - (this.hintAt ?? 0) < HINT_MS) return;
    this.hintAt = Date.now();
    let text = "";
    let ask = null;
    try {
      const r = await hc(["read", a.terminal, "--json"]);
      const lines = String(JSON.parse(r.stdout || "{}").text ?? "").split("\n");
      // Questions and the mode line are read the way Claude Code draws them; Codex draws its own.
      const claude = this.kindOf(a) === "claude";
      ask = claude ? readAsk(lines, a.status === "blocked") : null;
      this.liveMode = { addr: a.terminal, mode: claude ? screenMode(lines) : null,
        model: claude ? screenModel(lines) : null };
      const at = lines.map((l, i) => (l.startsWith(PROMPT) ? i : -1)).filter((i) => i >= 0).pop();
      if (at >= 0) {
        const parts = [lines[at].slice(PROMPT.length)];
        // A long line wraps inside the prompt box, which ends at its rule.
        for (let i = at + 1; i < lines.length && !RULE.test(lines[i].trim()); i++) parts.push(lines[i]);
        text = parts.join(" ").replace(/\s+/g, " ").trim();
      }
    } catch { /* the terminal went away, or core did not answer */ }
    if (NOT_A_HINT.some((re) => re.test(text))) text = "";
    const hint = text ? { addr: a.terminal, text } : null;
    const was = `${this.hint?.text ?? ""}|${JSON.stringify(this.ask ?? null)}`;
    this.hint = hint;
    // A new question starts folded: "show all" was for the one before it.
    if (JSON.stringify(ask) !== JSON.stringify(this.ask ? { ...this.ask, addr: undefined } : null)) this.askOpen = false;
    this.ask = ask ? { addr: a.terminal, ...ask } : null;
    this.asks.set(a.terminal, { at: Date.now(), ask });
    this.askRead = a.terminal;
    return was !== `${this.hint?.text ?? ""}|${JSON.stringify(this.ask ?? null)}`;
  }

  /** The question up in the conversation on screen. Until its screen has been read since, the
   *  last one read there in the background (see warmAsks) stands in — only while the agent still
   *  says it is waiting, so one answered meanwhile isn't offered again. */
  currentAsk() {
    // The tab's agent rather than `showing`, which only catches up on the next poll.
    const a = this.agent();
    if (!a) return null;
    if (this.ask?.addr === a.terminal) return this.ask;
    if (this.askRead === a.terminal || a.status !== "blocked") return null;
    const kept = this.asks.get(a.terminal);
    return kept?.ask ? { addr: a.terminal, ...kept.ask } : null;
  }

  /** Reads the screens of the other agents waiting on a question, a few seconds apart each, so
   *  switching to one shows its question at once rather than after a read of its screen. */
  async warmAsks(cx) {
    if (this.warming) return;
    this.warming = true;
    try {
      const due = panes().filter((p) => p.terminal && p.terminal !== this.showing && p.status === "blocked"
        && this.kindOf(p) === "claude" && Date.now() - (this.asks.get(p.terminal)?.at ?? 0) > WARM_MS);
      for (const p of due) {
        try {
          const r = await hc(["read", p.terminal, "--json"]);
          const lines = String(JSON.parse(r.stdout || "{}").text ?? "").split("\n");
          this.asks.set(p.terminal, { at: Date.now(), ask: readAsk(lines, true) });
        } catch { /* away: try again next time */ }
      }
      for (const k of this.asks.keys()) if (!panes().some((p) => p.terminal === k)) this.asks.delete(k);
    } finally {
      this.warming = false;
    }
  }

  /** What a permission question is asking to do. The call waiting on it is the newest in the
   *  log without an answer: its command comes whole from there, not as the screen wrapped it.
   *  Only with no such call (a question that is not about a tool) is the screen's copy used. */
  request(ask) {
    const rows = this.logs.get(ask.addr)?.rows ?? [];
    for (let i = rows.length - 1; i >= 0 && i >= rows.length - 6; i--) {
      if (rows[i].k !== "tools") continue;
      const call = [...(rows[i].calls ?? [])].reverse().find((c) => c.state === "running");
      if (!call) break;
      const code = call.cmd || call.file || "";
      const desc = call.desc && call.desc !== code ? call.desc : "";
      return { desc, code: code || call.title || "" };
    }
    return { desc: "", code: ask.screenCmd ?? "" };
  }

  /** The option a keystroke picks: a single digit typed into an empty box while a question is up. */
  pickKey(before, now) {
    const ask = this.currentAsk();
    if (!ask || before || !/^\d$/.test(now ?? "")) return 0;
    return ask.options.some((o) => o.n === Number(now)) ? Number(now) : 0;
  }

  /** Moves the question's highlight one option up or down, by pressing the arrow in the terminal,
   *  then reads the screen again for the option (and the drawing) it lands on. Shown here at once,
   *  so held or quick presses don't wait on the round trip. */
  async step(dir, cx) {
    const a = this.agent();
    const ask = this.currentAsk();
    if (!a || !ask) return;
    const i = ask.options.findIndex((o) => o.on);
    const next = Math.min(Math.max(i + (dir === "up" ? -1 : 1), 0), ask.options.length - 1);
    if (i >= 0 && next !== i) {
      ask.options = ask.options.map((o, k) => ({ ...o, on: k === next }));
      cx.notify();
    }
    try { await hc(["keys", a.terminal, dir]); } catch { /* the next read shows where it is */ }
    this.hintAt = 0;
    if (await this.readHint(a)) cx.notify();
  }

  /** Answers the agent's question by pressing its number, as in the terminal. */
  async answer(n, cx) {
    const a = this.agent();
    if (!a || this.sending) return;
    this.sending = true;
    this.note = null;
    cx.notify();
    try {
      const r = await hc(["keys", a.terminal, String(n)]);
      if (r.code !== 0) this.note = (r.stderr ?? "").trim() || `Could not answer (exit ${r.code}).`;
      else { this.ask = null; this.asks.delete(a.terminal); this.hintAt = 0; }
    } catch (e) {
      this.note = String(e?.message ?? e);
    } finally {
      this.sending = false;
      cx.notify();
    }
  }

  /** Puts the agent's prompt line into the box, for editing or sending. */
  accept() {
    const text = this.hint?.text;
    if (!text) return;
    try { this.input.set_value(text); } catch { return; }
    this.last = this.prev = text;
    this.hint = null;
    this.input.focus();
  }

  /** While the end is being followed, a row appearing has to bring the view with it. The message
   *  just sent and the working line below it both arrive after the scroll asked for on sending,
   *  which is what left them under the reply box. */
  keepEnd(cx) {
    if (!this.showing) return;
    const log = this.logs.get(this.showing);
    const end = `${log?.rows.length ?? 0}|${this.sent ? 1 : 0}|${log?.busy() ? 1 : 0}`;
    if (end === this.lastEnd) return;
    this.lastEnd = end;
    // The working line goes by the clock, so its leaving has to be drawn by whoever notices it:
    // a poll that reads no new bytes asks for no redraw, and the line would sit there until some
    // unrelated change repainted the view.
    cx?.notify?.();
    if (this.follow && this.shown()) this.toNewest(log);
  }

  /** Writes the box away once the typing has settled. Shared state is written, which re-renders
   *  every mod, so this waits rather than firing on each keystroke. */
  keepDraft() {
    const addr = this.showing;
    if (!addr || Date.now() - (this.typedAt ?? 0) < SETTLE_MS) return;
    const kept = this.drafts.get(addr) ?? { text: "", files: [] };
    const text = this.last ?? "";
    if (kept.text === text && (kept.files ?? []).length === this.files.length) return;
    this.drafts.set(addr, { text, files: this.files });
    this.saveDrafts();
  }

  saveDrafts() {
    const out = {};
    for (const [addr, d] of this.drafts) {
      if ((d?.text ?? "").trim() || (d?.files ?? []).length) out[addr] = { text: d.text ?? "", files: d.files ?? [] };
    }
    setShared(DRAFTS, out);
  }

  /** A different agent is on screen: its draft goes into the box, and its conversation opens at
   *  the end. Each one keeps its own scroll, so without this a conversation returns where it was
   *  left rather than at its newest message. */
  showAgent(a, cx) {
    if (!a || this.showing === a.terminal) return;
    this.swapDraft(a.terminal);
    this.showing = a.terminal;
    this.commandsOf(cx);      // what "/" offers is known before it is typed
    this.hintAt = 0;          // its screen is read on this poll, not a few seconds on
    this.follow = true;
    this.sent = null;
    const addr = a.terminal;
    this.lastEnd = null;
    const log = this.logs.get(addr);
    this.pr = null;        // the branch's pull request belongs to the agent being left behind
    this.prKey = null;
    this.toNewest(log);
    // And again as the frames come: the handle only reaches a list that is on screen, and that
    // list is drawn after this, with rows that may still be on their way.
    for (const ms of [40, 160, 400, 900]) {
      cx?.timer?.after(ms, () => { if (this.showing === addr && this.follow) this.toNewest(this.logs.get(addr)); });
    }
    // Opening a conversation puts the keyboard in its reply box, ready to type. Again a moment
    // later: the click that chose it (a sidebar row) finishes after this, and the app hands focus
    // to the tab's terminal as it shows the tab.
    // A draft waiting there is carried on from its end.
    if (this.shown() && !this.asPane()) {
      this.toEnd();
      this.input.focus();
      cx?.timer?.after(120, () => { if (this.showing === addr && this.shown()) { this.toEnd(); this.input.focus(); } });
    }
    cx?.notify?.();
  }

  /** The caret after the last character. The box counts in UTF-8 bytes, as GPUI does. */
  toEnd() {
    const end = unescape(encodeURIComponent(this.input.value() ?? "")).length;
    try { this.input.set_selected_range({ start: end, end }); } catch { /* leave it where it is */ }
  }

  /** What was typed for one agent belongs to that agent: it is put away when another is shown,
   *  and comes back when that one returns. */
  swapDraft(next) {
    if (this.showing === next) return;
    if (this.showing) {
      this.drafts.set(this.showing, { text: this.input.value(), files: this.files });
      this.saveDrafts();
    }
    const kept = this.drafts.get(next);
    // The first look at an agent is not a switch away from another: whatever is in the box was
    // typed for this one (the mod may have just reloaded under it), so it stays.
    if (!kept && !this.showing) return;
    const draft = kept ?? { text: "", files: [] };
    try { this.input.set_value(draft.text); } catch { /* keep what is in the box */ }
    this.last = this.prev = draft.text;
    this.files = draft.files;
  }

  async send(cx) {
    const a = this.agent();
    const files = this.files;
    const typed = this.pending();
    let text = typed;
    if (!a || this.sending || !(text.trim() || files.length)) return;
    this.sending = true;
    this.note = null;
    // Empty the box now rather than when the send comes back: Enter puts its line break in before
    // the submit is reported, and waiting showed that break in the box for as long as the send took.
    // The message goes into the feed at the same time, so the conversation does not sit still either.
    this.input.set_value("");
    this.last = this.prev = "";
    this.files = [];
    this.sent = { id: `sent-${Date.now()}`, k: "user", text: typed.trim(), images: 0, pics: files.map((f) => f.name),
                  at: Date.now(), addr: a.terminal };
    this.follow = true;
    cx.notify();
    this.scroll.scroll_to_bottom();
    try {
      // An image goes to the agent's machine first; the message then names it, which is how
      // Claude Code is given a picture.
      for (const f of files) {
        const put = await hc(["put", a.terminal, f.path, "--json"]);
        let landed = null;
        try { landed = JSON.parse(put.stdout || "{}").path; } catch { /* not JSON */ }
        if (put.code !== 0 || !landed) {
          this.note = (put.stderr ?? "").trim() || "The image could not be sent.";
          this.restore(typed, files);
          return;
        }
        text = text ? `${text} ${landed}` : landed;
      }
      const waiting = a.status === "blocked" || Boolean(this.ask);
      // A reply to the agent's own question goes in its "Type something." row: pick that, then type.
      const ask = this.currentAsk();
      if (ask?.choice && ask.typed && text.trim()) {
        await hc(["keys", a.terminal, String(ask.typed)]);
        await new Promise((ok) => cx.timer.after(150, ok));
        this.ask = null; this.asks.delete(a.terminal); this.hintAt = 0;
      }
      const r = await hc(waiting ? ["send", "--force", a.terminal, text] : ["send", a.terminal, text]);
      // These start (or switch to) another conversation, with a log of its own.
      if (r.code === 0 && /^\/(clear|new|reset|resume)\b/.test(text.trim())) this.log(a).relocate();
      if (r.code === 0) {
        this.drafts.delete(a.terminal);
        this.saveDrafts();
      } else {
        this.note = (r.stderr ?? "").trim() || `Could not send it (exit ${r.code}).`;
        this.restore(typed, files);
      }
    } catch (e) {
      this.note = String(e?.message ?? e);
      this.restore(typed, files);
    } finally {
      this.sending = false;
      cx.notify();
    }
  }

  /** A server is offered only while something answers at it: a worktree's server is stopped when
   *  the work is done, and the conversation that started it still names the address. Asked from
   *  here, which is where the browser would open it. */
  /** The model, the permission mode and the tokens spent, for the footer under the conversation.
   *  The chat is what opens an agent's log, so it is what knows; terminals that have gone take
   *  their entry with them. */
  publishMeta(a, log) {
    // The mode as the screen shows it now, over the log's, which is only written once per prompt.
    const screen = this.liveMode?.addr === a.terminal ? this.liveMode.mode : null;
    const banner = this.liveMode?.addr === a.terminal ? this.liveMode.model : null;
    // A conversation not begun yet (a /clear, a new session) says when it was opened and nothing
    // else: what the one before it linked or worked in goes with it.
    if (log.waiting && !log.openedAt) log.openedAt = new Date().toISOString();
    if (!log.waiting) log.openedAt = null;
    const meta = log.waiting ? { started: log.openedAt }
      : { ...(log.meta?.model ? {} : banner ?? {}), ...(log.meta ?? {}), ...(screen ? { mode: screen } : {}) };
    if (!Object.keys(meta).length) return;
    const all = shared(META) ?? {};
    // Only this agent's own entry is written, and only when it moved: another window's chat is
    // publishing its own agent into the same place, and a copy that rewrote the whole map on
    // every poll would spend its time undoing theirs.
    if (JSON.stringify(all[a.terminal]) === JSON.stringify(meta)) return;
    const live = new Set(panes().map((p) => p.terminal).filter(Boolean));
    const kept = Object.fromEntries(Object.entries(all).filter(([k]) => live.has(k)));
    setShared(META, { ...kept, [a.terminal]: meta });
  }

  async checkServer(found, a, cx) {
    const key = a?.cwd ?? "";
    const seen = shared(SERVERS) ?? {};
    // Remembered per folder: the command that started it scrolls out of the window long before the
    // server stops, and the conversation should not lose the link because of that.
    const url = found ?? (key ? seen[key] : null) ?? null;
    if (url !== this.found) { this.found = url; this.serverAt = 0; }
    if (!url) {
      if (this.server) { this.server = null; cx.notify(); }
      return;
    }
    if (Date.now() - (this.serverAt ?? 0) < SERVER_MS) return;
    this.serverAt = Date.now();
    let live = false;
    try {
      const r = await exec("curl", ["-sk", "-o", "/dev/null", "-m", "4", "-w", "%{http_code}", url]);
      live = r.code === 0 && !/^0+$/.test(String(r.stdout ?? "").trim());
    } catch { /* no curl, or nothing listening */ }
    if (key) {
      if (live && seen[key] !== url) setShared(SERVERS, { ...seen, [key]: url });
      else if (!live && seen[key] === url) {
        const rest = { ...seen };
        delete rest[key];
        setShared(SERVERS, rest);          // stopped: stop offering it, here and next time
      }
    }
    const next = live ? url : null;
    if (next !== this.server) { this.server = next; cx.notify(); }
  }

  /** Opens a link in the browser here, whichever machine the agent is on. */
  openUrl(url) {
    const platform = win()?.platform ?? "macos";
    const argv = platform === "macos" ? ["open", [url]]
      : platform === "windows" ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
    exec(argv[0], argv[1]).catch(() => {});
  }

  /** The message shown the moment it was sent stands in for the log's own row. It goes as soon
   *  as that row arrives — or after a minute, if the agent never wrote it down. */
  settle(log) {
    const sent = this.sent;
    if (!sent) return;
    // The newest message of the person's own in the log. Once that is this one, the stand-in has
    // done its job — however many tool calls and replies the agent wrote in between, which is what
    // a window of the last few rows missed, leaving the message on screen twice. Looking only at
    // the newest also avoids matching the same words sent earlier in the conversation.
    const mine = [...log.rows].reverse().find((r) => r.k === "user");
    // An image sent goes by its file name in the log, which also tells an image alone from the last.
    const same = mine && mine.text.trim() === sent.text.trim()
      && sent.pics.every((n) => mine.pics?.includes(n));
    if (same || Date.now() - sent.at > 20000) this.sent = null;
  }

  /** A send that did not go: the message belongs back in the box, not lost. */
  restore(text, files) {
    this.sent = null;
    try { this.input.set_value(text); } catch { /* keep what is there */ }
    this.last = this.prev = text;
    this.files = files;
  }

  /** Right-click copies a whole message. A mod cannot read a text selection — there is no API for
   *  it and the text view takes no keyboard — so this is the copy that is always available. */
  copyRow(key, cx, rows) {
    const row = rows.find((r) => r.id === key);
    const text = row?.k === "tools" ? (row.calls ?? []).map((c) => `${c.name} ${c.title ?? ""}`.trim()).join("\n") : row?.text;
    if (text) this.toClipboard(String(text), cx);
  }

  /** A click on a code block copies it; on anything else it opens or folds that row. */
  hit(key, cx, rows) {
    const row = rows.find((r) => r.id === key);
    if (row?.k !== "code") { this.toggle(key, cx); return; }
    this.toClipboard(String(row.text), cx);
    // Its header says "Copied" for a moment (the notification for it is kept quiet in this layout).
    this.copiedRow = key;
    cx.notify();
    cx.timer?.after(1500, () => { if (this.copiedRow === key) { this.copiedRow = null; cx.notify(); } });
  }

  toClipboard(text, cx) {
    cx.spawn(async () => {
      const platform = win()?.platform ?? "macos";
      const tool = platform === "macos" ? "pbcopy" : platform === "windows" ? "clip" : "xclip -selection clipboard";
      try {
        const r = await exec("sh", ["-c", `printf %s '${text.replace(/'/g, "'\\''")}' | ${tool}`]);
        notify(r.code === 0
          ? { title: "Copied", body: text.split("\n")[0].slice(0, 60), timeout: 1500 }
          : { title: "Could not copy", body: (r.stderr ?? "").trim().slice(0, 80), level: "error" });
      } catch (e) {
        notify({ title: "Could not copy", body: String(e?.message ?? e).slice(0, 80), level: "error" });
      }
    });
  }

  toggle(key, cx) {
    if (this.open.has(key)) this.open.delete(key); else this.open.add(key);
    cx.notify();
  }

  /** Show one half, and give it the keyboard: the app keeps whatever has it on screen. */
  pick(child) {
    if (this.stackChild() === child) return;
    setShared(MODE, child === CHAT ? "chat" : "term");
    this.restores = 0;
    this.held = false;
    run("layout.select", { stack: STACK, child });
    const a = this.agent();
    if (child === TERM && a) run("pane.focus", { pane: a.pane });
    else if (child === CHAT) { this.held = true; this.input.focus(); }
  }

  segmented(t) {
    const seg = (id, label, on, child) => div().id(id).px(8).h(22).flex().items_center().rounded(5)
      .text_size(12).font_medium()
      .bg(on ? t.surface : "#00000000").text_color(on ? t.foreground : t.dim)
      .when(!on, (el) => el.hover((s) => s.text_color(t.foreground)))
      .on_click(() => this.pick(child))
      .child(label);
    return h_flex().flex_none().p(2).gap(2).rounded(7).bg(t.raised)
      .child(seg("seg-chat", "Chat", true, CHAT))
      .child(seg("seg-term", "Terminal", false, TERM));
  }

  /** A conversation with nothing in it yet: the agent's logo, and under it the line the footer
   *  would show (work-footer leaves itself blank while this does). */
  empty(t, a) {
    const logo = agentLogo(a, t, 120);
    const line = agentLine(t, a, t.hover);
    return v_flex().flex_1().min_h(0).items_center().justify_center().gap(18).px(24)
      .when(Boolean(logo), (el) => el.child(logo))
      .when(Boolean(line), (el) => el.child(div().text_size(12.8).child(line)));
  }

  /** Says which terminals the chat shows empty, for the footer; written only when it changes. */
  markEmpty(addr, on) {
    const was = shared(EMPTY) ?? [];
    if (was.includes(addr) === on) return;
    setShared(EMPTY, on ? [...was, addr] : was.filter((x) => x !== addr));
  }

  middle(t, text, hint) {
    return v_flex().flex_1().min_h(0).items_center().justify_center().gap(6).px(24)
      .child(div().text_size(13).text_color(t.muted).child(text))
      .when(Boolean(hint), (el) => el.child(div().max_w(520).text_size(11.5).text_color(t.dim).child(hint)));
  }

  feed(t, log, a) {
    const mine = this.sent && this.sent.addr === a?.terminal ? [this.sent] : [];
    // An image shows only where its file is kept here; one sent from elsewhere is counted instead.
    const kept = (r) => {
      if (r.k !== "user" || !r.pics?.length) return r;
      const pics = r.pics.filter((n) => this.pasted.has(n));
      return { ...r, pics: pics.map((n) => `data/chat/${n}`), images: (r.images ?? 0) + r.pics.length - pics.length };
    };
    const own = [...log.rows, ...mine].map(kept);
    const rows = a?.status === "working" || (a?.status == null && log.busy())
      ? [...own, { k: "busy", id: "busy", word: BUSY_WORDS[log.rows.length % BUSY_WORDS.length] }]
      : own;
    // A little empty space at the end of the scroll, so the newest message doesn't sit right on
    // the reply box.
    // The reply box floats over the conversation's foot (render): the last row is room as tall as
    // it, so the newest message comes to rest above the box rather than under it.
    rows.push({ k: "tail", id: "tail", h: this.overlap() });
    const w = column(this.width);
    const id = `chat-feed-${log.address.replace(/[^A-Za-z0-9]/g, "-")}`;
    const sizes = rows.map((r) => rowHeight(r, w, this.open.has(r.id)));
    return v_flex().relative().flex_1().min_h(0)
      .on_scroll_wheel((e, cx) => {
        // Reading something older stops the chat from jumping to the end under the pointer.
        if (e?.delta?.y > 0 && this.follow) { this.follow = false; cx.notify(); }
      })
      .child(v_virtual_list(id, rows.length, sizes, (i) => rows[i].id, (range) => {
        if (range.end >= rows.length) this.follow = true;
        const out = [];
        for (let i = range.start; i < range.end; i++) out.push(rowView(rows[i], t, w, this.open.has(rows[i].id), this.copiedRow === rows[i].id));
        return out;
      }).track_scroll(this.scroll).on_item_click((key, cx) => this.hit(key, cx, rows))
        .on_item_secondary_click((key, _e, cx) => this.copyRow(key, cx, rows)))
      // The scrollbar stops where the reply box's area starts, though the conversation runs on under it.
      .child(div().absolute().top(0).left(0).right(0).bottom(this.overlap())
        .child(Scrollbar.vertical(id).absolute().inset_0()));
  }

  /** How much of the conversation the reply box's area covers: all of it but the strip under the
   *  box, which the conversation stops above (render). */
  overlap() {
    return Math.max(0, (this.composerHeight ?? 0) - (this.footHeight ?? 0));
  }

  /** The line under the reply box, across its width: at its start the agent's status (a dot once
   *  it is done, "Needs you" while it waits), logo and name; at its end the model and the
   *  permission mode, which open the switches for them. An empty conversation shows that end under
   *  the agent's logo instead, so here it is left out. */
  agentRow(t, a, blank) {
    if (!a) return null;
    const name = a.program?.name || a.title || "Agent";
    const done = a.status === "done" && !(shared(SEEN) ?? []).includes(a.terminal);
    // The design's own logo for the agent (the sidebar's, mods/spaces-favicon/icons), in its colour
    // or the text's; else the one the layout gives it.
    const kind = AGENT_LOGO[a.app ?? (shared("chat.programs") ?? {})[a.terminal] ?? ""];
    const logo = kind ? svg(`mods/spaces-favicon/icons/agent-${kind[0]}.svg`).size(16).flex_none().text_color(kind[1] ?? t.foreground)
      : agentLogo(a, t, 16);
    const who = h_flex().flex_none().min_w(0).px(8).h(28).gap(6).items_center().text_size(14).text_color(t.foreground)
      .when(done, (el) => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      .when(a.status === "blocked", (el) => el.child(div().flex_none().px(7).h(18).flex().items_center().rounded(5)
        .bg(`${t.blocked}26`).text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(Boolean(logo), (el) => el.child(logo))
      .child(div().min_w(0).max_w(320).truncate().child(name));
    const line = blank ? null : agentLine(t, a, t.hover);
    return h_flex().w_full().max_w(column(this.width)).h(28).items_center().text_size(12.8)
      .child(who)
      .child(div().flex_1())
      .when(Boolean(line), (el) => el.child(line));
  }

  composer(t, blank = false) {
    const empty = !(this.last ?? "").trim() && !this.files.length;
    // The placeholder is drawn here rather than by the box, so that offering the agent's own
    // prompt line in its place needs no opaque patch over the box — which is what was hiding the
    // caret. Nothing is painted over: the caret sits in the 2px left of the text.
    const typing = Boolean((this.last ?? "").trim());
    const offer = !typing && this.hint?.addr === this.showing ? this.hint.text : "";
    // Without one, an empty box says what it is for.
    const ghost = typing ? "" : offer || (this.last ? "" : "Ask anything...");
    const ask = this.currentAsk();
    const req = ask && !ask.choice ? this.request(ask) : {};
    const cut = clip(req.code ?? "", this.askOpen);
    const option = (o) => h_flex().id(`ask-${o.n}`).h(28).px(10).gap(7).flex_none().items_center().rounded(8)
      .border_1().border_color(o.on ? t.accent : t.input).bg(o.on ? t.accent + "1a" : t.surface)
      .text_size(body() * 0.85).text_color(t.foreground).cursor_pointer()
      .hover((st) => st.bg(t.hover))
      .on_click((_e, cx) => cx.spawn((cx) => this.answer(o.n, cx)))
      .child(div().text_color(t.dim).child(String(o.n)))
      .max_w(column(this.width) - 40)
      .child(div().min_w(0).truncate().child(o.label));
    // An answer to the agent's own question: its label, and what it means under it.
    const choice = (o) => h_flex().id(`ask-${o.n}`).w_full().px(10).py(7).gap(9).items_start().rounded(8)
      .border_1().border_color(o.on ? t.accent : t.input).bg(o.on ? t.accent + "1a" : t.surface)
      .cursor_pointer().hover((st) => st.bg(t.hover))
      .on_click((_e, cx) => cx.spawn((cx) => this.answer(o.n, cx)))
      .child(div().flex_none().text_size(body() * 0.85).text_color(t.dim).child(String(o.n)))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().w_full().text_size(body() * 0.85).font_medium().text_color(t.foreground).child(o.label))
        .when(Boolean(o.desc), (el) => el.child(div().w_full().text_size(body() * 0.78).text_color(t.muted).child(o.desc))));
    const use = div().id("chat-use").flex_none().self_center().px(8).h(22).flex().items_center().rounded(6)
      .bg(t.raised).text_size(body() * 0.8).text_color(t.muted).font_medium()
      .hover((st) => st.text_color(t.foreground))
      .on_click((_e, cx) => { this.accept(); cx.notify(); })
      .child("Use");
    const ink = settings()?.dark ? CODE_INK.dark : CODE_INK.light;
    const blue = settings()?.dark ? SLASH_INK.dark : SLASH_INK.light;
    // The commands a "/" being typed could be, above the box: ↑ ↓ move, Tab or Enter takes one.
    const menu = this.slashMenu();
    const command = (c, i) => h_flex().id(`slash-${i}`).w_full().h(30).px(10).gap(12).items_center().rounded(8)
      .when(i === menu.on, (el) => el.bg(t.accent + "1a"))
      .on_click((_e, cx) => { this.takeSlash(c.name); cx.notify(); })
      .child(div().flex_none().max_w(260).truncate().text_size(body() * 0.88).font_medium().text_color(blue).child(`/${c.name}`))
      .child(div().flex_1().min_w(0).truncate().text_size(body() * 0.8).text_color(t.dim).child(c.desc ?? ""));
    const send = div().id("chat-send").size(28).flex_none().flex().items_center().justify_center().rounded(14)
      .bg(empty || this.sending ? t.raised : t.solid)
      .text_color(empty || this.sending ? t.dim : t.solid_foreground)
      .when(!empty && !this.sending, (el) => el.hover((s) => s.opacity(0.88)))
      .on_click((_e, cx) => cx.spawn((cx) => this.send(cx)))
      .child(this.sending ? svg("mods/workspace-chrome/spinner.svg").size(13).spin(900) : div().text_size(13).child("↑"));
    // A pasted image, until the message it belongs to goes. Click one to drop it.
    const thumbs = h_flex().w_full().gap(6).children(this.files.map((f, i) =>
      div().id(`chat-att-${i}`).size(44).flex_none().rounded(8).overflow_hidden()
        .border_1().border_color(t.border)
        .hover((st) => st.border_color(t.blocked))
        .on_click((_e, cx) => { this.files = this.files.filter((x) => x !== f); cx.notify(); })
        .child(image(f.src).size(44))));
    // It floats over the conversation (render): nothing of its own is painted but the box, the cards
    // above it and the strip under it, so the conversation shows round them as it scrolls by.
    const sheet = settings()?.dark ? SHEET.dark : SHEET.light;
    return v_flex().id("chat-composer").w_full().flex_none().pt(12).gap(5).items_center()
      .on_size_change((size, cx) => {
        const h = Math.round(size?.height ?? 0);
        if (h && h !== this.composerHeight) { this.composerHeight = h; cx.notify(); }
      })
      // Clicking anywhere around the box takes the keyboard; clicking a message no longer does,
      // so a selection in the conversation is left alone.
      .on_click(() => this.input.focus())
      // What the agent is waiting on, answered by its number exactly as in the terminal.
      .when(Boolean(ask), (el) => el.child(v_flex().w_full().max_w(column(this.width)).gap(8).px(12).py(10)
        .rounded(14).bg(box(t)).border_1().border_color(t.accent + "55")
        // What it is about to do: the tool, what it says it is doing, the exact command or file,
        // and why it is asking — each its own part rather than the terminal's lines in a heap.
        .when(Boolean(ask.title), (e2) => e2.child(div().text_size(body() * 0.72).font_semibold().text_color(t.muted).child(ask.title)))
        .when(Boolean(req.desc), (e2) => e2.child(div().w_full().text_size(body() * 0.9).text_color(t.foreground).child(req.desc)))
        // The command wraps like any text; no scroll box (text inside one is not laid out here). A
        // long one shows its start, and a click shows it all.
        .when(Boolean(req.code), (e2) => e2.child(v_flex().id("ask-code").w_full().px(10).py(8).gap(4).rounded(8)
          .bg(t.surface).border_1().border_color(t.border)
          .when(cut.more, (el) => el.cursor_pointer().on_click((_e, cx) => { this.askOpen = !this.askOpen; cx.notify(); }))
          .child(div().w_full().font_family(MONO).text_size(body() * 0.78).text_color(t.foreground).child(cut.text))
          .when(cut.more, (el) => el.child(div().text_size(body() * 0.72).text_color(t.accent)
            .child(this.askOpen ? "Show less" : `Show all (${cut.more} more)`)))))
        .when(Boolean(ask.note), (e2) => e2.child(div().w_full().text_size(body() * 0.75).text_color(t.muted).child(ask.note)))
        .when(Boolean(ask.question), (e2) => e2.child(h_flex().w_full().gap(8).items_baseline()
          .child(div().flex_1().min_w(0).text_size(body() * 0.9).text_color(t.foreground).child(ask.question))
          .child(div().flex_none().text_size(body() * 0.7).text_color(t.dim)
            .child(`Press ${ask.options[0].n}\u2013${ask.options[ask.options.length - 1].n}${ask.typed ? ", or type an answer" : " or Enter"}`))))
        .child(ask.choice
          ? h_flex().w_full().gap(10).items_start()
            .child(v_flex().flex_1().min_w(0).gap(6).children(ask.options.map(choice)))
            // The highlighted option's drawing, beside the list rather than through it; it follows
            // the highlight, and the next question's own.
            .when(Boolean(ask.preview), (el) => el.child(v_flex().flex_1().min_w(0).px(10).py(8).rounded(8)
              .overflow_hidden().bg(t.surface).border_1().border_color(t.border)
              .font_family(MONO).text_size(body() * 0.75).text_color(t.foreground)
              .children(ask.preview.map((l) => div().whitespace_nowrap().child(l || "\u00a0")))))
          : h_flex().w_full().flex_wrap().gap(7).items_center().children(ask.options.map(option)))))
      .when(Boolean(menu), (el) => el.child(v_flex().w_full().max_w(column(this.width)).p(4).rounded(14)
        .bg(box(t)).border_1().border_color(t.input).children(menu.list.map(command))))
      // Rounded by half its one-line height (28px button, 8px above and below, 1px border: 46), so
      // one line is a pill and more lines keep those same corners rather than growing round ends.
      // The text and the send button are set in so neither runs into the curve.
      .child(div().relative().w_full().max_w(column(this.width))
        // Behind the box's lower half, the conversation's colour: the line under the box starts at
        // its bottom edge, and without this the conversation showed in its rounded bottom corners.
        .child(div().absolute().left(0).right(0).bottom(0).h(24).bg(sheet))
        .child(v_flex().w_full().pl(20).pr(9).py(8).gap(7).rounded(23)
        .bg(box(t)).border_1().border_color(t.input)
        .when(Boolean(this.files.length), (el) => el.child(thumbs))
        .child(h_flex().w_full().gap(8).items_end()
          // The row is as tall as the send button, so the text centres itself against it rather
          // than sitting on the baseline the button's bottom edge sets.
          .child(div().flex_1().min_w(0).self_center().relative().text_size(body()).text_color(t.foreground)
            // With a question up and the box empty, ↑ and ↓ move through its options, as in the
            // terminal. The box takes those keys itself, so they are bound in a context of their
            // own (see init), which is only here while that is so.
            .when(Boolean(ask) && !(this.last ?? "").trim(), (el) => el.key_context(ASK_KEYS))
            // ⌘ held while typing here, on its own ("tab": the sidebar shows the ⌘1–9 keys on its
            // rows) or with ⌥ ("machine": the ⌘⌥1–9 keys on the rail). The sidebar never holds the
            // keyboard itself, so it can't tell.
            .on_modifiers_changed((e) => {
              const m = e?.modifiers ?? {};
              this.holdCmd(!m.platform || m.shift || m.control ? false : m.alt ? "machine" : "tab");
            })
            .when(Boolean(menu), (el) => el.key_context(SLASH_KEYS))
            .on_action("chat:slash-up", (_e, cx) => { this.slashStep(-1); cx.notify(); })
            .on_action("chat:slash-down", (_e, cx) => { this.slashStep(1); cx.notify(); })
            .on_action("chat:slash-take", (_e, cx) => { if (menu) { this.takeSlash(menu.list[menu.on].name); cx.notify(); } })
            .on_action("chat:slash-shut", (_e, cx) => { this.slashShut = this.last; cx.notify(); })
            .on_action("chat:ask-up", (_e, cx) => cx.spawn((cx) => this.step("up", cx)))
            .on_action("chat:ask-down", (_e, cx) => cx.spawn((cx) => this.step("down", cx)))
            .child(Textarea.new(this.input).w_full().token((ctx) => (String(ctx?.token?.id ?? "").startsWith("slash")
              ? div().text_color(blue).child(String(ctx.token.text ?? ""))
              : div()
              .px(4).rounded(4).bg(t.hover).font_family(MONO).text_size(body() * 0.9).text_color(ink)
              .child(String(ctx?.token?.text ?? "").replace(/`/g, "")))
              .on_mouse_down("left", (e) => { this.clickedAt = this.chipOffset(ctx, e); })))
            .when(Boolean(ghost), (el) => el.child(div().absolute().left(2).right_0().top_0()
              .text_color(t.dim).truncate().child(ghost))))
          .when(Boolean(offer), (el) => el.child(use))
          .child(send))))
      .when(Boolean(this.note), (el) => el.child(div().w_full().max_w(column(this.width)).text_size(body() * 0.85).text_color(t.blocked).child(this.note)))
      // The line under the box sits on the conversation's own colour, full width, so nothing scrolls
      // through its text.
      // Its bottom corners are the chat's own, rounded the same, so the strip doesn't square them off.
      .child(v_flex().id("chat-foot").w_full().pt(5).pb(6).px(SCREEN.body).items_center().bg(sheet).mt(-5)
        .rounded_bl(PANE.radius).rounded_br(PANE.radius - 1)
        .on_size_change((size, cx) => {
          const h = Math.round(size?.height ?? 0);
          if (h && h !== this.footHeight) { this.footHeight = h; cx.notify(); }
        })
        .when(Boolean(this.agent()), (el) => el.child(this.agentRow(t, this.agent(), blank))));
  }

  // The sidebar panel's top line carries straight on across the top of this half, the rounded
  // sheet sitting under it: its 15% white, laid over the panel's colour, as a solid colour (there is
  // no panel under this one).
  // Along the top, the right and the foot, the line turns round the sheet's rounded right corners,
  // with a 4px band of the header's navy beyond it at the window's right edge and its foot. The
  // frame carrying the line is square on its left, so the line stays straight over the sheet's
  // left corners, and wears the sidebar panel's colour, which is what shows in their notches.
  render() {
    return v_flex().size_full().pr(4).pb(4)
      .child(v_flex().w_full().flex_1().min_h(0).bg(PANEL)
        .border_t(1).border_r(1).border_b(1).border_color(EDGE_LINE).rounded_tr(PANE.radius).rounded_br(PANE.radius)
        .child(this.sheet()));
  }

  sheet() {
    const t = theme();
    scale(Number(settings()?.zoom) || 1);
    const a = this.agent();
    const root = v_flex().id("chat-root").relative().w_full().flex_1().min_h(0).overflow_hidden()
      .bg(settings()?.dark ? SHEET.dark : SHEET.light).text_color(t.foreground)
      .rounded_tl(PANE.radius).rounded_tr(PANE.radius - 1).rounded_bl(PANE.radius).rounded_br(PANE.radius - 1)

      .on_size_change((size, cx) => {
        if (Math.abs((size?.width ?? 0) - this.width) > 1) { this.width = size.width; cx.notify(); }
      })
      ;
    if (!a) return root.child(this.middle(t, "No agent in this tab.",
      this.bootErr ?? "Start one in the terminal, or switch this tab to Terminal."));
    if (!this.kindOf(a)) {
      return root.child(this.middle(t, `${a.program?.name ?? a.app} keeps its own log.`, "This chat reads Claude Code conversations; use Terminal for this agent."));
    }
    const log = this.log(a);
    const blank = log.waiting || (!log.err && !log.rows.length);
    this.markEmpty(a.terminal, blank);
    if (blank) return root.child(this.empty(t, a)).child(this.composer(t, true));
    if (log.err) return root.child(this.middle(t, log.err, log.path ?? "")).child(this.composer(t));
    // The reply box floats over the conversation's foot: the conversation fills the whole half
    // behind, and the box is laid out at the bottom (where its size is reported, for the room at
    // the conversation's end and its scrollbar). Scrolled up, the conversation passes behind it,
    // and only the box (and the line under it) covers it.
    return root.child(div().absolute().top(0).left(0).right(0).bottom(this.footHeight ?? 0).flex().flex_col()
      .child(this.feed(t, log, a)))
      .child(div().flex_1().min_h(0))
      .child(this.composer(t));
  }
}
