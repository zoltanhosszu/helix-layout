// Workspace spaces: stable colored avatars, worktrees under their checkout,
// grouped by machine when more than one is known. After a space's name, the repo
// its first terminal is in now, only where unusual: branch, ahead/behind. Agent state lives in the agents list, not here. Click to
// switch, right-click for its menu, drag to reorder.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, agents, machines, panes, focused, run, openOverlay, exec, hc, appHome, theme, setAgentOrder, shared, setShared, watchFolder, window, layout } from "herdr";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}
const rowHeight = ({ tree }) => (tree ? 32 : 34);
// One row's geometry, shared by a space and the agents under it: the name starts past the icon,
// and an agent's dot sits centred under that icon with its name on the space's own text edge.
const ROW_PX = 12, AVATAR = 18, NAME_GAP = 9, DOT = 6;
const BADGE = 14;   // the "needs you" square, in the avatar's column
const NEEDS_BG = "#2e1a28", NEEDS_HOVER = "#3b2133";   // a row waiting on you, and that row hovered
const MACHINE_GAP = 20, GROUP_GAP = 10;   // between machines, and between the spaces under one
const ROW_RADIUS = 8;                     // every row in the list, so hover and selection match
const NAME_X = ROW_PX + AVATAR + NAME_GAP;
const DOT_X = ROW_PX + (AVATAR - DOT) / 2;
// Programs that are an agent even when they report no status (see lookRunning).
// The quiet toast over Herdr's, when they differ; then the -edited copies Herdr made of it, which
// are the quiet one each time (anything else in such a folder is left alone).
const QUIET_TOASTS = `cmp -s "$0/spaces-favicon/quiet-toast.js" "$0/toast/main.js" || cp "$0/spaces-favicon/quiet-toast.js" "$0/toast/main.js"; `
  + `for d in "$0"/toast-edited*; do [ -d "$d" ] && cmp -s "$d/main.js" "$0/spaces-favicon/quiet-toast.js" && rm -rf "$d"; done; exit 0`;
const AGENT_RUN = /^(claude|codex|aider|pi|goose|amp|cursor-agent)$/;
const LOOK_MS = 10000;   // how often a terminal that is no agent is asked about again
const BUSY_MS = 2000;    // how often one that is has its title looked at again
// An agent that reports no status still says it is thinking in its terminal's title: Claude Code
// spins a quarter circle at the head of it for as long as a turn runs, and drops it when the turn
// ends. The screen says so too, but it scrolls and the echo of a command can fake it — the title
// is one short string that cannot.
const TITLE_SPIN = /^[\u25d0-\u25d3]/;
// Statusless agents with a turn in flight, for the rows here and the window header.
const WORKING = "chat.working";
// And which program each of them turned out to be, for the footer's "Claude".
const PROGRAMS = "chat.programs";
// Agents whose finished turn has already been read in a chat half (see lookSeen). The work
// header reads the same list, so the two agree on which dots are still worth showing.
const SEEN = "chat.seen";
const RAIL_CELL = 32;
const railCell = (el) => h_flex().flex_none().justify_center().child(el);
const where = (s, ps) => JSON.stringify([s.machine ?? null, place(s, ps)]);
// A tab has a folder of its own — tabs of one space often sit in different worktrees — so its
// branch is looked up under its terminal's live folder, not the space's.
const tabWhere = (s, c, ps) => {
  const cwd = ps.find((p) => p.tab === c.id && p.cwd)?.cwd;
  return cwd ? JSON.stringify([s.machine ?? null, cwd]) : null;
};
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
// The sidebar wears a palette of its own: the deep navy of the reference, rather than whatever
// chrome the app's theme gives the rest of the window. Only the names the sidebar paints with are
// replaced — a status colour (working, blocked, done) still comes from the theme, so an agent
// means the same thing on both sides of the window.
const SIDE = {
  chrome: "#111729", background: "#111729", surface: "#161d31", raised: "#1a2234",
  popover: "#161d31", hover: "#1a2234", selected: "#20293a",
  border: "#1e2639", input: "#2a3349",
  foreground: "#edf2f7", muted: "#9ca2b5", dim: "#6d7385",
  idle: "#6d7385", unknown: "#4a5468",
};
const skin = () => ({ ...theme(), ...SIDE });


