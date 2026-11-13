// How a row is drawn, and how tall it is before it is drawn.
//
// The feed is a virtual list, so every row's height has to be known up front. The guess leans
// high: a tall guess leaves a little space under a message, a short one cuts it off.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, TextView, Editor } from "gpui-base";
import { settings } from "herdr";

// Measured off the drawn window (herdr-app shot, decoded): body text steps 20px a line, a fenced
// box 16.5px, both at zoom 1 in mod pixels. The earlier 16/26 came from another app's write-up and
// made every prose row about a third too tall, which is what the gaps between messages were.
// What the chat is meant to measure on screen. The app multiplies a mod's pixels by the person's
// zoom, so every size here is divided by it: 14 px of text stays 14 px of text at any zoom.
export const SCREEN = { body: 18, column: 800, tail: 24 };

// Set from the zoom on every render (scale below). Everything is proportional to the body size, so
// the chat keeps its proportions whatever the text is set to.
let BODY = 14, LH = 22, CODE_FS = 12, CODE_LH = 18, SMALL = 12, CHIP = 30, PAD_X = 28, PAD_Y = 20, GAP = 10;
let TAIL = 24;    // empty space after the last message, so it rests clear of the reply box
export let GUTTER = 22;

/** Ratios measured off the drawn window: a line steps 1.61× the text size, a code line 1.25×, and
 *  code is drawn 0.885× the body. Each is rounded up a little: a row guessed slightly tall leaves
 *  a thin gap under a message, where one guessed short overlaps the next. */
export function scale(zoom) {
  const z = zoom > 0 ? zoom : 1;
  BODY = SCREEN.body / z;
  LH = BODY * 1.63;
  CODE_FS = BODY * 0.885;
  CODE_LH = BODY * 1.32;
  SMALL = BODY * 0.85;
  CHIP = Math.round(BODY * 2.1);
  PAD_X = Math.round(BODY * 2);
  PAD_Y = Math.round(BODY * 1.45);
  GAP = Math.round(BODY * 0.72);
  GUTTER = Math.round(BODY * 1.6);
  TAIL = SCREEN.tail / z;
}

export const body = () => BODY;

export const USER_W = 0.78;
// The fill of the reply box and of a folded run of tools or thought: in the dark, a step up from
// the conversation's own #11141c; in the light, the theme's canvas.
export const box = (t) => (settings()?.dark ? "#1c202b" : t.canvas);
const ITEM = 22;              // how far a list item's text stands in from its number   // the user bubble's share of the reading column

/** The reading column: SCREEN.column wide on screen, or the pane if that is narrower. */
const colMax = () => SCREEN.column * (BODY / SCREEN.body);
export const column = (paneWidth) => Math.max(240, Math.min(colMax(), (paneWidth || 800) - GUTTER * 2));

const isWide = (c) => c >= 0x1100 && (c <= 0x115f || (c >= 0x2e80 && c <= 0xa4cf) ||
  (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xff00 && c <= 0xff60));

// Helvetica's character widths, in 1/1000 em, for ASCII 32 to 126: close enough to the UI font that
// a line counted here is a line drawn. A flat half-em was wider than the real thing and turned
// one-line paragraphs into two, which is where the gaps between messages came from.
const W = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
// How much wider the drawn font runs than these Helvetica widths. Solved from six consecutive
// drawn lines of one paragraph: each one fits the column and the word after it does not, which
// brackets the scale to (1.002, 1.049]. The earlier 0.93 came from a single sample and was about
// a tenth too narrow — harmless in a wide column, where a paragraph is two or three lines, and
// the cause of messages overlapping in a narrow one, where the error adds up line after line.
// The high end of the bracket is taken on purpose: counting a line too many leaves a small gap,
// counting one too few writes the next message over this one.
const SLACK = 1.04;
// An inline code span: monospace at CODE_FS, with its padding. Measured off the window at 0.54 of
// the body size a character; 0.62 of CODE_FS (0.55) leans high.
const CODE_CH = 0.62, CODE_PAD = 8;
const BOLD = 1.07;   // how much wider bold runs than regular: Helvetica Bold against Helvetica

