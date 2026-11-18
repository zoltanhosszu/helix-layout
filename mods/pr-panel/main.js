// The pull request of the tab on screen, in the side panel beside Files and Changes: its state,
// its checks, its description and the conversation on it, read with `gh` on the agent's machine.
// Which one is the header's to say (mods/work-header publishes it as "header.pr"); a click on a
// check, or on the number, opens that on GitHub.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { exec, shared, theme, settings, window as win } from "herdr";

const PR = "header.pr";       // { url, number, cwd, on }: the pull request the header shows
const FRESH_MS = 30000;       // between looks at one pull request while it is shown
const FIELDS = "number,title,state,isDraft,author,headRefName,baseRefName,body,url,reviewDecision,"
  + "statusCheckRollup,reviews,comments,additions,deletions,changedFiles,createdAt";

// Its state as GitHub draws it: the word, and the colour of its pill.
const STATE = {
  OPEN: ["Open", "#1f883d"], DRAFT: ["Draft", "#6e7781"], MERGED: ["Merged", "#8250df"], CLOSED: ["Closed", "#cf222e"],
};
// The chat's text size (mods/chat/ui.js: 18 on screen, whatever the zoom), so the two read alike.
const body = () => 18 / (Number(settings()?.zoom) || 1);
const MONO = "Menlo";
const SHEET = { light: "#fcfdfe", dark: "#11141c" };   // the chat's own sheet (mods/chat/main.js)
const COLUMN = 860;           // the overview's width at most, about the chat's column
const DIFF_LINES = 400;       // drawn of one file's diff; the rest is GitHub's to show

/** `gh pr diff` as files, each with its lines: "@" a hunk's head, "+", "-" or " ", and the line
 *  numbers on each side. */
function parseDiff(text) {
  const files = [];
  let f = null, oldNo = 0, newNo = 0;
  for (const line of String(text ?? "").split("\n")) {
    if (line.startsWith("diff --git ")) {
      const m = / b\/(.*)$/.exec(line);
      f = { path: m ? m[1] : line.slice(11), add: 0, del: 0, lines: [], note: "" };
      files.push(f);
    } else if (!f) continue;
    else if (line.startsWith("rename to ")) f.path = line.slice(10);
    else if (line.startsWith("Binary files")) f.note = "Binary file";
    else if (line.startsWith("@@")) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
      oldNo = m ? +m[1] : 0; newNo = m ? +m[2] : 0;
      f.lines.push({ kind: "@", text: line });
    } else if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("index ")
      || /^(new|deleted) file mode|^similarity index|^rename from|^old mode|^new mode/.test(line)) continue;
    else if (line.startsWith("+")) { f.add++; f.lines.push({ kind: "+", text: line.slice(1), b: newNo++ }); }
    else if (line.startsWith("-")) { f.del++; f.lines.push({ kind: "-", text: line.slice(1), a: oldNo++ }); }
    else if (line.startsWith(" ")) f.lines.push({ kind: " ", text: line.slice(1), a: oldNo++, b: newNo++ });
  }
  return files;
}

const REVIEW = { APPROVED: ["Approved", "#1f883d"], CHANGES_REQUESTED: ["Changes requested", "#cf222e"],
  REVIEW_REQUIRED: ["Review required", "#9a6700"] };

/** A check as one shape, whichever kind GitHub reports: a run of a workflow, or a commit status. */
function check(c) {
  if (c.__typename === "StatusContext") {
    const s = String(c.state ?? "").toUpperCase();
    return { name: c.context ?? "", url: c.targetUrl ?? "",
      result: s === "SUCCESS" ? "pass" : s === "PENDING" || s === "EXPECTED" ? "wait" : "fail" };
  }
  const done = String(c.status ?? "").toUpperCase() === "COMPLETED";
  const end = String(c.conclusion ?? "").toUpperCase();
  return { name: [c.workflowName, c.name].filter(Boolean).join(" / "), url: c.detailsUrl ?? "",
    result: !done ? "wait" : ["SUCCESS", "NEUTRAL"].includes(end) ? "pass" : end === "SKIPPED" ? "skip" : "fail" };
}
const RESULT = { pass: ["✓", "#1f883d"], fail: ["✕", "#cf222e"], wait: ["●", "#bf8700"], skip: ["–", "#6e7781"] };

