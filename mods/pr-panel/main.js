// The pull request of the tab on screen, in the main area beside Chat and Terminal: its state,
// its checks, its description and the conversation on it, read with `gh` on the agent's machine.
// Which one is the header's to say (mods/work-header publishes it as "header.pr"); a click on a
// check, or on the number, opens that on GitHub. With the "changes" prop, the same half shows the
// branch's own changes instead (the header's Changes, "header.diff"), pull request or not.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { exec, shared, theme, settings, props } from "herdr";

const PR = "header.pr";       // { url, number, cwd, on }: the pull request the header shows
const FRESH_MS = 30000;       // between looks at one pull request while it is shown
const LOCAL_MS = 5000;        // between looks at a branch's own changes, which move as the agent works
const DIFF = "header.diff";   // { cwd, on }: the checkout whose changes the Changes half shows

// The branch's changes: everything since it left the default branch, committed or not, then the
// files git does not track yet (the first 50) — or, with a branch as "$0" (one no folder has
// checked out), that branch's commits. The first line names the base it is measured from.
const LOCAL = String.raw`
base=$(git rev-parse --abbrev-ref origin/HEAD 2>/dev/null)
if [ -z "$base" ] || [ "$base" = origin/HEAD ]; then
  for b in main master; do git rev-parse -q --verify "$b" >/dev/null && base=$b && break; done
fi
echo "BASE $base" | sed "s#BASE origin/#BASE #"
if [ -n "$0" ]; then
  mb=$(git merge-base "$0" "$base") || exit 1
  git -c core.quotepath=off diff --no-color --no-ext-diff "$mb" "$0" || exit 1
  exit 0
fi
mb=$(git merge-base HEAD "$base" 2>/dev/null || git rev-parse HEAD) || exit 1
git -c core.quotepath=off diff --no-color --no-ext-diff "$mb" || exit 1
git ls-files --others --exclude-standard | head -n 50 | while IFS= read -r f; do
  git diff --no-color --no-index -- /dev/null "$f"
done
exit 0
`;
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
const PICKED = "#2f6fed33";   // a picked diff row, over its own green or red
const COLUMN = 860;           // the pull request's width at most, about the chat's column
const DIFF_LINES = 400;       // drawn of one file's diff; the rest is GitHub's to show