function textWidth(s, fs) {
  s = String(s);
  let w = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 32 && c <= 126) w += W[c - 32];
    else if (c >= 0xd800 && c <= 0xdbff) { w += 1000; i++; }   // an emoji or other astral pair
    else w += isWide(c) ? 1000 : 600;
  }
  return w * SLACK * fs / 1000;
}

// Prose as one line of units: a word, a run of spaces, or an inline code span, which is drawn
// smaller and never breaks inside. "**" turns bold on and off, which is drawn wider.
function wrapped(text, width, fs) {
  const w = Math.max(fs, width);
  let lines = 1, run = 0, bold = false;
  for (const part of String(text).match(/`[^`]+`|\*\*|\s+|[^\s`*]+|\*/g) ?? []) {
    if (part === "**") { bold = !bold; continue; }
    const unit = part;
    let uw = unit[0] === "`" && unit.length > 1
      ? (unit.length - 2) * CODE_FS * CODE_CH + CODE_PAD
      : textWidth(unit, fs) * (bold ? BOLD : 1);
    if (run > 0 && run + uw > w) {
      if (/^\s+$/.test(unit)) { lines++; run = 0; continue; }   // a break eats the space
      lines++; run = 0;
    }
    while (uw > w) { lines++; uw -= w; }                        // one long word breaks where it must
    run += uw;
  }
  return lines;
}

// A fenced block's characters, measured off the window at 0.445 of the body size; a little more
// so a line guessed to fit isn't one that wraps.
const BLOCK_CH = 0.46;

/** How many lines one line of a fenced block draws in: monospace, wrapped between words, and a
 *  word longer than a line broken where it must be. */
function codeLines(line, width) {
  const per = Math.max(8, Math.floor(width / (BODY * BLOCK_CH)));
  let lines = 1, run = 0;
  for (const unit of line.match(/\s+|\S+/g) ?? []) {
    let n = unit.length;
    if (run > 0 && run + n > per) {
      lines++; run = 0;
      if (/^\s+$/.test(unit)) continue;   // a break eats the space
    }
    while (n > per) { lines++; n -= per; }
    run += n;
  }
  return lines;
}

/** How tall `text` draws as markdown in a column `width` px wide. `spans`, when given, collects
 *  each fenced block as `{ top, bottom, code }` in pixels from the text's top — which is what
 *  places a copy mark on it and what says which block a click landed in. */