function ago(iso) {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (!isFinite(s)) return "";
  if (s < 60) return "just now";
  const [n, unit] = s < 3600 ? [s / 60, "minute"] : s < 86400 ? [s / 3600, "hour"] : s < 2592000 ? [s / 86400, "day"]
    : s < 31536000 ? [s / 2592000, "month"] : [s / 31536000, "year"];
  const k = Math.floor(n);
  return `${k} ${unit}${k === 1 ? "" : "s"} ago`;
}

function openUrl(url) {
  if (!url) return;
  const platform = win()?.platform ?? "macos";
  const argv = platform === "macos" ? ["open", [url]]
    : platform === "windows" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  exec(argv[0], argv[1]).catch(() => {});
}

export default class PrPanel extends View {
  init(_props, cx) {
    this.found = new Map();   // url -> { at, pr, error }
    this.diffs = new Map();   // url -> { at, files, error }
    this.busy = new Set();    // "view|url" or "diff|url" being asked
    this.tab = "overview";    // or "files"
    this.folded = new Set();  // "url|path" of the files closed in the diff
    cx.timer.every(1000, (cx) => this.look(cx));
    this.look(cx);
  }

  look(cx, force = false) {
    const want = shared(PR);
    if (!want?.url) return;
    this.ask(cx, "view", this.found, want, force, ["pr", "view", want.url, "--json", FIELDS],
      (out, was) => ({ pr: JSON.parse(out || "{}") }), (was) => ({ pr: was?.pr ?? null }));
    if (this.tab === "files") {
      this.ask(cx, "diff", this.diffs, want, force, ["pr", "diff", want.url],
        (out) => ({ files: parseDiff(out) }), (was) => ({ files: was?.files ?? null }));
    }
  }

  /** One `gh` question about the pull request, kept FRESH_MS; what was known stays meanwhile. */
  ask(cx, kind, into, want, force, argv, read, keep) {
    const key = `${kind}|${want.url}`;
    if (this.busy.has(key)) return;
    const hit = into.get(want.url);
    if (hit && !force && Date.now() - hit.at < FRESH_MS) return;
    this.busy.add(key);
    cx.spawn(async (cx) => {
      let next = { at: Date.now(), ...keep(hit), error: null };
      try {
        const r = await exec("gh", argv, { cwd: want.cwd || undefined, on: want.on || undefined, timeout: 30000 });
        if (r.code === 0) next = { ...next, ...read(r.stdout, hit) };
        else next.error = (r.stderr ?? "").trim() || "GitHub could not be asked about it.";
      } catch (e) { next.error = String(e?.message ?? e); }
      into.set(want.url, next);
      this.busy.delete(key);
      cx.notify();
    });
  }