// A space that is a web app wears its own favicon in the list. The file is looked for in the
// places a web app keeps one, copied into this mod's folder under the app's home (what `image`
// can read), and remembered so each folder is looked at once.
const ICONS = "data/spaces-favicon";
const CANDIDATES = [
  "public/favicon.svg", "public/apple-touch-icon.png", "public/icon.png", "public/favicon-32x32.png",
  "public/favicon-32.png", "public/favicon.png", "app/assets/images/favicon.png",
  "static/favicon.svg", "static/favicon.png", "favicon.svg", "favicon.png",
  "public/favicon.ico", "favicon.ico",
];
const quote = (x) => `'${String(x).replace(/'/g, "'\\''")}'`;
// Where none of those is, the icon is looked for anywhere near the top of the folder — a gem's docs
// site, a monorepo's app — by its usual names, best first, the shallowest of each name winning.
// Dependencies, build output and tests are skipped: a test app's icon is the framework's, not the
// project's.
const NAMES = ["favicon.svg", "favicon.png", "favicon-32x32.png", "apple-touch-icon.png", "favicon.ico"];
const SKIP = ["node_modules", ".git", "vendor", "tmp", "log", "test", "tests", "spec", "coverage", "dist", "build"];
const SEARCH = `for n in ${NAMES.map(quote).join(" ")}; do `
  + `f=$(find . -maxdepth 4 \\( ${SKIP.map((d) => `-name ${quote(d)}`).join(" -o ")} \\) -prune -o -type f -iname "$n" -print 2>/dev/null`
  + ` | awk -F/ '{ print NF, $0 }' | sort -n | head -1 | cut -d' ' -f2-); `
  + `[ -n "$f" ] && { printf '%s' "$PWD/\${f#./}"; exit 0; }; done; exit 2`;
// The sidebar is always dark, so an icon is taken in its dark form. A project may keep that as a
// file beside the light one (favicon-dark.svg and the like)...
const DARK_SIBLING = (src) => `d=$(dirname ${quote(src)}); b=$(basename ${quote(src)}); s="\${b%.*}"; e="\${b##*.}"; `
  + `for f in "$d/$s-dark.$e" "$d/\${s}_dark.$e" "$d/$s.dark.$e" "$d/$s-dark.svg" "$d/$s-dark.png"; do `
  + `[ -f "$f" ] && { printf '%s' "$f"; exit 0; }; done; exit 1`;
// ...or inside one SVG, as rules under @media (prefers-color-scheme: dark). Herdr draws SVGs
// without media queries, so the copy has them settled: the dark rules lose their wrapper (they
// come after the light ones, so they win), and rules kept for a light scheme go.
const DARKEN = String.raw`
import re, sys
p = sys.argv[1]
s = open(p, encoding="utf-8").read()
def unwrap(s, scheme, keep):
    pat = re.compile(r"@media\s*\(\s*prefers-color-scheme\s*:\s*" + scheme + r"\s*\)\s*\{")
    out, i = [], 0
    while True:
        m = pat.search(s, i)
        if not m:
            out.append(s[i:])
            return "".join(out)
        out.append(s[i:m.start()])
        depth, j = 1, m.end()
        while j < len(s) and depth:
            depth += {"{": 1, "}": -1}.get(s[j], 0)
            j += 1
        if keep:
            out.append(s[m.end():j - 1])
        i = j
t = unwrap(unwrap(s, "dark", True), "light", False)
if t != s:
    open(p, "w", encoding="utf-8").write(t)
`;
// Bumped when what a copy holds changes, so icons copied the old way are copied again.
const ICON_STORE = "favicons.dark2";
// A short, steady name for a folder, so the copy can be found again without keeping a map of paths.
function stamp(key) {
  let h = 5381;
  for (let i = 0; i < key.length; i++) h = ((h * 33) ^ key.charCodeAt(i)) >>> 0;
  return h.toString(36);
}
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;

// What a stored color name looks like on an avatar (the same in every mod
// that draws space avatars): one strong color per hue, light and dark alike.
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };

// A space speaks up only when something in it needs you.
export function glyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}

export function tone(t, status) {
  return t[status] ?? t.unknown;
}

export default class Spaces extends View {
  init(_props, cx) {
    cx.spawn(() => this.quietToasts());
    this.git = {}; // where() -> { name, branch, ahead, behind, repo, linked }, null: not a repo
    this.checked = {}; // where() -> when it was last looked at
    this.unsure = new Set(); // where()s git couldn't answer for (a machine away)
    this.pending = new Set(); // where()s to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its where() at the last look
    this.watching = new Set(); // local repos' git folders
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.pressed = null;
    this.over = null;
    this.machines = [];
    // machine|folder -> path under the home. A folder where none was found is looked at again on
    // the next start: an icon may have been added since, or the search learned a new place.
    this.icons = Object.fromEntries(Object.entries(JSON.parse(localStorage.getItem(ICON_STORE) ?? "{}")).filter(([, v]) => v));
    this.iconBusy = false;
    this.running = {};       // terminal -> { at, agent }: what a statusless terminal is running
    this.runningBusy = false;
    cx.timer.every(1000, (cx) => cx.spawn((cx) => this.lookRunning(cx)));
    cx.spawn((cx) => this.lookRunning(cx));
    cx.timer.every(1000, (cx) => this.lookSeen(cx));
    this.reconnecting = JSON.parse(localStorage.getItem("machines.reconnecting") ?? "{}");
    for (const state of Object.values(this.reconnecting)) state.busy = false;
    this.folded = new Set(JSON.parse(localStorage.getItem("machines.folded") ?? "[]"));
    this.refreshMachines(cx);
    cx.timer.every(15000, cx => this.refreshMachines(cx));
    // One folder at a time, and each one only once: a space keeps its icon until it moves.
    cx.timer.every(3000, (cx) => {
      const ps = panes();
      for (const s of spaces()) {
        const folder = place(s, ps);
        if (!folder || `${s.machine ?? ""}|${folder}` in this.icons) continue;
        cx.spawn((cx) => this.lookIcon(folder, s.machine ?? null, cx));
        break;
      }
    });
    // `git status` walks the whole tree, on another machine a process there:
    // only when its answer could have changed (see `due`).
    cx.timer.every(250, (cx) => this.checkNew(cx));
  }