export function markdownHeight(text, width, spans = null) {
  const lines = String(text ?? "").split("\n");
  let h = 0;                    // blocks drawn at a known height: code, tables, gaps
  let para = null;              // the open paragraph, which markdown wraps as one
  let code = false, blank = true;
  let table = false;            // the block just counted was a table
  let item = -1;                // the nesting level of the list item just counted, -1 outside a list

  // Markdown joins the lines of a paragraph and wraps the result, so they are counted together:
  // counting each source line on its own made a hard-wrapped message many lines too tall.
  const close = () => {
    if (!para) return;
    // Backticks stay: wrapped() measures a code span as the wider monospace it is drawn in.
    h += wrapped(para.text.replace(/__/g, ""), para.width, para.fs) * para.lh;
    para = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\t/g, "    ");
    if (/^\s*```/.test(line)) {
      close();
      if (!code && spans) spans.push({ top: h + 6, bottom: 0, code: [] });
      h += code ? 16 : 18;
      if (code && spans && spans.length) spans[spans.length - 1].bottom = h;
      code = !code;
      blank = true;
      continue;
    }
    if (code) {
      if (spans && spans.length) spans[spans.length - 1].code.push(lines[i]);
      h += CODE_LH * codeLines(line, width - 28);
      continue;
    }
    if (!line.trim()) { close(); if (!blank) h += table ? 14 : 10; blank = true; item = -1; table = false; continue; }

    // A table: a frame, then every row as tall as its tallest cell at an even column width.
    if (/^\s*\|/.test(line) && TABLE_SEP.test(lines[i + 1] ?? "")) {
      close();
      if (h > 0) h += 4;          // a table stands a little further off than other blocks
      const rows = [cells(line)];
      let j = i + 2;
      while (j < lines.length && /^\s*\|/.test(lines[j])) rows.push(cells(lines[j++]));
      const cw = tableColumns(rows, width);
      for (const r of rows) h += 11 + LH * Math.max(1, ...r.map((c, k) => wrapped(c.replace(/\*\*|__/g, ""), cw[k] ?? cw[0], BODY)));
      i = j - 1;
      item = -1;
      table = true;
      blank = true;
      continue;
    }

    blank = false;
    const head = /^(#{1,6})\s/.exec(line);
    if (head) {
      close();
      const fs = BODY * [1.75, 1.5, 1.3, 1.15, 1.05, 1][head[1].length - 1];
      h += wrapped(line.slice(head[0].length), width, fs) * Math.round(fs * 1.6) + 10;
      continue;
    }
    const bullet = /^(\s*)([-*+]|\d+\.)\s/.exec(line);
    if (bullet) {
      const level = bullet[1] ? Math.ceil(bullet[1].length / 2) : 0;
      // Measured: items stand 4px apart, but a nested list starts right under its parent; and a
      // list straight under a paragraph is a block of its own, set off like one.
      if (para && item < 0) h += 10;
      close();
      if (item >= 0 && level <= item) h += 4;
      item = level;
      para = { text: line.slice(bullet[0].length), width: width - ITEM * (1 + level), fs: BODY, lh: LH };
      continue;
    }
    if (!para) item = -1;
    const quote = /^>\s?/.test(line);
    if (para && !quote) {
      para.text += " " + line.trim();
      if (/(\\|\s{2})$/.test(line)) close();
      continue;
    }
    close();
    // A line ending in a hard break ("\\" or two spaces) stands as a line of its own.
    if (/(\\|\s{2})$/.test(line)) {
      h += wrapped(line.replace(/^>\s?/, "").replace(/\\$/, "").replace(/__/g, ""), quote ? width - 24 : width, BODY) * LH;
      continue;
    }
    para = { text: line.replace(/^>\s?/, ""), width: quote ? width - 24 : width, fs: BODY, lh: LH };
  }
  close();
  if (spans && code && spans.length) spans[spans.length - 1].bottom = h;   // a fence left open
  return Math.ceil(h) + 6;
}

/** A code row, as markdown again, so the app draws it the way it draws every other fenced block. */
const fence = (row) => "```" + (row.lang ?? "") + "\n" + (row.text ?? "") + "\n```";

const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

/** How wide each column of a table draws. Measured: columns size to their content, not to even
 *  shares — each gets its longest word, then the rest is shared out by how much more it wants. */
function tableColumns(rows, width) {
  const cols = Math.max(1, ...rows.map((r) => r.length));
  const PAD = 8;
  const most = Array(cols).fill(0), least = Array(cols).fill(0);
  for (const r of rows) r.forEach((c, k) => {
    const text = c.replace(/\*\*|__|`/g, "");
    most[k] = Math.max(most[k], textWidth(text, BODY));
    least[k] = Math.max(least[k], ...text.split(/\s+/).map((w) => textWidth(w, BODY)));
  });
  const room = Math.max(cols * 24, width - cols * PAD);
  const want = most.reduce((a, b) => a + b, 0);
  if (want <= room) return most.map((w) => w + 1);
  const floor = least.reduce((a, b) => a + b, 0);
  const extra = most.reduce((a, w, k) => a + (w - least[k]), 0) || 1;
  return most.map((w, k) => Math.max(24, least[k] + Math.max(0, room - floor) * (w - least[k]) / extra));
}

/** "| a | b |" → ["a", "b"] */
function cells(line) {
  return line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
}

// Measuring is the slow part of a redraw, and a long conversation has thousands of rows that do
// not change, so each row's height is kept until its text, its column or its open state does.
const measured = new Map();

export function rowHeight(row, width, open = false) {
  const key = `${row.k}|${row.id}|${width}|${open}`;
  // A code row is measured one way while it waits for its highlighted view and another once it has
  // it (row.view), so that is part of what it is measured by.
  const sig = `${row.text ?? row.calls?.length ?? ""}|${row.view ? 1 : 0}|${row.h ?? ""}`;
  const hit = measured.get(key);
  if (hit && hit.sig === sig && hit.images === row.images) return hit.h;
  if (measured.size > 20000) measured.clear();
  const h = measure(row, width, open);
  measured.set(key, { sig, images: row.images, h });
  return h;
}