/** A `git diff` as files, each with its lines: "@" a hunk's head, "+", "-" or " ", and the line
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


const localId = (l) => `local|${l.on ?? ""}|${l.cwd}|${l.ref ?? ""}`;

export default class PrPanel extends View {
  init(_props, cx) {
    this.found = new Map();   // url -> { at, pr, error }
    this.diffs = new Map();   // checkout -> { at, files, base, error }: the Changes half's diff
    this.busy = new Set();    // "view|url" or "diff|checkout" being asked
    this.folded = new Set();  // "url|path" of the files closed in the diff
    this.sel = null;          // { key: "url|path", from, to }: the diff rows picked, as indexes
    this.dragging = false;
    this.lineText = new Map(); // "url|path" -> its rows as drawn, for copying what is picked
    this.handle = cx.focus_handle();
    cx.timer.every(1000, (cx) => this.look(cx));
    this.look(cx);
  }

  look(cx, force = false) {
    if (this.changes()) {
      // The branch's own changes, from its checkout.
      const local = shared(DIFF);
      if (!local?.cwd) return;
      this.ask(cx, "diff", this.diffs, { ...local, id: localId(local) }, force, ["sh", ["-c", LOCAL, local.ref ?? ""]], LOCAL_MS,
        (out) => ({ files: parseDiff(out), base: /^BASE (.*)$/m.exec(out)?.[1] ?? "" }),
        (was) => ({ files: was?.files ?? null, base: was?.base ?? "" }));
      return;
    }
    const want = shared(PR);
    if (!want?.url) return;
    const pr = { ...want, id: want.url };
    this.ask(cx, "view", this.found, pr, force, ["gh", ["pr", "view", want.url, "--json", FIELDS]], FRESH_MS,
      (out, was) => ({ pr: JSON.parse(out || "{}") }), (was) => ({ pr: was?.pr ?? null }));
  }

  /** One question about the pull request (or the checkout), kept `fresh` ms; what was known stays
   *  meanwhile. */
  ask(cx, kind, into, want, force, [cmd, argv], fresh, read, keep) {
    const key = `${kind}|${want.id}`;
    if (this.busy.has(key)) return;
    const hit = into.get(want.id);
    if (hit && !force && Date.now() - hit.at < fresh) return;
    this.busy.add(key);
    cx.spawn(async (cx) => {
      let next = { at: Date.now(), ...keep(hit), error: null };
      try {
        const r = await exec(cmd, argv, { cwd: want.cwd || undefined, on: want.on || undefined, timeout: 30000 });
        if (r.code === 0) next = { ...next, ...read(r.stdout, hit) };
        else next.error = (r.stderr ?? "").trim() || (cmd === "gh" ? "GitHub could not be asked about it." : "git could not read the changes.");
      } catch (e) { next.error = String(e?.message ?? e); }
      into.set(want.id, next);
      this.busy.delete(key);
      cx.notify();
    });
  }

  /** Whether this is the Changes half rather than the pull request's. */
  changes() { return Boolean(props()?.changes); }

  render(cx) {
    const t = theme(), B = body(), S = B * 0.85;
    if (this.changes()) return this.localView(t);
    const want = shared(PR);
    const hit = want?.url ? this.found.get(want.url) : null;
    const pr = hit?.pr;
    const loading = want?.url && this.busy.has(`view|${want.url}`);
    const link = (id, text, tip, act) => div().id(id).text_size(S).text_color(t.dim).cursor_pointer()
      .hover((s) => s.text_color(t.foreground)).tooltip(tip).on_click(act).child(text);
    const head = h_flex().h(Math.round(B * 2.8)).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
      .child(div().text_size(S).font_semibold().child("Pull request"))
      .child(div().flex_1())
      .when(Boolean(want?.url), (el) => el
        .child(link("pr-refresh", loading ? "Loading…" : "↻", "Refresh", (_e, cx) => { this.look(cx, true); cx.notify(); }))
        .child(link("pr-open", `#${want.number ?? ""} ↗`, "Open on GitHub", (_e, cx) => cx.open_url(want.url))));
    const note = (text) => div().p(14).text_size(S).text_color(t.dim).child(text);
    let content;
    if (!want?.url) content = note("This tab's branch has no pull request.");
    else content = pr ? this.details(t, pr) : note(hit?.error ?? "Loading…");
    return this.sheet(t, head, content, COLUMN);
  }

  /** A third half of the main area, beside Chat and Terminal (the header's control), on the same
   *  sheet as the conversation and with its column: a diff alone takes the whole width. */
  sheet(t, head, content, width) {
    return v_flex().id("pr-panel").size_full().min_h(0).overflow_hidden()
      .track_focus(this.handle)
      .on_mouse_up("left", () => { this.dragging = false; })
      .on_key_down((e, cx) => {
        if (e.keystroke === "cmd-c" && this.sel) { this.copyPicked(cx); cx.stop_propagation(); }
        else if (e.keystroke === "escape" && this.sel) { this.sel = null; cx.notify(); cx.stop_propagation(); }
      })
      .bg(settings()?.dark ? SHEET.dark : SHEET.light).text_color(t.foreground).text_size(body())
      .rounded_tl(12).rounded_tr(11).rounded_bl(12).rounded_br(11)
      .child(head)
      .child(div().relative().flex_1().min_h(0)
        .child(v_flex().id("pr-scroll").absolute().inset_0().overflow_y_scroll().items_center()
          .child(div().w_full().max_w(width).child(content))));
  }

  /** The picked rows' text, as the file has it: without the +/− column or the line numbers. */
  copyPicked(cx) {
    const lines = this.lineText.get(this.sel.key) ?? [];
    const [a, b] = [Math.min(this.sel.from, this.sel.to), Math.max(this.sel.from, this.sel.to)];
    const text = lines.slice(a, b + 1).map((l) => l.text).join("\n");
    cx.write_to_clipboard(text);
  }

  /** Changes: the branch's own changes since the default branch, as the
   *  pull request's files on GitHub would show them. */
  localView(t) {
    const B = body(), S = B * 0.85;
    const local = shared(DIFF);
    const id = local?.cwd ? localId(local) : null;
    const d = id ? this.diffs.get(id) : null;
    const loading = id && this.busy.has(`diff|${id}`);
    const add = (d?.files ?? []).reduce((n, f) => n + f.add, 0), del = (d?.files ?? []).reduce((n, f) => n + f.del, 0);
    const head = h_flex().h(Math.round(B * 2.8)).flex_none().px(14).gap(10).items_center().border_b(1).border_color(t.border)
      .child(div().text_size(S).font_semibold().child(d?.files ? `Changes · ${d.files.length}` : "Changes"))
      .when(Boolean(d?.base), (el) => el.child(div().text_size(S).text_color(t.dim).child(local?.ref ? `${local.ref} against ${d.base}` : `against ${d.base}`)))
      .when(Boolean(d?.files?.length), (el) => el
        .child(div().text_size(S).text_color("#1f883d").child(`+${add}`))
        .child(div().text_size(S).text_color("#cf222e").child(`−${del}`)))
      .child(div().flex_1())
      .when(Boolean(id), (el) => el.child(div().id("pr-refresh").text_size(S).text_color(t.dim).cursor_pointer()
        .hover((s) => s.text_color(t.foreground)).tooltip("Refresh")
        .on_click((_e, cx) => { this.look(cx, true); cx.notify(); }).child(loading ? "Loading…" : "↻")));
    const note = (text) => div().p(14).text_size(S).text_color(t.dim).child(text);
    const content = !id ? note("This tab is not in a git checkout.")
      : d?.files ? this.files(t, id, d.files) : note(d?.error ?? "Loading the diff…");
    return this.sheet(t, head, content, 1400);
  }

  /** The diff, a file at a time: its path and counts, a click folding it, and its lines. */
  files(t, url, files) {
    const B = body(), S = B * 0.85, C = B * 0.72, LH = Math.round(C * 1.6);
    if (!files.length) return div().p(14).text_size(S).text_color(t.dim).child("No changes.");
    const num = (n) => div().w(Math.round(C * 3)).flex_none().pr(6).text_right().text_color(t.dim).child(n == null ? "" : String(n));
    // Rows are picked a whole line at a time: press and drag across them (Shift extends), then ⌘C.
    const picked = (key, i) => this.sel?.key === key && i >= Math.min(this.sel.from, this.sel.to) && i <= Math.max(this.sel.from, this.sel.to);
    const grab = (el, key, i) => el.id(`pr-l-${key}-${i}`)
      .on_mouse_down("left", (e, cx) => {
        this.handle.focus();
        this.sel = e?.modifiers?.shift && this.sel?.key === key ? { ...this.sel, to: i } : { key, from: i, to: i };
        this.dragging = true;
        cx.notify();
      })
      .on_mouse_move((_e, cx) => {
        if (!this.dragging || this.sel?.key !== key || this.sel.to === i) return;
        this.sel = { ...this.sel, to: i };
        cx.notify();
      });
    const row = (l, i, key) => grab(l.kind === "@"
      ? div().w_full().h(LH).flex_none().px(8).flex().items_center().truncate().bg(picked(key, i) ? PICKED : t.raised).text_color(t.dim).child(l.text)
      : h_flex().w_full().h(LH).flex_none()
        .when(l.kind === "+", (e) => e.bg(t.ansi2 + "22")).when(l.kind === "-", (e) => e.bg(t.ansi1 + "22"))
        .when(picked(key, i), (e) => e.bg(PICKED))
        .child(num(l.a)).child(num(l.b))
        .child(div().w(Math.round(C)).flex_none().text_color(l.kind === "+" ? t.ansi2 : l.kind === "-" ? t.ansi1 : t.dim).child(l.kind))
        .child(div().flex_1().min_w(0).whitespace_nowrap().overflow_hidden().child(l.text.replace(/\t/g, "    ") || " ")), key, i);
    const card = (f, i) => {
      const key = `${url}|${f.path}`, open = !this.folded.has(key);
      const shown = f.lines.slice(0, DIFF_LINES);
      this.lineText.set(key, shown);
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
          .children(shown.map((l, j) => row(l, j, key)))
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
      .when(Boolean(c.url), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => cx.open_url(c.url)))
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