  checkNew(cx) {
    const now = Date.now();
    const sp = spaces();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes());
    if (due.size) this.refreshGit(due, cx);
    if (sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now)) cx.notify();
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps) {
    // Moved there: what it knew of that place may be old.
    const at = {};
    for (const s of sp) at[s.id] = where(s, ps);
    const keys = new Set(Object.values(at).filter((k) => JSON.parse(k)[1]));
    for (const s of sp) for (const c of s.tabs ?? []) { const k = tabWhere(s, c, ps); if (k) keys.add(k); }
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const spaceOf = {};
    for (const s of sp) for (const t of s.tabs ?? []) spaceOf[t.id] = s;
    const busy = {};
    for (const p of ps) {
      if (!p.terminal || !spaceOf[p.tab]) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[spaceOf[p.tab].id], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    for (const m of machines()) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) for (const k of keys) if (JSON.parse(k)[0] === m.name) due.add(k);
      this.ready[m.name] = ready;
    }
    if (window().active) {
      for (const k of keys) {
        const asks = this.git[k] || this.unsure.has(k);
        if (asks && !this.folded.has(JSON.parse(k)[0]) && now - (this.checked[k] ?? 0) > FALLBACK) due.add(k);
      }
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    cx.spawn(async cx => {
      try { const r = await hc(["machine", "ls", "--json"]); if (r.code === 0) this.machines = (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary); } catch {}
      cx.notify();
    });
  }

  rebuilt(machine) {
    return machine?.state === "unreachable" && /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "");
  }

  reconnect(machine, cx) {
    const name = machine.name;
    if (this.reconnecting[name]?.busy) return;
    const state = this.reconnecting[name] ??= { machine, removed: false };
    state.busy = true;
    state.error = null;
    localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
    cx.notify();
    cx.spawn(async cx => {
      try {
        const ask = async args => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try { error = JSON.parse(r.stdout || r.stderr).error?.message; } catch {}
            throw new Error(error || r.stderr || r.stdout || "Couldn't connect.");
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        for (const key of keys) await this.check(key, cx);
      }
      const used = new Set(Object.values(this.git).filter(Boolean).map((g) => JSON.parse(g.repo)).filter(([on]) => !on).map(([, repo]) => repo));
      for (const repo of this.watching) if (!used.has(repo)) this.watching.delete(repo);
      this.refreshing = false;
      cx.notify();
    });
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      // No optional locks: a status that touched the index would wake the watch again.
      // Writes nothing under .git (index lock, fsmonitor cookie): watch() would wake on it.
      const r = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v2", "--branch"], { cwd, on });
      if (r.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (!/not a git repository/i.test(r.stderr)) this.unsure.add(key);
        this.git[key] = null;
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
      const common = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on });
      const repo = common.stdout.trim();
      const name = repo.endsWith("/.git") ? base(repo.slice(0, -5)) : base(repo).replace(/\.git$/, "");
      const info = { name, branch: null, ahead: 0, behind: 0, repo: JSON.stringify([on, repo]), linked: repo !== `${top.stdout.trim()}/.git` };
      for (const line of r.stdout.split("\n")) {
        if (line.startsWith("# branch.head ")) info.branch = line.slice(14);
        else if (line.startsWith("# branch.ab ")) {
          const [a, b] = line.slice(12).split(" ");
          info.ahead = Math.abs(parseInt(a, 10)) || 0;
          info.behind = Math.abs(parseInt(b, 10)) || 0;
        }
      }
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    this.watching.add(repo);
    cx.spawn(async (cx) => {
      try {
        while (this.watching.has(repo)) {
          await watchFolder(repo);
          const mine = JSON.stringify([null, repo]);
          if (this.watching.has(repo)) this.refreshGit(Object.keys(this.git).filter((k) => this.git[k]?.repo === mine), cx);
        }
      } catch { this.watching.delete(repo); }
    });
  }

  menu(w) {
    // A popup is as tall as its items; height is only the most.
    openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: w.id } } });
  }

  orderingDue(now) {
    return this.ordering && now - this.ordering.at >= 1000
      && this.ordering.machines.every(name => machines().some(m => m.name === name && m.layout === "ready"));
  }

  /** Banners are off in this setup (the sidebar already shows who needs you; sounds stay on), but
   *  Herdr restores its own toast mod at every start. So the quiet one, kept here, goes back over
   *  it — only when it differs — and the copies Herdr set aside go when they are that same file. */
  async quietToasts() {
    const mods = `${appHome()}/mods`;
    try {
      await exec("sh", ["-c", QUIET_TOASTS, mods]);
    } catch { /* nothing to do it with: banners show until the next try */ }
  }

  /** Herdr counts a terminal as an agent only when its program reports a status. A claude started
   *  by hand in a shell reports none, so herdr-core is asked what is in front of each terminal the
   *  list would otherwise pass over — one at a time, each answer kept for a while. */
  async lookRunning(cx) {
    if (this.runningBusy) return;
    const known = new Set(agents().map((a) => a.terminal ?? a.address));
    const now = Date.now();
    const seen = (p) => this.running[p.terminal] ?? {};
    // One terminal per turn: a known agent has its screen read often, since that is the only
    // place its work shows; anything else is only asked about now and then.
    // Nobody is watching a window that isn't in front, so its agents are looked at no more
    // often than anything else is asked about.
    const busyMs = window().active ? BUSY_MS : LOOK_MS;
    const next = panes().find((p) => p.terminal && !p.app && !known.has(p.terminal)
      && now - (seen(p).at ?? 0) > (seen(p).agent ? busyMs : LOOK_MS));
    if (!next) return;
    const was = this.running[next.terminal] ?? { agent: false, working: false };
    this.runningBusy = true;
    this.running[next.terminal] = { ...was, at: now };
    let agent = false, working = false, program = "";
    try {
      const r = await hc(["get", next.terminal, "--json"]);
      const t = JSON.parse(r.stdout || "{}");
      const fg = t.foreground ?? {};
      const argv0 = String((fg.argv ?? [])[0] ?? "").split("/").pop();
      // An agent written in JavaScript runs as node (or bun) on its script: Codex shows up as
      // "node …/codex/bin/codex.js", so the script's own name is the program's.
      const script = /^(node|bun|deno)$/.test(argv0)
        ? String((fg.argv ?? []).slice(1).find((x) => !x.startsWith("-")) ?? "").split("/").pop().replace(/\.[cm]?js$/, "") : "";
      const called = [String(fg.name ?? ""), argv0, script].find((n) => AGENT_RUN.test(n)) ?? "";
      agent = Boolean(called);
      program = called;
      working = agent && TITLE_SPIN.test(String(t.title ?? ""));
    } catch { /* the terminal went away, or core did not answer */ } finally {
      this.runningBusy = false;
    }
    this.running[next.terminal] = { at: Date.now(), agent, working: agent && working, program };
    const mine = Object.entries(this.running).filter(([, v]) => v.agent);
    const found = mine.map(([k]) => k).sort();
    const busy = mine.filter(([, v]) => v.working).map(([k]) => k).sort();
    if (JSON.stringify(found) !== JSON.stringify(shared("chat.running") ?? [])) setShared("chat.running", found);
    if (JSON.stringify(busy) !== JSON.stringify(shared(WORKING) ?? [])) setShared(WORKING, busy);
    const named = Object.fromEntries(mine.filter(([, v]) => v.program).map(([k, v]) => [k, v.program]));
    if (JSON.stringify(named) !== JSON.stringify(shared(PROGRAMS) ?? {})) setShared(PROGRAMS, named);
    if (agent !== was.agent || (agent && working !== was.working)) cx.notify();
  }

  /** Herdr turns an agent's "done" into "idle" once the person looks at it, and looking means
   *  its terminal coming on screen. A tab here can show the conversation in place of that
   *  terminal, and reading it is looking too — without this the dot stayed green until the
   *  terminal was shown. So the list notes the agent whose chat is up, and drops it again the
   *  moment that agent is anything but finished: the next "done" is work nobody has read.
   *  The list is kept shared because the work header draws the same status. */
  lookSeen(cx) {
    const list = agents();
    const live = new Set(list.map((a) => a.terminal ?? a.address));
    const was = shared(SEEN) ?? [];
    const seen = new Set(was.filter((x) => live.has(x)));
    for (const a of list) if (a.status !== "done") seen.delete(a.terminal ?? a.address);
    const here = this.chatAgent(list);
    if (here) seen.add(here);
    const next = [...seen].sort();
    if (JSON.stringify(next) === JSON.stringify(was)) return;
    setShared(SEEN, next);
    cx.notify();
  }

  /** The agent a chat half is showing on this screen right now, if it is on one. */
  chatAgent(list) {
    let chat = null, on = null;
    const walk = (n) => {
      if (!n || typeof n !== "object") return;
      const half = (n.children ?? []).find((c) => c?.content?.mod === "chat");
      if (n.type === "stack" && half) { chat = half.id; on = n.active ?? n.children[0]?.id; }
      for (const c of n.children ?? []) walk(c);
    };
    walk(layout());
    if (!chat || on !== chat) return null;
    const f = focused();
    const a = list.find((x) => x.tab === f?.tab);
    return a ? (a.terminal ?? a.address) : null;
  }

  /** An agent's status as this layout draws it: a "done" already read in the chat is plain idle. */
  seenDone(a) {
    if (!a) return null;
    const seen = a.status === "done" && (shared(SEEN) ?? []).includes(a.terminal ?? a.address);
    return seen ? "idle" : a.status;
  }

  /** A space speaks for its agents: the most urgent of them, counting a read "done" as idle too,
   *  so the rail agrees with the rows under it. */
  spaceStatus(w) {
    const tabs = new Set((w.tabs ?? []).map((c) => c.id));
    const here = agents().filter((a) => tabs.has(a.tab)).map((a) => this.seenDone(a));
    return ["blocked", "done", "working", "idle"].find((s) => here.includes(s)) ?? w.status;
  }

  /** Every tab of a space, drawn under it and pulled in from the left: an agent's conversation and
   *  a plain terminal alike, which is what the tab bar used to show. An agent is marked by its
   *  status as a coloured dot; a terminal by its own glyph. */
  tabRows(w, t) {
    const here = focused()?.tab ?? null;
    const list = agents();
    const ps = panes();
    return (w.tabs ?? []).map((c) => {
      const agent = list.find((a) => a.tab === c.id);
      const probed = !agent && ps.some((p) => p.tab === c.id && p.terminal && this.running[p.terminal]?.agent);
      const on = c.id === here;
      const term = ps.find((p) => p.tab === c.id && p.terminal)?.terminal ?? null;
      const status = this.seenDone(agent)
        ?? (probed && (shared(WORKING) ?? []).includes(term) ? "working" : null);
      // A working agent turns instead of sitting there, the same spinner the window header shows.
      const mark = status === "working"
        ? svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(t.working).spin(900)
        : status === "blocked"
          // Waiting on you: a white "!" on a red square, its corners rounded like the favicons'
          // (5 on 18, kept in proportion at this size).
          ? h_flex().size(BADGE).flex_none().items_center().justify_center()
            .rounded(Math.round(BADGE * 5 / AVATAR)).bg(t.blocked)
            .text_size(BADGE * 0.72).font_bold().text_color("#ffffff").child("!")
        : agent || probed
          ? div().size(DOT).flex_none().rounded(DOT / 2).bg(tone(t, status ?? "unknown"))
          : svg("mods/workspace-chrome/terminal.svg").size(11).flex_none().text_color(t.dim);
      const quiet = !on && !agent?.status;
      const git = this.git[tabWhere(w, c, ps) ?? ""] ?? null;
      return h_flex().id(`space-tab-${c.id}`).h(30).pl(ROW_PX).pr(ROW_PX).gap(NAME_GAP)
        .items_center().rounded(ROW_RADIUS)
        .cursor_pointer()
        // Waiting on you, the row says so too, whether or not it is the one shown; hovering it
        // lifts the same red a little rather than turning it navy.
        .when(status !== "blocked", (el) => el.hover((st) => st.bg(t.hover)).when(on, (e2) => e2.bg(t.selected)))
        .when(status === "blocked", (el) => el.bg(NEEDS_BG).hover((st) => st.bg(NEEDS_HOVER)))
        // The same menu the tab bar opened on a tab: Rename, Close, and the rest.
        .on_mouse_down("right", () => openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260,
          props: { tab: "tab", target: { id: c.id, space: w.id } } }))
        .on_click(() => {
          if (!w.active) run("space.select", { id: w.id });
          run("tab.select", { id: c.id });
        })
        // The mark sits in the avatar's own column, so a dot, a spinner and a terminal's glyph
        // all leave the name on the same edge.
        .child(h_flex().w(AVATAR).flex_none().items_center().justify_center().child(mark))
        .child(div().flex_shrink(0).max_w(150).truncate().text_size(14)
          .text_color(quiet ? t.muted : t.foreground)
          .child(c.name))
        .child(git ? this.gitTail(git, c.name, t) : div().flex_1());
    });
  }

  /** The + at the end of a space's row: Herdr's own new menu (Terminal, the agents it knows, a
   *  space, a worktree), the one the + at the top opens. That menu makes things in the selected
   *  space, so this selects its space first and opens the menu a beat later, once that has landed.
   *  The press stops here, so it neither starts dragging the row nor selects it on release. */
  newButton(w, t) {
    return h_flex().id(`space-new-${w.id}`).size(22).flex_none().items_center().justify_center()
      .rounded(6).text_color(t.dim).cursor_pointer()
      .hover((st) => st.bg(t.hover).text_color(t.foreground))
      .tooltip("New tab")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        const open = () => openOverlay({ mod: "new-menu-installed", kind: "popup", width: 250, height: 512, at: "pointer" });
        if (w.active) return open();
        run("space.select", { id: w.id });
        cx.timer.after(80, open);
      })
      .child(svg("mods/chrome-plain/plus.svg").size(13));
  }


  /** Whether one of this space's tabs is the shown one, which is then the row to light. */
  tabFocused(w) {
    const here = focused()?.tab ?? null;
    return Boolean(here) && (w.tabs ?? []).some((c) => c.id === here);
  }

  // Spaces in order, each worktree space moved under its main checkout's.
  ordered() {
    const sp = spaces(), ps = panes();
    const ready = (w) => this.shown.has(w.id) || where(w, ps) in this.git || Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    const list = sp.map((w, i) => ({ w, i, g: this.git[where(w, ps)] ?? null }));
    const mains = new Set(list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
    const nested = (r) => r.g?.linked && mains.has(r.g.repo);
    const out = [];
    const placed = new Set(); // repos whose worktrees are listed (under the first of its spaces)
    for (const r of list) {
      if (nested(r)) continue;
      out.push({ ...r, tree: null });
      if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
      placed.add(r.g.repo);
      const kids = list.filter((k) => nested(k) && k.g.repo === r.g.repo);
      kids.forEach((k, n) => out.push({ ...k, tree: n === kids.length - 1 ? "└─" : "├─" }));
    }
    // Simulate the batch so later indexes include earlier moves. An attempted
    // write can lose a sync conflict: allow the echo to settle before retrying.
    const order = sp.map(w => w.id);
    const target = out.map(r => r.w.id);
    const key = JSON.stringify([order, target, machines()]);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else if (this.ordering?.key !== key || this.orderingDue(Date.now())) {
      const moved = new Set();
      this.ordering = { key, at: Date.now(), machines: [] };
      for (let i = 0; i < out.length; i++) {
        const from = order.indexOf(out[i].w.id);
        if (from === i) continue;
        run("space.move", { id: out[i].w.id, index: i + 1 });
        moved.add(out[i].w.machine ?? null);
        order.splice(i, 0, order.splice(from, 1)[0]);
      }
      this.ordering.machines = [...moved];
    }
    return out.filter(r => this.shown.has(r.w.id));
  }

  // The rows, under a header per machine once one isn't this computer.
  grouped(t, collapsed) {
    const rows = this.ordered();
    const draw = (r) => {
      const space = collapsed ? this.compact(r, t) : this.row(r, t);
      const mine = collapsed ? [] : this.tabRows(r.w, t);
      return mine.length ? v_flex().flex_none().child(space).children(mine) : space;
    };
    // The agents list used to set this; without it agent.next and agent.prev lose their order.
    setAgentOrder(this.ordered().flatMap((r) => agents().filter((a) => a.space === r.w.id)).map((a) => a.address));
    const remote = [...new Set([...rows.map(r => r.w.machine).filter(Boolean), ...this.machines.map(m => m.name), ...Object.keys(this.reconnecting)])].sort();
    const loading = m => {
      const layout = machines().find(k => k.name === m)?.layout;
      return layout === "loading" || (!layout && this.machines.some(k => k.name === m && k.state === "connected"))
        || spaces().some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
    };
    const loadingRow = m => h_flex().id(`machine-loading-${m ?? "local"}`).h(32).flex_none().px(collapsed ? 0 : 12).items_center().when(collapsed, el => el.justify_center()).text_size(12).text_color(t.dim).child(collapsed ? "…" : "Loading…");
    if (!remote.length) return loading(null) && !rows.length ? [loadingRow(null)] : rows.map(draw);
    const machineNames = [null, ...remote];
    return machineNames.flatMap((m) => {
      const mine = rows.filter((r) => (r.w.machine ?? null) === m);
      const repair = this.reconnecting[m];
      const machine = this.machines.find(k => k.name === m) ?? repair?.machine;
      const connected = !m || machine?.state === "connected";
      const rebuilt = this.rebuilt(machine) || !!repair;
      const folded = this.folded.has(m);
      const icon = svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(collapsed ? 13 : 16).flex_none();
      // Expanded, the machine's icon fills the avatar column the spaces under it use, so its name
      // starts on their text edge, with the connection dot laid over its corner — ringed in the
      // sidebar's own color to sit cleanly on it. Hovered, the slot shows the fold chevron instead.
      const hovered = this.overMachine === (m ?? "");
      const dot = div().absolute().right(-2).bottom(-2).size(10).rounded(5)
        .border_2().border_color(t.chrome).bg(connected ? t.ansi2 : t.dim);
      const slot = h_flex().relative().w(AVATAR).h(AVATAR).flex_none().items_center().justify_center()
        .when(hovered, (el) => el.text_color(t.foreground)
          .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(12)))
        .when(!hovered, (el) => el.child(icon).child(dot));
      const badge = div().absolute().right(-3).bottom(-2).size(6).rounded(3).border_1().border_color(t.chrome).bg(connected ? t.ansi2 : t.dim);
      const head = h_flex().id(`machine-${m ?? "local"}`).h(30).flex_none().px(collapsed ? 0 : ROW_PX).gap(collapsed ? 7 : NAME_GAP).items_center().text_size(12).text_color(t.dim)
        .when(!collapsed, el => el.rounded(ROW_RADIUS)
          .on_hover((on, cx) => {
            const was = this.overMachine === (m ?? "");
            if (on === was) return;
            this.overMachine = on ? (m ?? "") : null;
            cx.notify();
          }))
        .when(collapsed, el => el.mt(4).w(RAIL_CELL).justify_center().rounded(6).tooltip(m ? `${m} · ${connected ? "connected" : (machine?.state ?? "asleep").replace(/_/g, " ")}` : "This computer"))
        .cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          folded ? this.folded.delete(m) : this.folded.add(m);
          localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
          cx.notify();
        })
        .when(!collapsed, el => el.child(slot))
        .when(collapsed, el => el.child(div().relative().flex_none().child(icon).when(Boolean(m), el => el.child(badge))))
        .when(!collapsed, el => el.child(div().flex_1().truncate().child(m ?? "This computer"))
          .when(!connected && !rebuilt, el => el.child(div().flex_none().child((machine?.state ?? "asleep").replace(/_/g, " "))))
          .when(rebuilt, el => el.child(h_flex().flex_none().gap(3).items_center()
            .child(div().max_w(140).truncate().child(repair?.error || "rebuilt ·"))
            .child(div().id(`machine-connect-${m}`).text_color(repair?.error ? t.blocked : t.muted)
              .hover(s => s.text_color(t.foreground))
              .tooltip(repair?.error || "This machine was rebuilt or replaced. Click to connect to the new one.")
              .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })
              .child(repair?.busy ? "Connecting…" : "Connect"))))
          );
      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(32).flex_none().px(collapsed ? 0 : 12).gap(7).items_center().rounded(ROW_RADIUS)
        .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => run("space.new", { machine: m ?? "" }))
        .when(collapsed, el => el.w(RAIL_CELL).rounded(6).justify_center().tooltip(`New space on ${m ?? "this computer"}`)
          .child(h_flex().size(18).rounded(5).border_1().border_color(t.dim).items_center().justify_center()
            .child(svg("mods/workspace-chrome/plus.svg").size(10))))
        .when(!collapsed, el => el.h(30).px(ROW_PX).gap(NAME_GAP).text_size(14)
          .child(h_flex().w(AVATAR).flex_none().items_center().justify_center()
            .child(svg("mods/workspace-chrome/plus.svg").size(12)))
          .child("New"));
      if (!collapsed && rebuilt) return [head];
      const cell = collapsed ? railCell : (el) => el;
      // Air between the machines, and less of it between the spaces inside one. The first of each
      // takes none: the space belongs above the group, not inside it.
      const first = collapsed || m === machineNames[0];
      const spaced = (r, i) => (i === 0 || collapsed ? draw(r) : draw(r).mt(GROUP_GAP));
      // "+ New" — a new space on this machine — closes the machine's list, once it has loaded.
      const after = collapsed || !connected ? [] : [empty.mt(mine.length ? GROUP_GAP : 0)];
      // Between machines, the same rule as under the sidebar's top row, edge to edge (out past the
      // list's own padding), with the gap that used to stand there split around it.
      const rule = div().h(1).flex_none().mx(-10).my(MACHINE_GAP / 2).bg(t.border);
      // The first machine gets that same half gap above it, so a folded group sits evenly between
      // the top row's rule and the one below it.
      const lead = first && !collapsed ? (el) => el.mt(MACHINE_GAP / 2) : (el) => el;
      return [...(first ? [] : [rule]), lead(cell(head)), ...(folded ? [] : mine.length ? [...mine.map(spaced), ...after]
        : loading(m) ? [loadingRow(m)] : collapsed ? [cell(empty)] : after)];
    });
  }

  // After a tab's name, the branch it is on ("spike \u21912 \u21931") \u2014 a tab is where the branch
  // lives, since two tabs of one space can sit in different worktrees. It goes when the tab's name
  // already says it, and master/main go: nearly every space is on one.
  gitTail(g, name, t) {
    const raw = g.branch ?? "detached";
    const where = raw.toLowerCase() === name.toLowerCase() || raw === "master" || raw === "main" ? "" : raw;
    return h_flex()
      .flex_1()
      .min_w(0)
      .gap(5)
      .justify_end()
      .items_center()
      .text_size(14)
      .text_color(t.dim)
      .when(Boolean(where), (el) => el.child(div().min_w(0).truncate().child(where)))
      .when(g.ahead > 0, (el) => el.child(div().flex_none().text_color(t.ansi2).child(`\u2191${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().text_color(t.ansi1).child(`\u2193${g.behind}`)));
  }

  /** Looks for one space's favicon, copies it in, and remembers the answer ("" for none). */
  async lookIcon(folder, machine, cx) {
    const key = `${machine ?? ""}|${folder}`;
    if (key in this.icons || this.iconBusy || !folder) return;
    this.iconBusy = true;
    this.icons[key] = "";
    try {
      const list = CANDIDATES.map(quote).join(" ");
      const found = await exec("sh", ["-c",
        `cd ${quote(folder)} 2>/dev/null || exit 1; for f in ${list}; do [ -f "$f" ] && { printf '%s' "$PWD/$f"; exit 0; }; done; ${SEARCH}`],
        { on: machine ?? undefined });
      let src = (found.stdout ?? "").trim();
      if (found.code === 0 && src) {
        const dark = await exec("sh", ["-c", DARK_SIBLING(src)], { on: machine ?? undefined });
        if (dark.code === 0 && (dark.stdout ?? "").trim()) src = dark.stdout.trim();
        const svgIcon = src.endsWith(".svg");
        // Named after the store too: a copy made a new way gets a new name, so nothing drawn
        // from the old file is reused for it.
        const name = `${stamp(`${ICON_STORE}|${key}`)}${svgIcon ? ".svg" : ".png"}`;
        const dest = `${appHome()}/${ICONS}/${name}`;
        if (machine) {
          // Through herdr-core as text, then written back here: `exec` moves no bytes of its own.
          const b64 = await exec("sh", ["-c", `base64 < ${quote(src)}`], { on: machine });
          if (b64.code !== 0) return;
          await exec("sh", ["-c", `printf %s ${quote((b64.stdout ?? "").replace(/\s+/g, ""))} | base64 -d > ${quote(dest)}`]);
        } else {
          await exec("cp", [src, dest]);
        }
        if (svgIcon) await exec("python3", ["-c", DARKEN, dest]);
        // An .ico is not an image this app draws: make it one.
        if (src.endsWith(".ico")) {
          const png = await exec("sips", ["-s", "format", "png", dest, "--out", dest]);
          if (png.code !== 0) return;
        }
        this.icons[key] = `${ICONS}/${name}`;
      }
    } catch { /* no such folder, an unreachable machine, or nothing to copy */ } finally {
      this.iconBusy = false;
      localStorage.setItem(ICON_STORE, JSON.stringify(this.icons));
      cx.notify();
    }
  }

  row({ w, i, g, tree }, t) {
    const on = w.active && !this.tabFocused(w);
    const fromIndex = this.pressed === null ? -1 : spaces().findIndex(s => s.id === this.pressed);
    const colors = shared("space.colors") ?? {};
    const color = colors[w.id] ?? "ansi6";
    const fill = color.startsWith("#") ? color : (MARK[color] ?? t[color]);
    const icon = this.icons[`${w.machine ?? ""}|${place(w, panes())}`] || "";
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .px(ROW_PX)
      .h(rowHeight({ tree }))
      .flex_none()
      .justify_center()
      .rounded(ROW_RADIUS)
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .when(this.pressed === w.id && this.over !== w.id, (el) => el.opacity(0.5))
      .when(this.pressed !== null && this.over === w.id && this.pressed !== w.id, (el) => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(fromIndex < i, line => line.bottom(0))
          .when(fromIndex > i, line => line.top(0)),
      ))
      .on_mouse_down("left", () => {
        this.pressed = w.id;
        this.over = w.id;
      })
      .on_mouse_move((_e, cx) => {
        const source = spaces().find(s => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.pressed !== null && this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        if (from !== null && over === w.id && from !== w.id) {
          const index = spaces().findIndex(s => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
        } else if (from === w.id) run("space.select", { id: w.id });
        cx.notify();
      })
      .on_mouse_down("right", () => this.menu(w))
      .child(
        h_flex()
          .gap(NAME_GAP)
          .items_center()
          .when(Boolean(tree), el => el.pl(22).child(svg("mods/workspace-chrome/branch.svg").size(13).text_color(t.dim)))
          .when(!tree && Boolean(icon), el => el.child(h_flex().size(AVATAR).flex_none().rounded(5).overflow_hidden().child(image(icon).size(AVATAR).rounded(5))))
          .when(!tree && !icon, el => el.child(h_flex().size(AVATAR).flex_none().rounded(5).bg(fill).items_center().justify_center().text_size(10.5).font_bold().text_color("#ffffff").child([...w.name][0]?.toUpperCase() ?? "?")))
          .child(div().flex_shrink(0).max_w(150).truncate().font_semibold().text_color(t.foreground).child(w.name))
          // No folder after the name: the branch each tab is on says where it is.
          .child(div().flex_1())
          .child(this.newButton(w, t)),
      );
  }

  compact({ w, i }, t) {
    return railCell(h_flex()
      .id(`space-${w.id}`)
      .relative()
      .w(RAIL_CELL)
      .h(26)
      .rounded(6)
      .justify_center()
      .items_center()
      .when(w.active, (el) => el.bg(t.selected))
      .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click(() => run("space.select", { id: w.id }))
      .child(div().text_color(w.active ? t.foreground : t.muted).child(String(i + 1)))
      .child(div().absolute().right(5).text_color(tone(t, this.spaceStatus(w))).child(glyph(this.spaceStatus(w)))));
  }

  render() {
    const t = skin();
    const collapsed = narrow();
    const palette = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
    const sp = spaces();
    const ids = new Set(sp.map(p => p.id));
    const kept = Object.fromEntries(Object.entries(shared("space.colors") ?? {}).filter(([id]) => ids.has(id)));
    let changed = Object.keys(kept).length !== Object.keys(shared("space.colors") ?? {}).length;
    for (const p of sp) {
      if (kept[p.id] || p.name === "~") continue;
      const uses = c => Object.values(kept).filter(v => v === c).length;
      kept[p.id] = palette.reduce((best, c) => uses(c) < uses(best) ? c : best);
      changed = true;
    }
    if (changed) setShared("space.colors", kept);
    return v_flex().size_full().min_h(0).bg(t.chrome).text_size(13)
      .child(v_flex().flex_1().min_h(0).px(collapsed ? 0 : 10).pb(16).overflow_y_scrollbar().mode("always")
        .on_mouse_up("left", (_e, cx) => { this.pressed = null; cx.notify(); })
        .children(this.grouped(t, collapsed)));
  }
}