function measure(row, width, open) {
  switch (row.k) {
    // Mine sit in their own air: GAP above and GAP extra below doubles the space on both sides.
    case "user": return markdownHeight(typedBreaks(row.text), Math.floor(width * USER_W) - PAD_X) + PAD_Y + GAP * 3 + (row.images ? SMALL * 1.5 : 0);
    case "assistant": return markdownHeight(row.text, width - (row.indent ? ITEM : 0)) + GAP + 4;
    case "code": return (row.view ? codeHeight(row) : markdownHeight(fence(row), width - (row.indent ? ITEM : 0))) + GAP;
    case "tools": return CHIP + GAP + (open ? row.calls.length * CHIP * 0.8 + 8 : 0);
    case "think": return CHIP + GAP + (open ? markdownHeight(row.text, width - PAD_X) + 12 : 0);
    case "busy": return CHIP + GAP;
    case "tail": return TAIL + (row.h ?? 0);
    default: return 30;
  }
}

const SPINNER = "mods/workspace-chrome/spinner.svg";

/** One row's lane: the reading column, centred in the pane. `end` puts its content on the right.
 *  The column is a maximum, not a fixed width: a pane narrower than the measured one still fits.
 *  `room` is extra space above and below, which is what sets a message of the person's own apart
 *  from the agent's on either side of it. */
function lane(width, child, end = false, room = 0) {
  return h_flex().w_full().px(GUTTER).pt(room).pb(GAP + room).justify_center()
    .child(h_flex().w_full().max_w(width).when(end, (el) => el.justify_end()).child(child));
}

