// How a row is drawn, and how tall it is before it is drawn.
//
// The feed is a virtual list, so every row's height has to be known up front. The guess leans
// high: a tall guess leaves a little space under a message, a short one cuts it off.

import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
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
// Solid in light mode too: the layout makes the theme's canvas see-through for the window's blur
// (layouts/Helix.json), so this is the light theme's own canvas colour.
export const box = (t) => (settings()?.dark ? "#1c202b" : "#fafaf9");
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
function codeLines(line, width, ch = BODY * BLOCK_CH) {
  const per = Math.max(8, Math.floor(width / ch));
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
  let carry = 0;                // the text width of an item whose line just broke: its next line is its own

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
    if (!line.trim()) { close(); if (!blank) h += table ? 14 : 10; blank = true; item = -1; table = false; carry = 0; continue; }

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

    // A rule ("---", "***", "___" on a line of its own) stands as a block of its own; under a line
    // of text, "---" or "===" instead makes that text a heading (setext).
    const rule = /^\s*([-*_=])(\s*\1){2,}\s*$/.test(line) || /^\s*=+\s*$/.test(line);
    if (rule && para && item < 0 && /^\s*[-=]/.test(line)) {
      const fs = BODY * (/^\s*=/.test(line) ? 1.75 : 1.5);
      h += wrapped(para.text, width, fs) * Math.round(fs * 1.6) + 10;
      para = null;
      blank = false;
      continue;
    }
    if (rule && !/^\s*=/.test(line)) {
      close();
      h += LH;
      item = -1;
      blank = false;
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
      // An item ending in a hard break ("\\" or two spaces) ends its line there: what follows is
      // a line of its own within the item, not more of this one.
      if (/(\\|\s{2})$/.test(line)) { const w = para.width; close(); para = null; carry = w; }
      continue;
    }
    // A line straight under an item's broken line is still that item's, at its indent.
    if (!para && carry) { para = { text: line.trim(), width: carry, fs: BODY, lh: LH }; if (!/(\\|\s{2})$/.test(line)) carry = 0; else { close(); para = null; } continue; }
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
  const sig = `${row.text ?? row.calls?.length ?? ""}|${row.h ?? ""}`;
  const hit = measured.get(key);
  const images = `${row.images ?? 0}|${row.pics?.length ?? 0}`;
  if (hit && hit.sig === sig && hit.images === images) return hit.h;
  if (measured.size > 20000) measured.clear();
  const h = measure(row, width, open);
  measured.set(key, { sig, images, h });
  return h;
}