  render(cx) {
    const t = theme(), B = body(), S = B * 0.85;
    const want = shared(PR);
    const hit = want?.url ? this.found.get(want.url) : null;
    const pr = hit?.pr;
    const loading = want?.url && (this.busy.has(`view|${want.url}`) || this.busy.has(`diff|${want.url}`));
    const link = (id, text, tip, act) => div().id(id).text_size(S).text_color(t.dim).cursor_pointer()
      .hover((s) => s.text_color(t.foreground)).tooltip(tip).on_click(act).child(text);
    // Overview | Files changed, set like the header's Chat | Terminal.
    const seg = (id, label) => div().id(`pr-tab-${id}`).px(10).h(Math.round(B * 1.6)).flex().items_center().rounded(6)
      .text_size(S).font_medium().cursor_pointer()
      .bg(this.tab === id ? t.selected : "#00000000").text_color(this.tab === id ? t.foreground : t.dim)
      .hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => { this.tab = id; this.look(cx); cx.notify(); })
      .child(label);
    const head = h_flex().h(Math.round(B * 2.8)).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
      .when(!want?.url, (el) => el.child(div().font_semibold().child("Pull request")))
      .when(Boolean(want?.url), (el) => el
        .child(h_flex().gap(2).child(seg("overview", "Overview"))
          .child(seg("files", pr?.changedFiles != null ? `Files changed · ${pr.changedFiles}` : "Files changed"))))
      .child(div().flex_1())
      .when(Boolean(want?.url), (el) => el
        .child(link("pr-refresh", loading ? "Loading…" : "↻", "Refresh", (_e, cx) => { this.look(cx, true); cx.notify(); }))
        .child(link("pr-open", `#${want.number ?? ""} ↗`, "Open on GitHub", () => openUrl(want.url))));
    const note = (text) => div().p(14).text_size(S).text_color(t.dim).child(text);
    let content;
    if (!want?.url) content = note("This tab's branch has no pull request.");
    else if (this.tab === "files") {
      const d = this.diffs.get(want.url);
      content = d?.files ? this.files(t, want.url, d.files) : note(d?.error ?? "Loading the diff…");
    } else content = pr ? this.details(t, pr) : note(hit?.error ?? "Loading…");
    // A third half of the main area, beside Chat and Terminal (the header's control), on the same
    // sheet as the conversation and with its column: the diff alone takes the whole width.
    return v_flex().id("pr-panel").size_full().min_h(0).overflow_hidden()
      .bg(settings()?.dark ? SHEET.dark : SHEET.light).text_color(t.foreground).text_size(B)
      .rounded_tl(12).rounded_tr(11).rounded_bl(12).rounded_br(11)
      .child(head)
      .child(div().relative().flex_1().min_h(0)
        .child(v_flex().id(`pr-scroll-${this.tab}`).absolute().inset_0().overflow_y_scroll().items_center()
          .child(div().w_full().max_w(this.tab === "files" ? 1400 : COLUMN).child(content))));
  }

  /** The diff, a file at a time: its path and counts, a click folding it, and its lines. */
  files(t, url, files) {
    const B = body(), S = B * 0.85, C = B * 0.72, LH = Math.round(C * 1.6);
    if (!files.length) return div().p(14).text_size(S).text_color(t.dim).child("No changes.");
    const num = (n) => div().w(Math.round(C * 3)).flex_none().pr(6).text_right().text_color(t.dim).child(n == null ? "" : String(n));
    const row = (l) => l.kind === "@"
      ? div().w_full().h(LH).flex_none().px(8).flex().items_center().truncate().bg(t.raised).text_color(t.dim).child(l.text)
      : h_flex().w_full().h(LH).flex_none()
        .when(l.kind === "+", (e) => e.bg(t.ansi2 + "22")).when(l.kind === "-", (e) => e.bg(t.ansi1 + "22"))
        .child(num(l.a)).child(num(l.b))
        .child(div().w(Math.round(C)).flex_none().text_color(l.kind === "+" ? t.ansi2 : l.kind === "-" ? t.ansi1 : t.dim).child(l.kind))
        .child(div().flex_1().min_w(0).whitespace_nowrap().overflow_hidden().child(l.text.replace(/\t/g, "    ") || " "));
    const card = (f, i) => {
      const key = `${url}|${f.path}`, open = !this.folded.has(key);
      const shown = f.lines.slice(0, DIFF_LINES);
      return v_flex().w_full().flex_none().rounded(8).overflow_hidden().border_1().border_color(t.border)
        .child(h_flex().id(`pr-file-${i}`).h(Math.round(B * 2.2)).px(10).gap(8).items_center().cursor_pointer()
          .bg(t.raised).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { open ? this.folded.add(key) : this.folded.delete(key); cx.notify(); })
          .child(div().w(12).flex_none().text_size(S).text_color(t.dim).child(open ? "▾" : "▸"))
          .child(div().flex_1().min_w(0).truncate().text_size(S).font_medium().child(f.path))
          .child(div().flex_none().text_size(S).text_color("#1f883d").child(`+${f.add}`))
          .child(div().flex_none().text_size(S).text_color("#cf222e").child(`−${f.del}`)))
        .when(open, (el) => el.child(v_flex().w_full().py(2).font_family(MONO).text_size(C).border_t(1).border_color(t.border)
          .when(Boolean(f.note) && !f.lines.length, (e) => e.child(div().p(8).text_color(t.dim).child(f.note)))
          .children(shown.map(row))
          .when(f.lines.length > shown.length, (e) => e.child(div().p(8).text_color(t.dim)
            .child(`${f.lines.length - shown.length} more lines: open the pull request on GitHub to see them.`)))));
    };
    return v_flex().w_full().p(10).gap(10).children(files.map(card));
  }

  details(t, pr) {
    const [word, colour] = STATE[pr.isDraft ? "DRAFT" : String(pr.state ?? "").toUpperCase()] ?? [pr.state, t.dim];
    const B = body(), S = B * 0.85;
    const section = (title, ...kids) => v_flex().px(14).py(12).gap(8).border_t(1).border_color(t.border)
      .child(div().text_size(B * 0.7).font_semibold().text_color(t.dim).child(title.toUpperCase()))
      .children(kids);
    const pill = (text, bg) => div().flex_none().px(10).h(Math.round(B * 1.5)).flex().items_center().rounded(Math.round(B * 0.75)).bg(bg)
      .text_size(S).font_semibold().text_color("#ffffff").child(text);

    // The title and where it goes.
    const top = v_flex().px(14).py(12).gap(8)
      .child(div().text_size(B * 1.25).font_semibold().child(pr.title ?? ""))
      .child(h_flex().gap(8).items_center().flex_wrap()
        .child(pill(word, colour))
        .when(Boolean(REVIEW[pr.reviewDecision]), (el) => el.child(div().text_size(S).font_semibold()
          .text_color(REVIEW[pr.reviewDecision][1]).child(REVIEW[pr.reviewDecision][0]))))
      .child(div().text_size(S).text_color(t.muted)
        .child(`${pr.author?.login ?? "Someone"} ${pr.state === "MERGED" ? "merged" : pr.state === "CLOSED" ? "wanted to merge"
          : "wants to merge"} ${pr.headRefName} into ${pr.baseRefName} · opened ${ago(pr.createdAt)}`))
      .child(h_flex().gap(10).text_size(S)
        .child(div().text_color("#1f883d").child(`+${pr.additions ?? 0}`))
        .child(div().text_color("#cf222e").child(`−${pr.deletions ?? 0}`))
        .child(div().text_color(t.dim).child(`${pr.changedFiles ?? 0} file${pr.changedFiles === 1 ? "" : "s"}`)));

    const checks = (pr.statusCheckRollup ?? []).map(check);
    const failing = checks.filter((c) => c.result === "fail").length;
    const waiting = checks.filter((c) => c.result === "wait").length;
    const summary = !checks.length ? "" : failing ? `${failing} failing` : waiting ? `${waiting} running` : "All passed";
    const checkRows = checks.map((c, i) => h_flex().id(`pr-check-${i}`).gap(8).items_center().h(Math.round(B * 1.7)).px(6).mx(-6).rounded(6)
      .when(Boolean(c.url), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => openUrl(c.url)))
      .child(div().w(Math.round(B)).flex_none().text_color(RESULT[c.result][1]).font_semibold().child(RESULT[c.result][0]))
      .child(div().flex_1().min_w(0).truncate().child(c.name)));

    // The conversation: comments and reviews, oldest first, as GitHub lists them.
    const said = [
      ...(pr.comments ?? []).map((c) => ({ who: c.author?.login, at: c.createdAt, body: c.body, what: "" })),
      ...(pr.reviews ?? []).filter((r) => r.body || r.state !== "COMMENTED")
        .map((r) => ({ who: r.author?.login, at: r.submittedAt, body: r.body,
          what: r.state === "APPROVED" ? "approved" : r.state === "CHANGES_REQUESTED" ? "requested changes" : "reviewed" })),
    ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const comment = (c, i) => v_flex().gap(4)
      .child(h_flex().gap(6).items_center().text_size(S)
        .child(div().font_semibold().child(c.who ?? "someone"))
        .when(Boolean(c.what), (el) => el.child(div().text_color(t.muted).child(c.what)))
        .child(div().text_color(t.dim).child(ago(c.at))))
      .when(Boolean(String(c.body ?? "").trim()), (el) => el.child(
        TextView.markdown(`pr-c-${i}`, c.body).text_size(B).selectable(true)));

    return v_flex().w_full()
      .child(top)
      .when(checks.length > 0, (el) => el.child(section(`Checks · ${summary}`, ...checkRows)))
      .child(section("Description", String(pr.body ?? "").trim()
        ? TextView.markdown(`pr-body-${pr.number}`, pr.body).text_size(B).selectable(true)
        : div().text_size(S).text_color(t.dim).child("No description.")))
      .child(section(said.length ? `Conversation · ${said.length}` : "Conversation",
        ...(said.length ? said.map(comment) : [div().text_size(S).text_color(t.dim).child("No comments yet.")])));
  }
}