// What you typed is shown as typed. Its line breaks stay: markdown would run single ones together,
// so each becomes a hard break. And a "<" is only a character: markdown reads "<svg …>" as HTML
// and drops it, which hid pasted markup entirely. Code — fenced, or between backticks — already
// shows both as they are, so it is left alone.
const literal = (line) => line.split(/(`+[^`]*`+)/).map((part, i) => (i % 2 ? part : part.replace(/</g, "\\<"))).join("");

export function typedBreaks(text) {
  let fenced = false;
  return String(text ?? "").split("\n").map((l, i, all) => {
    const fence = /^\s*(```|~~~)/.test(l);
    if (fence) fenced = !fenced;
    if (fenced || fence) return l;
    const next = all[i + 1];
    const shown = literal(l);
    // Two trailing spaces: this markdown keeps a "\\" break as a visible backslash.
    return next === undefined || !l.trim() || !next.trim() || /^\s*(```|~~~)/.test(next) ? shown : `${shown}  `;
  }).join("\n");
}

function userBubble(t, row, width) {
  return v_flex()
    .max_w(Math.floor(width * USER_W))
    .px(PAD_X / 2).py(PAD_Y / 2).rounded(16)
    .bg(t.accent + "20").text_color(t.foreground)
    .child(TextView.markdown(`md-${row.id}`, typedBreaks(row.text)).text_size(BODY).selectable(true))
    .when(Boolean(row.images), (el) => el.child(div().pt(4).text_size(SMALL).text_color(t.dim)
      .child(row.images === 1 ? "1 image" : `${row.images} images`)));
}

// One folded line for a run of tool calls, opened by a click on the row.
function tools(t, row, width, open) {
  const n = row.calls.length;
  const running = row.calls.some((c) => c.state === "running");
  const failed = row.calls.filter((c) => c.state === "error").length;
  const first = row.calls[0];
  const head = h_flex().w_full().h(CHIP).px(10).gap(7).items_center().rounded(9)
    .bg(box(t)).border_1().border_color(t.border).text_size(SMALL)
    .child(div().w(9).flex_none().text_color(t.dim).child(open ? "▾" : "▸"))
    .child(div().flex_none().font_medium().text_color(t.muted).child(n === 1 ? first.name : `${n} tools`))
    .child(div().flex_1().truncate().text_color(t.dim).child(open ? "" : (first.title || "")))
    .when(running, (el) => el.child(svg(SPINNER).size(11).flex_none().text_color(t.working).spin(900)))
    .when(!running && failed > 0, (el) => el.child(div().flex_none().text_size(SMALL * 0.92).text_color(t.blocked)
      .child(failed === n ? "failed" : `${failed} failed`)));
  const line = (c) => h_flex().h(CHIP * 0.8).gap(7).items_center().pl(26).pr(10).text_size(SMALL * 0.95)
    .child(div().size(5).flex_none().rounded(3)
      .bg(c.state === "error" ? t.blocked : c.state === "running" ? t.working : t.dim))
    .child(div().flex_none().text_color(t.muted).child(c.name))
    .child(div().flex_1().truncate().text_color(t.dim).child(c.title || ""));
  return v_flex().w_full()
    .child(head)
    .when(open, (el) => el.child(v_flex().pt(4).children(row.calls.map(line))));
}

function think(t, row, open) {
  return v_flex().w_full()
    .child(h_flex().w_full().h(CHIP).px(10).gap(7).items_center().rounded(9).text_size(SMALL)
      .bg(box(t)).border_1().border_color(t.border)
      .child(div().w(9).flex_none().text_color(t.dim).child(open ? "▾" : "▸"))
      .child(div().flex_none().font_medium().text_color(t.muted).child("Thought")))
    .when(open, (el) => el.child(div().pt(4).px(10).text_color(t.dim)
      .child(TextView.markdown(`think-${row.id}`, row.text || ""))));
}

/** A row, drawn inside the virtual list: no handlers here — the list reports the clicks. */
/** A fenced block drawn as Herdr's code view (main.js makes its state): highlighted, unwrapped
 *  (a long line scrolls sideways), so its height is its line count exactly. */
export const codeLineHeight = () => Math.round(CODE_FS * EDITOR_LH);
export const codeFontSize = () => CODE_FS;
const EDITOR_LH = 1.65, CODE_PY = 10;   // the view's line height to its font size; padding above and below
// Room the view gets past its lines: its own inner padding and rounding make the content a few
// pixels taller than lines × line height, and a view any shorter than its content scrolls.
const CODE_SLACK = 8;
function codeHeight(row) {
  return String(row.text ?? "").split("\n").length * codeLineHeight() + CODE_PY * 2 + 2;
}
// The view is disabled, so it neither scrolls (it lets the wheel move it past its last line) nor
// takes the click; a clear layer over the whole block shows the link cursor and a faint tint on
// hover, and the click goes through to the row, which copies the block (main.js).
function codeView(t, row, state) {
  const tint = settings()?.dark ? "#ffffff08" : "#0f172a08";
  // The slack under the view comes out of the padding below it, so the code sits evenly in its box.
  return v_flex().relative().w_full().px(12).pt(CODE_PY).pb(CODE_PY - CODE_SLACK).rounded(8).bg(box(t)).border_1().border_color(t.border)
    .child(Editor.new(state).disabled(true).w_full().h(String(row.text ?? "").split("\n").length * codeLineHeight() + CODE_SLACK))
    .when(Boolean(row.lang), (el) => el.child(div().absolute().top(6).right(10).text_size(SMALL * 0.85)
      .text_color(t.dim).child(row.lang)))
    .child(div().id(`code-cover-${row.id}`).absolute().inset_0().rounded(8).cursor_pointer()
      .hover((st) => st.bg(tint)).tooltip("Copy"));
}

export function rowView(row, t, width, open, state = null) {
  switch (row.k) {
    case "user": return lane(width, userBubble(t, row, width), true, GAP);
    case "assistant": return lane(width, v_flex().w_full().text_color(t.foreground).when(Boolean(row.indent), (el) => el.pl(ITEM))
      .child(TextView.markdown(`md-${row.id}`, row.text || "").text_size(BODY).selectable(true)));
    // A row of its own, which is what makes a click on it copy it (main.js).
    case "code": return lane(width, v_flex().w_full().text_color(t.foreground).when(Boolean(row.indent), (el) => el.pl(ITEM))
      .child(state && row.view ? codeView(t, row, state) : TextView.markdown(`md-${row.id}`, fence(row)).text_size(BODY).selectable(true)));
    case "tools": return lane(width, tools(t, row, width, open));
    case "think": return lane(width, think(t, row, open));
    case "tail": return div().h(TAIL + (row.h ?? 0));
    case "busy": return lane(width, h_flex().h(CHIP).gap(8).items_center().text_size(BODY)
      .child(svg(SPINNER).size(13).flex_none().text_color(t.working).spin(900))
      .child(div().text_color(t.muted).child(`${row.word}…`)));
    default: return div().h(30);
  }
}