function measure(row, width, open) {
  switch (row.k) {
    // Mine sit in their own air: GAP above and GAP extra below doubles the space on both sides.
    case "user": return (rich(row.text) ? Math.ceil(richHeight(row.text, Math.floor(width * USER_W) - PAD_X)) + 6
      : markdownHeight(typedBreaks(row.text), Math.floor(width * USER_W) - PAD_X)) + PAD_Y + GAP * 3 + (row.images ? SMALL * 1.5 : 0)
      + (row.pics?.length ? THUMB_H + (row.text ? 8 : 0) : 0) - (row.pics?.length && !row.text ? LH : 0);
    case "assistant": return markdownHeight(row.text, width - (row.indent ? ITEM : 0)) + GAP + 4;
    case "code": return codeBlockHeight(row, width - (row.indent ? ITEM : 0)) + GAP;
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
// A line that is only dashes, equals signs, underscores or stars ("---") is kept as typed too:
// markdown would draw it as a rule, or turn the line above it into a heading.
const RULE_LINE = /^(\s*)([-=_*])(?=(?:\s*\2){2,}\s*$)/;
const literal = (line) => line.replace(RULE_LINE, "$1\\$2").split(/(`+[^`]*`+)/)
  .map((part, i) => (i % 2 ? part : part.replace(/</g, "\\<"))).join("");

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

// A message of the person's with `code` or a /command in it is drawn here rather than by the
// markdown renderer, so those look as they did in the reply box: `code` a monospace chip in orange,
// a /command in blue. Its lines are as typed (markdown's lists and the like are not drawn), each
// word an item that wraps on its own, and a fenced block in it monospace. Others stay markdown.
const TOKEN = /(`[^`\n]+`|(?<=^|\s)\/[\w.:-]+(?=\s|$))/;
const INK = { light: "#c2410c", dark: "#fb923c" }, BLUE = { light: "#2563eb", dark: "#60a5fa" };
const rich = (text) => TOKEN.test(String(text ?? ""));
const nbsp = (s) => s.replace(/ /g, "\u00a0");

/** The lines of a rich message: { kind: "text" | "code" | "blank", line }, fence markers dropped. */
function richLines(text) {
  const out = [];
  let fenced = false;
  for (const line of String(text ?? "").replace(/\n+$/, "").split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; continue; }
    out.push({ kind: fenced ? "code" : line.trim() ? "text" : "blank", line });
  }
  return out;
}

function richHeight(text, width) {
  return richLines(text).reduce((h, l) => h + (l.kind === "code"
    ? codeLines(l.line.replace(/\t/g, "  "), width, CODE_FS * MONO_CH) * CODE_LH
    : l.kind === "blank" ? LH : wrapped(l.line, width, BODY) * LH), 0);
}

function richText(t, text) {
  const dark = settings()?.dark;
  const line = (l) => {
    if (l.kind === "blank") return div().h(LH);
    if (l.kind === "code") {
      return div().w_full().font_family("Menlo").text_size(CODE_FS).line_height(`${CODE_LH}px`)
        .child(l.line.replace(/\t/g, "  ").replace(/^ +/, (m) => "\u00a0".repeat(m.length)) || "\u00a0");
    }
    // Words, each with the space after it, so the line breaks between them as text would.
    const parts = l.line.split(TOKEN).filter((p) => p !== "");
    const items = [];
    for (const p of parts) {
      if (p.startsWith("`") && p.endsWith("`") && p.length > 1) {
        items.push(div().flex_none().px(4).rounded(4).bg(t.hover).font_family("Menlo").text_size(BODY * 0.9)
          .text_color(dark ? INK.dark : INK.light).child(p.replace(/`/g, "")));
      } else if (/^\/[\w.:-]+$/.test(p)) {
        items.push(div().flex_none().text_color(dark ? BLUE.dark : BLUE.light).child(p));
      } else {
        for (const w of p.match(/\s*\S+\s*|\s+/g) ?? []) items.push(div().flex_none().child(nbsp(w)));
      }
    }
    return h_flex().w_full().flex_wrap().items_center().line_height(`${LH}px`).children(items);
  };
  return v_flex().w_full().text_size(BODY).children(richLines(text).map(line));
}

// The images that went with a message, at a size that shows what they are, in a row of their own.
const THUMB_H = 120, THUMB_W = 160;

// A message of the person's sits on a light grey (in the dark, the reply box's own fill).
const BUBBLE = { light: "#eef0f3", dark: "#1c202b" };

function userBubble(t, row, width) {
  return v_flex()
    .max_w(Math.floor(width * USER_W))
    .px(PAD_X / 2).py(PAD_Y / 2).rounded(16)
    .bg(settings()?.dark ? BUBBLE.dark : BUBBLE.light).text_color(t.foreground)
    .when(Boolean(row.text), (el) => el.child(rich(row.text) ? richText(t, row.text)
      : TextView.markdown(`md-${row.id}`, typedBreaks(row.text)).text_size(BODY).selectable(true)))
    .when(Boolean(row.pics?.length), (el) => el.child(h_flex().gap(6).when(Boolean(row.text), (r) => r.pt(8))
      .children(row.pics.map((src) => div().w(THUMB_W).h(THUMB_H).flex_none().rounded(10).overflow_hidden()
        .child(image(src).size_full())))))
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
// A fenced block, drawn here rather than by the markdown renderer, so it matches the rest of the
// chat: the reply box's fill and border, rounded like the tool rows, a slim header with the
// language and Copy, and the code in monospace under it, wrapped, its indentation kept. A click
// anywhere on it copies it (main.js); "Copied" stands in for Copy a moment after.
const CODE_HEAD = 30, CODE_PAD_X = 14, CODE_PAD_Y = 10;
// Menlo's advance is 0.602 of its size; a little more, so a line counted as fitting does.
const MONO_CH = 0.61;
const codeLinesOf = (row) => String(row.text ?? "").replace(/\n+$/, "").split("\n");
function codeBlockHeight(row, width) {
  const inner = width - CODE_PAD_X * 2 - 2;
  const lines = codeLinesOf(row).reduce((n, l) => n + codeLines(l.replace(/\t/g, "  "), inner, CODE_FS * MONO_CH), 0);
  return CODE_HEAD + 1 + CODE_PAD_Y * 2 + lines * CODE_LH + 2;
}
function codeBlock(t, row, copied) {
  const shown = (l) => l.replace(/\t/g, "  ").replace(/^ +/, (m) => "\u00a0".repeat(m.length)) || "\u00a0";
  return v_flex().id(`code-${row.id}`).w_full().rounded(10).overflow_hidden().bg(box(t))
    .border_1().border_color(t.border).cursor_pointer().hover((st) => st.border_color(t.dim))
    .child(h_flex().h(CODE_HEAD).flex_none().px(CODE_PAD_X - 2).items_center().justify_between()
      .border_b(1).border_color(t.border).text_size(SMALL * 0.92)
      .child(div().text_color(t.dim).child(row.lang || "code"))
      .child(div().text_color(copied ? t.foreground : t.dim).child(copied ? "Copied" : "Copy")))
    .child(v_flex().px(CODE_PAD_X).py(CODE_PAD_Y).font_family("Menlo").text_size(CODE_FS).line_height(`${CODE_LH}px`)
      .text_color(t.foreground)
      .children(codeLinesOf(row).map((l) => div().w_full().child(shown(l)))));
}

export function rowView(row, t, width, open, copied = false) {
  switch (row.k) {
    case "user": return lane(width, userBubble(t, row, width), true, GAP);
    case "assistant": return lane(width, v_flex().w_full().text_color(t.foreground).when(Boolean(row.indent), (el) => el.pl(ITEM))
      .child(TextView.markdown(`md-${row.id}`, row.text || "").text_size(BODY).selectable(true)));
    // A row of its own, which is what makes a click on it copy it (main.js).
    case "code": return lane(width, v_flex().w_full().when(Boolean(row.indent), (el) => el.pl(ITEM))
      .child(codeBlock(t, row, copied)));
    case "tools": return lane(width, tools(t, row, width, open));
    case "think": return lane(width, think(t, row, open));
    case "tail": return div().h(TAIL + (row.h ?? 0));
    case "busy": return lane(width, h_flex().h(CHIP).gap(8).items_center().text_size(BODY)
      .child(svg(SPINNER).size(13).flex_none().text_color(t.working).spin(900))
      .child(div().text_color(t.muted).child(`${row.word}…`)));
    default: return div().h(30);
  }
}
