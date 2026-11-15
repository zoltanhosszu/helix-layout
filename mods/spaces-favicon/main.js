// The sidebar: a rail of machines, each followed by its spaces (favicon or coloured initial) and a +
// for a new one, with search and Settings at its foot; beside it, a panel of the tabs of the picked
// machine's spaces, or of the one picked space. A tab shows its branch, pull request, dev server
// ports and its agent's status. Worktree spaces sit after their checkout's. In the rail, click to
// pick, right-click for a space's menu, drag to reorder.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, agents, machines, panes, focused, run, openOverlay, exec, hc, appHome, theme, setAgentOrder, shared, setShared, watchFolder, window, layout, updates, nextCommand } from "herdr";
import { Servers } from "./servers.js";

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
  const p = ps.find((p) => tabs.has(p.tab) && (LIVE[p.terminal] || p.cwd));
  return (p && (LIVE[p.terminal] || p.cwd)) || s.folder;
}
// Where each shell is now, by terminal, as herdr-core sees its foreground process (see lookRunning).
// A pane's own folder is where its terminal started when the shell doesn't report a cd (as on
// another machine), which put a space in its parent folder: its favicon and branch were that one's.
const LIVE = {};
const ROW_RADIUS = 8;                     // every row in the list, so hover and selection match
// Programs that are an agent even when they report no status (see lookRunning).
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
// What the chat mod read from each agent's log, the pull request its conversation is linked to among it.
const META = "chat.meta";
// The name of the picked machine or space, for the bar above the sidebar.
const TITLE = "sidebar.title";
const TAB_SERVERS = "sidebar.servers";   // tab -> the address of the dev server its terminal started
const TITLE_MACHINE = "sidebar.machine";   // the machine the panel shows, "" for this computer
const PR_MS = 60000;   // between asking GitHub about one branch's pull request
// A machine's load for its row, asked of each in turn: CPU over all its cores (sampled from
// /proc/stat on Linux, the processes' own share on macOS) and memory in use (Activity Monitor's
// "memory used": app, wired and compressed), both in percent. The picked machine is asked more
// often, for the graphs at the panel's foot: its last GRAPH_COLS answers, a column each.
const LOAD_MS = 5000, LOAD_PICKED_MS = 2000;
const GRAPH_COLS = 24, GRAPH_ROWS = 9;
const CPU_INK = "#4f81ef", MEM_INK = "#34b7be";
const LOAD = `
import json, os, subprocess, time
os.environ["PATH"] = os.environ.get("PATH", "") + ":/usr/sbin:/usr/bin:/bin:/sbin"
def run(*a):
    try: return subprocess.run(a, capture_output=True, text=True, timeout=5).stdout
    except Exception: return ""
cpu = ram = None
if os.path.exists("/proc/stat"):
    def sample():
        f = [int(x) for x in open("/proc/stat").readline().split()[1:]]
        return sum(f), f[3] + (f[4] if len(f) > 4 else 0)
    t0, i0 = sample(); time.sleep(0.3); t1, i1 = sample()
    cpu = 100 * (1 - (i1 - i0) / max(1, t1 - t0))
    m = dict((l.split(":")[0], int(l.split()[1])) for l in open("/proc/meminfo"))
    ram = 100 * (1 - m.get("MemAvailable", m["MemFree"]) / m["MemTotal"])
else:
    total = sum(float(x) for x in run("ps", "-A", "-o", "%cpu=").split() if x.replace(".", "", 1).isdigit())
    cpu = total / (os.cpu_count() or 1)
    vm, page = {}, 4096
    for l in run("vm_stat").splitlines():
        if "page size of" in l: page = int(l.split("page size of")[1].split()[0])
        elif ":" in l:
            k, v = l.split(":", 1)
            v = v.strip().rstrip(".")
            if v.isdigit(): vm[k.strip()] = int(v)
    size = int(run("sysctl", "-n", "hw.memsize").strip() or 0)
    used = vm.get("Pages active", 0) + vm.get("Pages wired down", 0) + vm.get("Pages occupied by compressor", 0)
    if size: ram = 100 * used * page / size
print(json.dumps({"cpu": round(min(cpu, 100)) if cpu is not None else None, "ram": round(min(ram, 100)) if ram is not None else None}))
`;
const where = (s, ps) => JSON.stringify([s.machine ?? null, place(s, ps)]);
// A tab has a folder of its own — tabs of one space often sit in different worktrees — so its
// branch is looked up under its terminal's live folder, not the space's. An agent's own folder
// wins over its terminal's: Claude Code can move into a worktree while the shell stays where it
// started, and its log (read by the chat mod, published in chat.meta) says where it went.
const tabWhere = (s, c, ps) => {
  const pane = ps.find((p) => p.tab === c.id && (LIVE[p.terminal] || p.cwd));
  const cwd = (shared("chat.meta") ?? {})[pane?.terminal ?? ""]?.cwd || LIVE[pane?.terminal ?? ""] || pane?.cwd;
  return cwd ? JSON.stringify([s.machine ?? null, cwd]) : null;
};
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
const machineOf = (address) => (address.includes("/") ? address.slice(0, address.indexOf("/")) : "");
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

// The sidebar follows the Figma design (Playground › mini sidebar): a rail of machines and their
// spaces beside a panel of tabs, white at three strengths for text, hover and selection, and the
// design's own icons in ./icons — each one
// colour, so each is drawn as a vector in that colour (an image of an SVG goes soft when scaled).
const W05 = "#ffffff0d", W10 = "#ffffff1a", W15 = "#ffffff26", W50 = "#ffffff80";
const RAIL = 64;   // the rail: a 48px cell and 8px either side
// The UI's "SF Pro" is the variable font, whose semibold draws as bold here; the Display family
// has a real Semibold file, which is what the design's semibold names want.
const strong = (el) => el.font_family("SF Pro Display").font_semibold();
const ICON = 24, PAD = 16, GAP = 12, SECTION = 8;
const icon = (name) => `mods/spaces-favicon/icons/${name}.svg`;
// The icons carry their own 50% opacity; tinting them white keeps it.
const glyphIcon = (name) => svg(icon(name)).size(ICON).flex_none().text_color("#ffffff");
const iconBox = () => h_flex().relative().size(ICON).flex_none().items_center().justify_center();
// The agents with a logo of their own in ./icons (agent-<name>.svg), and the colour each is drawn in.
// A plain terminal wears agent-terminal (>_).
const AGENT_LOGO = { "claude-code": ["claude", "#d97757"], claude: ["claude", "#d97757"], codex: ["codex", "#ffffff"],
  cursor: ["cursor", "#ffffff"], "cursor-agent": ["cursor", "#ffffff"], terminal: ["terminal", "#ffffff"] };

/** A key as a small keycap: the digit in monospace, in a rounded, outlined box. */
function keycap(n) {
  return h_flex().flex_none().min_w(22).h(22).px(5).items_center().justify_center().rounded(6)
    .border_1().border_color("#ffffff33").bg(W05).font_family("Menlo").text_size(12).text_color("#ffffffcc")
    .child(String(n));
}

// An agent's status, a 16px mark in a 24px box: turning in its logo's place while it works, and at
// the end of its row red while it waits on you, blue once it is done; nothing while it is idle.
const STATUS = { working: ["spinner", "#f7ac35"], blocked: ["needs-you", "#ec3232"], done: ["done", "#329bec"] };
function statusMark(status) {
  const s = STATUS[status];
  if (!s) return null;
  const mark = svg(icon(s[0])).size(16).text_color(s[1]);
  return iconBox().child(status === "working" ? mark.spin(900) : mark);
}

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

export default class Spaces extends View {
  init(_props, cx) {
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
    this.foldedSpaces = new Set(JSON.parse(localStorage.getItem("spaces.folded") ?? "[]"));
    // Each machine's last tab on screen ("" this computer), selected again on going back to it.
    try { this.lastTab = JSON.parse(localStorage.getItem("rail.lastTab") ?? "{}") ?? {}; } catch { this.lastTab = {}; }
    // What the panel beside the rail shows: { machine } for all its spaces, { space } for one.
    try { this.pick = JSON.parse(localStorage.getItem("rail.pick") ?? "null"); } catch { this.pick = null; }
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
    this.load = {};          // machine ("" here) -> { cpu, ram, at }
    cx.timer.every(1000, (cx) => cx.spawn((cx) => this.lookLoad(cx)));
    this.prs = {};           // where() + branch -> { at, number }: the branch's pull request, if any
    cx.timer.every(2000, (cx) => cx.spawn((cx) => this.lookPr(cx)));
    this.servers = new Servers();
    // ⌘1–9 in this layout (keys.json, layout:Helix): the Nth tab the panel shows, across all the
    // picked machine's spaces, top to bottom; ⌘⌥1–9 the Nth machine in the rail.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        const n = Number(/^tab-(\d)$/.exec(c)?.[1] ?? 0);
        // A ⌘N press means ⌘ is down: the keys stay up through the switch, whatever has the
        // keyboard meanwhile (the chat lets go of them when ⌘ is released in its box).
        if (n && shared("chat.cmd") !== "tab") setShared("chat.cmd", "tab");
        // ⌘⌥1–9: the Nth machine in the rail, as a click on it would pick it.
        const k = Number(/^machine-(\d)$/.exec(c)?.[1] ?? 0);
        if (k) {
          const rows = this.ordered();
          const names = this.machineNames(rows);
          if (k <= names.length) this.goTo(names[k - 1], rows, cx);
          if (shared("chat.cmd") !== "machine") setShared("chat.cmd", "machine");
        }
        const pick = n ? this.numbered()[n - 1] : null;
        if (pick) {
          if (!pick.space.active) run("space.select", { id: pick.space.id });
          run("tab.select", { id: pick.tab.id });
        }
        cx.notify();
      }
    });
    cx.timer.every(1000, (cx) => cx.spawn((cx) => this.servers.scan(cx)));
  }

  /** One machine at a time, the one asked longest ago; only machines that are connected. */
  async lookLoad(cx) {
    if (this.loadBusy) return;
    const names = ["", ...machines().filter((m) => m.name && m.layout === "ready").map((m) => m.name)];
    const picked = this.pick?.machine ?? "";
    const due = names.filter((n) => Date.now() - (this.load[n]?.at ?? 0) >= (n === picked ? LOAD_PICKED_MS : LOAD_MS))
      .sort((a, b) => (this.load[a]?.at ?? 0) - (this.load[b]?.at ?? 0))[0];
    if (due === undefined) return;
    this.loadBusy = true;
    const was = this.load[due];
    this.load[due] = { ...was, at: Date.now() };
    try {
      const r = await exec("python3", ["-c", LOAD], { on: due || undefined, timeout: 10000 });
      const got = r.code === 0 ? JSON.parse(r.stdout || "{}") : {};
      const keep = (list, v) => (v == null ? list ?? [] : [...(list ?? []), v].slice(-GRAPH_COLS));
      this.load[due] = { cpu: got.cpu ?? null, ram: got.ram ?? null, at: Date.now(),
        cpus: keep(was?.cpus, got.cpu), rams: keep(was?.rams, got.ram) };
      cx.notify();
    } catch { /* the machine is away: keep what it showed */ }
    this.loadBusy = false;
  }

  /** The pull request an agent's row names: the one its conversation is linked to, as Claude
   *  Code's status line shows it, else the one GitHub has for the branch. */
  prFor(term, where, git) {
    const linked = (shared(META) ?? {})[term ?? ""]?.pr?.number;
    if (linked) return linked;
    return git?.branch ? this.prs[`${where}|${git.branch}`]?.number ?? null : null;
  }

  /** One branch at a time, each once a minute: `gh` is a network call, on another machine a process there. */
  async lookPr(cx) {
    if (this.prBusy) return;
    const ps = panes();
    for (const s of spaces()) for (const c of s.tabs ?? []) {
      const where = tabWhere(s, c, ps);
      const git = this.git[where ?? ""];
      if (!git?.branch) continue;
      const key = `${where}|${git.branch}`;
      if (Date.now() - (this.prs[key]?.at ?? 0) < PR_MS) continue;
      this.prBusy = true;
      const [on, cwd] = JSON.parse(where);
      let number = this.prs[key]?.number ?? null;
      try {
        const r = await exec("gh", ["pr", "view", "--json", "number"], { cwd, on });
        number = r.code === 0 ? JSON.parse(r.stdout || "{}").number ?? null : null;
      } catch { /* the machine is away: keep what it showed */ }
      this.prs[key] = { at: Date.now(), number };
      this.prBusy = false;
      cx.notify();
      return;
    }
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
      if (fg.cwd && LIVE[next.terminal] !== fg.cwd) { LIVE[next.terminal] = fg.cwd; cx.notify(); }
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
    // An agent that reports no status works when its screen says so (see lookRunning).
    const busy = shared(WORKING) ?? [];
    if (panes().some((p) => tabs.has(p.tab) && p.terminal && busy.includes(p.terminal))) here.push("working");
    return ["blocked", "done", "working", "idle"].find((s) => here.includes(s)) ?? w.status;
  }

  /** Every tab of a space: its name over a line of what it is on (branch, pull request, the port
   *  of a dev server it started), and its status in the 24px box at the end — spinning while it
   *  works, red while it waits on you, blue once it is done. A plain terminal wears >_ and says "terminal". */
  tabRows(w, t) {
    const here = focused()?.tab ?? null;
    const list = agents();
    const ps = panes();
    return (w.tabs ?? []).map((c) => {
      const agent = list.find((a) => a.tab === c.id);
      const probed = !agent && ps.some((p) => p.tab === c.id && p.terminal && this.running[p.terminal]?.agent);
      const on = c.id === here;
      const position = shared("chat.cmd") === "tab" ? this.numbered().findIndex((x) => x.tab.id === c.id) + 1 : 0;
      const keyNumber = position >= 1 && position <= 9 ? position : 0;
      const term = ps.find((p) => p.tab === c.id && p.terminal)?.terminal ?? null;
      const status = this.seenDone(agent)
        ?? (probed && (shared(WORKING) ?? []).includes(term) ? "working" : null);
      const git = this.git[tabWhere(w, c, ps) ?? ""] ?? null;
      const shell = !(agent || probed);
      // The agent's 16px logo before its name, in its own colour.
      const kind = AGENT_LOGO[shell ? "terminal" : agent?.app ?? this.running[term ?? ""]?.program ?? ""];
      const logo = kind ? svg(icon(`agent-${kind[0]}`)).size(16).flex_none().text_color(kind[1]) : null;
      const terms = ps.filter((p) => p.tab === c.id && p.terminal);
      const meta = shared(META) ?? {};
      const folders = agent || probed ? terms.map((p) => ({ machine: machineOf(p.terminal), cwd: meta[p.terminal]?.cwd || p.cwd })) : [];
      // Only what this conversation started: one cleared since begins with none of the last one's.
      const began = Date.parse(meta[term ?? ""]?.started ?? "") || 0;
      const served = this.servers.of(terms.map((p) => p.terminal), folders, agent || probed ? began : 0);
      // Noted by tab for the window header's "Open server", which offers the first of them.
      const first = served[0] && this.servers.address(served[0]);
      if (first) this.tabServers[c.id] = first;
      const line = shell
        // Under the name rather than under the icon: past the 16px icon and its 8px gap.
        ? div().h(21).pl(16 + SECTION).truncate().text_size(14).text_color(W50).child("terminal")
        : git ? this.subtitle(git, t, this.prFor(term, tabWhere(w, c, ps), git), served) : null;
      return h_flex().id(`space-tab-${c.id}`).w_full().flex_none().px(PAD).gap(GAP)
        .items_center().rounded(ROW_RADIUS)
        .map((el) => (on ? el.bg(W15) : el.hover((st) => st.bg(W10))))
        // Herdr's tab items (Rename, New tab, Close) and, on a branch, Copy branch name (mods/row-menu).
        .on_mouse_down("right", () => openOverlay({ mod: "row-menu", kind: "popup", width: 220, height: 200,
          props: { target: { id: c.id, space: w.id }, branch: git?.branch ?? null } }))
        .on_click(() => {
          if (!w.active) run("space.select", { id: w.id });
          run("tab.select", { id: c.id });
        })
        .child(v_flex().flex_1().min_w(0).py(8).gap(2).text_color("#ffffff")
          .child(h_flex().h(24).min_w(0).gap(8).items_center()
            .when(Boolean(logo), (el) => el.child(logo))
            .child(div().min_w(0).truncate().text_size(16).child(c.name)))
          .when(Boolean(line), (el) => el.child(line)))
        // While ⌘ is held (in the chat's reply box), the first nine tabs the panel shows wear the key
        // that selects each (see numbered).
        .child(keyNumber > 0 ? keycap(keyNumber) : statusMark(status) ?? iconBox());
    });
  }

  /** New in a space: Herdr's own new menu (Terminal, the agents it knows, a space, a worktree).
   *  That menu makes things in the selected space, so this selects its space first and opens the
   *  menu a beat later, once that has landed. */
  newTab(w, cx) {
    // The menu draws its own rounded frame (Herdr's square-cornered fill showed past it).
    const open = () => openOverlay({ mod: "new-menu-installed", kind: "popup", width: 270, height: 900, at: "pointer", frame: "none" });
    if (w.active) return open();
    run("space.select", { id: w.id });
    cx.timer.after(80, open);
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

  /** The tabs ⌘1–9 reach, in the order the panel shows them: every unfolded space of the picked
   *  machine, each space's tabs in turn. */
  numbered() {
    const m = this.current().machine ?? null;
    return this.ordered().filter((r) => (r.w.machine ?? null) === m && !this.foldedSpaces.has(r.w.id))
      .flatMap((r) => (r.w.tabs ?? []).map((tab) => ({ space: r.w, tab })));
  }

  /** The machines the rail lists: this computer, then every other one known, by name. */
  machineNames(rows) {
    const remote = [...new Set([...rows.map((r) => r.w.machine).filter(Boolean), ...this.machines.map((m) => m.name), ...Object.keys(this.reconnecting)])].sort();
    return [null, ...remote];
  }

  machineState(m) {
    const repair = this.reconnecting[m];
    const machine = this.machines.find((k) => k.name === m) ?? repair?.machine;
    const connected = !m || machine?.state === "connected";
    return { machine, repair, connected, rebuilt: this.rebuilt(machine) || Boolean(repair) };
  }

  loading(m) {
    const layout = machines().find((k) => k.name === m)?.layout;
    return layout === "loading" || (!layout && this.machines.some((k) => k.name === m && k.state === "connected"))
      || spaces().some((s) => (s.machine ?? null) === m && !this.shown.has(s.id));
  }

  /** What the panel shows: one machine's spaces, or one space. It follows the window: when another
   *  space is selected (a key, a tab elsewhere), a picked space becomes that one, and a picked
   *  machine becomes that space's machine if it is on another. */
  current() {
    const sp = spaces();
    const active = sp.find((s) => s.active) ?? null;
    if (active?.id !== this.lastActive) {
      if (this.lastActive !== undefined && active) {
        if (this.pick?.space) this.pick = { space: active.id };
        else if (this.pick && (this.pick.machine ?? null) !== (active.machine ?? null)) this.pick = { machine: active.machine ?? null };
      }
      this.lastActive = active?.id;
    }
    // The rail lists machines only: a space picked before (or remembered) stands for its machine.
    if (this.pick?.space) this.pick = { machine: sp.find((s) => s.id === this.pick.space)?.machine ?? active?.machine ?? null };
    if (!this.pick) this.pick = { machine: active?.machine ?? null };
    return this.pick;
  }

  choose(pick, cx) {
    this.pick = pick;
    localStorage.setItem("rail.pick", JSON.stringify(pick));
    cx?.notify();
  }

  /** Notes the tab on screen as its machine's last, so going back to that machine returns to it.
   *  And when the tab on screen closes and Herdr moves on to a tab on another machine, stays on the
   *  first machine instead while it has any tab left: an agent's in the same space, else an agent's
   *  elsewhere on it, else any. Only with none left there does the other machine stand. */
  noteTab() {
    const f = focused();
    const sp = spaces();
    const space = sp.find((s) => (s.tabs ?? []).some((c) => c.id === f?.tab));
    const prev = this.onScreen;
    const gone = prev && !sp.some((s) => (s.tabs ?? []).some((c) => c.id === prev.tab));
    if (gone && space && (space.machine ?? "") !== prev.machine) {
      const mine = sp.filter((s) => (s.machine ?? "") === prev.machine);
      const busy = new Set(agents().map((a) => a.tab));
      const tabsOf = (s) => (s.tabs ?? []).map((c) => ({ space: s, tab: c }));
      const all = [...mine.filter((s) => s.id === prev.space), ...mine.filter((s) => s.id !== prev.space)].flatMap(tabsOf);
      const next = all.find((x) => busy.has(x.tab.id)) ?? all[0];
      if (next) {
        this.onScreen = { tab: next.tab.id, space: next.space.id, machine: prev.machine };
        run("space.select", { id: next.space.id });
        run("tab.select", { id: next.tab.id });
        return;
      }
    }
    if (space && f?.tab) this.onScreen = { tab: f.tab, space: space.id, machine: space.machine ?? "" };
    if (!space) return;
    const key = space.machine ?? "";
    const was = this.lastTab[key];
    if (was?.tab === f.tab && was?.space === space.id) return;
    this.lastTab[key] = { space: space.id, tab: f.tab };
    localStorage.setItem("rail.lastTab", JSON.stringify(this.lastTab));
  }

  /** A machine picked in the rail: its spaces in the panel, and the conversation last open on it
   *  selected again (else its first space's own). Picking the machine already on screen only shows it. */
  goTo(m, rows, cx) {
    this.choose({ machine: m }, cx);
    const here = spaces().find((s) => s.active);
    if ((here?.machine ?? null) === m) return;
    const was = this.lastTab[m ?? ""];
    const space = spaces().find((s) => s.id === was?.space && (s.tabs ?? []).some((c) => c.id === was.tab));
    if (space) {
      run("space.select", { id: space.id });
      run("tab.select", { id: was.tab });
      return;
    }
    const first = rows.find((r) => (r.w.machine ?? null) === m)?.w;
    if (first) run("space.select", { id: first.id });
  }

  /** The rail: the machines, and search and Settings at the foot. A cell is 48px, its icon 24, lit
   *  while it is picked. A space is picked through its tabs in the panel beside it. */
  rail(t, rows) {
    const pick = this.current();
    const cells = this.machineNames(rows).flatMap((m, i) => {
      const { machine, connected, rebuilt } = this.machineState(m);
      const kind = !m ? "laptop" : /mac-?mini/i.test(m) ? "mac-mini" : "server";
      const off = /connect/.test(machine?.state ?? "") ? t.working : t.dim;
      const l = this.load[m ?? ""];
      const tip = [m ?? "This computer",
        connected ? null : rebuilt ? "rebuilt" : (machine?.state ?? "asleep").replace(/_/g, " "),
        l?.cpu != null ? `CPU ${l.cpu}%` : null, l?.ram != null ? `MEM ${l.ram}%` : null].filter(Boolean).join(" · ");
      // Unless it is the one picked (its tabs, with their own marks, are in the panel then), a
      // machine with an agent waiting on you or done wears that as a dot on its icon's top corner,
      // ringed in the rail's colour; the most urgent of its spaces' wins.
      const here = (pick.machine ?? null) === m;
      const states = here ? [] : rows.filter((r) => (r.w.machine ?? null) === m).map((r) => this.spaceStatus(r.w));
      const status = ["blocked", "done"].find((x) => states.includes(x));
      const badge = status ? div().absolute().right(7).top(7).size(10).rounded(5).border_2().border_color(t.chrome)
        .bg(STATUS[status][1]) : null;
      return [this.cell(`machine-${m ?? "local"}`, here,
        // Picked, the icon is white at full strength (the -on copies drop the files' 50%).
        iconBox().child(glyphIcon(here ? `${kind}-on` : kind))
          // Connected says nothing; any other state puts a dot on the icon's corner.
          .when(!connected, (el) => el.child(div().absolute().right(-2).bottom(-2).size(10).rounded(5)
            .border_2().border_color(t.chrome).bg(off))))
        .when(Boolean(badge), (el) => el.child(badge))
        // ⌘⌥ held (in the chat's reply box): the key that picks it, over the icon's corner.
        .when(shared("chat.cmd") === "machine" && i < 9, (el) => el.child(div().absolute().right(2).bottom(2)
          .child(keycap(i + 1).bg(t.chrome))))
        .tooltip(tip)
        .on_click((_e, cx) => this.goTo(m, rows, cx))];
    });
    const ready = Boolean(updates().app.ready);
    // Its first cell starts at the very top, level with the panel's top edge.
    return v_flex().h_full().w(RAIL).flex_none().px(SECTION).pb(SECTION).gap(SECTION).items_center()
      .on_mouse_up("left", (_e, cx) => { this.pressed = null; cx.notify(); })
      .child(v_flex().id("rail-list").w_full().flex_1().min_h(0).gap(SECTION).items_center()
        .overflow_y_scrollbar().children(cells))
      .child(this.cell("rail-search", false, glyphIcon("search")).tooltip("Search")
        .on_click(() => run("mod.open", { name: "picker" })))
      .child(this.cell("rail-settings", false, glyphIcon("settings")).tooltip("Settings")
        .on_click(() => run("app.settings"))
        .when(ready, (el) => el.relative().child(div().absolute().right(10).top(10).size(7).rounded_full().bg(t.accent))));
  }

  /** A 48px square in the rail around a 24px icon, on a faint square while picked or under the
   *  pointer. */
  cell(id, on, child) {
    return h_flex().id(id).relative().size(48).flex_none().items_center().justify_center().rounded(8)
      .map((el) => (on ? el.bg(W10) : el.hover((st) => st.bg(W10))))
      .child(child);
  }

  /** The panel beside the rail: every space of the picked machine under its name, or the picked
   *  space alone. */
  panel(t, rows) {
    const pick = this.current();
    if (pick.space) {
      const r = rows.find((x) => x.w.id === pick.space);
      return this.panelList(r ? [this.section(r, t, false)] : []);
    }
    const m = pick.machine ?? null;
    const { machine, repair, connected, rebuilt } = this.machineState(m);
    const mine = rows.filter((r) => (r.w.machine ?? null) === m);
    const note = (text) => div().px(PAD + SECTION).py(SECTION).text_size(14).text_color(W50).child(text);
    if (rebuilt) {
      return this.panelList([h_flex().px(PAD + SECTION).py(SECTION).gap(6).items_center().text_size(14).text_color(W50)
        .child(div().min_w(0).truncate().child(repair?.error || "This machine was rebuilt or replaced."))
        .child(div().id(`machine-connect-${m}`).flex_none().text_color(repair?.error ? t.blocked : "#ffffff")
          .on_click((_e, cx) => this.reconnect(machine, cx))
          .child(repair?.busy ? "Connecting…" : "Connect"))]);
    }
    if (!mine.length) {
      return this.panelList([note(this.loading(m) ? "Loading…" : connected ? "No spaces yet." : `${m} is ${(machine?.state ?? "asleep").replace(/_/g, " ")}.`)]);
    }
    // A hairline across the whole panel closes each space, the last one too; under them, New makes
    // another space on this machine.
    const rule = () => div().h(1).w_full().flex_none().bg(W10);
    const newSpace = div().w_full().p(SECTION).child(h_flex().id("panel-new-space").w_full().px(PAD).py(8).gap(SECTION)
      .items_center().rounded(ROW_RADIUS).hover((st) => st.bg(W10))
      .on_click(() => run("space.new", { machine: m ?? "" }))
      .child(svg(icon("plus")).size(20).flex_none().text_color("#ffffff"))
      .child(div().flex_1().min_w(0).h(24).text_size(16).text_color(W50).child("New")));
    return this.panelList([...mine.flatMap((r) => [this.section(r, t, true), rule()]), ...(connected ? [newSpace] : [])]);
  }

  panelList(children) {
    // The panel is a lighter sheet with its top-left corner rounded, set into the sidebar.
    // No gap of its own: each space's 8px padding is all that stands between it and the hairlines,
    // the same as at its sides. The picked machine's load stays at its foot, under a hairline.
    return v_flex().flex_1().min_w(0).h_full()
      .on_mouse_up("left", (_e, cx) => { if (this.pressed !== null) { this.pressed = null; this.over = null; cx.notify(); } })
      // Outlined on its top, left and bottom: on the right it meets the conversation directly. Its
      // left corners are rounded alike, and it stops 4px above the window's foot (see render).
      .bg(W05).border_t(1).border_l(1).border_b(1).border_color(W15).rounded_tl(12).rounded_bl(12)
      .child(v_flex().id("panel-list").flex_1().min_h(0).w_full().pb(16).overflow_y_scrollbar().children(children))
      .map((el) => { const foot = this.loadFoot(); return foot ? el.child(foot) : el; });
  }

  /** The picked machine's CPU and memory side by side: GRAPH_COLS columns of dots, the newest on
   *  the right, each as tall as that answer, and the latest in figures underneath. */
  loadFoot() {
    const l = this.load[this.pick?.machine ?? ""];
    if (l?.cpu == null && l?.ram == null) return null;
    const graph = (list, ink, value, name) => {
      const cols = [...Array(Math.max(0, GRAPH_COLS - list.length)).fill(null), ...list];
      return v_flex().flex_1().min_w(0).px(PAD).py(8).gap(4).items_center()
        .child(h_flex().w_full().h(26).justify_between().items_end().children(cols.map((v) => {
          // Anything above nothing shows at least its bottom dot.
          const lit = v == null ? 0 : Math.max(v > 0 ? 1 : 0, Math.round((v / 100) * GRAPH_ROWS));
          return v_flex().w(2).h_full().gap(1).justify_end()
            .children(Array.from({ length: lit }, () => div().w(2).h(2).flex_none().rounded(1).bg(ink)));
        })))
        .child(h_flex().gap(8).items_center().text_size(14).line_height("18px").text_color("#ffffff")
          .child(div().font_semibold().child(value == null ? "–" : `${value}%`))
          .child(div().text_color(W50).child(name)));
    };
    return v_flex().w_full().flex_none()
      .child(div().h(1).w_full().bg(W10))
      .child(h_flex().w_full()
        .child(graph(l.cpus ?? [], CPU_INK, l.cpu, "CPU"))
        .child(graph(l.rams ?? [], MEM_INK, l.ram, "MEM")));
  }

  /** One space in the panel: its name and a chevron that folds it (when the panel lists a whole
   *  machine), its tabs, and New. */
  section(r, t, titled) {
    const w = r.w;
    const folded = titled && this.foldedSpaces.has(w.id);
    // The chevron that folds the space takes the project icon's place while the pointer is on the
    // title, and stays while the space is folded, pointing at the rows it hides.
    // Lit across 24px under the pointer like the + beside it; negative margins keep it in the
    // icon's 16px slot, so the name does not move.
    const fold = h_flex().id(`space-chevron-${w.id}`).size(ICON).mx(-4).my(-4).flex_none().items_center().justify_center()
      .rounded(6).hover((st) => st.bg(W10))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        folded ? this.foldedSpaces.delete(w.id) : this.foldedSpaces.add(w.id);
        localStorage.setItem("spaces.folded", JSON.stringify([...this.foldedSpaces]));
        cx.notify();
      })
      .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(16).text_color(W50));
    // A new tab is the + at the title's end, over the rows' status column. A space shown alone has
    // no title; its + is in the bar above the sidebar (mods/chrome-plain).
    const plus = h_flex().id(`space-new-${w.id}`).size(ICON).flex_none().items_center().justify_center()
      .rounded(6).hover((st) => st.bg(W10)).tooltip("New tab")
      .on_click((_e, cx) => this.newTab(w, cx))
      .child(glyphIcon("plus"));
    // The project's icon before its name (the chevron while hovered), the + at the end. Dragging the title onto
    // another space's of the same machine moves the space there; right-click opens its menu.
    const fromIndex = this.pressed === null ? -1 : spaces().findIndex((s) => s.id === this.pressed);
    const title = h_flex().id(`space-${w.id}`).relative().w_full().px(PAD).py(8).gap(SECTION).items_center()
      .on_mouse_down("right", () => this.menu(w))
      .on_hover((on, cx) => {
        if (on === (this.overTitle === w.id)) return;
        this.overTitle = on ? w.id : null;
        cx.notify();
      })
      .when(this.pressed === w.id && this.over !== w.id, (el) => el.opacity(0.5))
      .when(this.pressed !== null && this.over === w.id && this.pressed !== w.id, (el) => el.child(
        div().absolute().left(PAD).right(PAD).h(2).bg(t.accent)
          .when(fromIndex < r.i, (line) => line.bottom(-4))
          .when(fromIndex > r.i, (line) => line.top(-4))))
      .on_mouse_down("left", () => { this.pressed = w.id; this.over = w.id; })
      .on_mouse_move((_e, cx) => {
        const source = spaces().find((s) => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.pressed !== null && this.over !== over) { this.over = over; cx.notify(); }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed, over = this.over;
        this.pressed = null;
        this.over = null;
        if (from !== null && over === w.id && from !== w.id) {
          const index = spaces().findIndex((s) => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
        }
        cx.notify();
      })
      .child(this.overTitle === w.id || folded ? fold : this.avatar(w, t, 16))
      .child(div().flex_1().min_w(0).truncate().text_size(14).map(strong).text_color(W50).child(w.name.toUpperCase()))
      .child(plus);
    return v_flex().w_full().flex_none().p(SECTION).gap(SECTION)
      .when(titled, (el) => el.child(title))
      .when(!folded, (el) => el.children(this.tabRows(w, t)));
  }

  /** The second line of an agent's row: its branch, its pull request, and the port of each dev
   *  server it started, each after its own 16px icon, then how far the branch is ahead of or behind
   *  its upstream. */
  subtitle(g, t, pr, served = []) {
    const item = (name, text) => h_flex().flex_none().gap(SECTION).items_center()
      .child(svg(icon(name)).size(16).flex_none().text_color("#ffffff"))
      .child(div().text_size(14).text_color(W50).child(text));
    return h_flex().h(21).min_w(0).gap(GAP).items_center()
      .child(h_flex().min_w(0).gap(SECTION).items_center()
        .child(svg(icon("branch")).size(16).flex_none().text_color("#ffffff"))
        .child(div().min_w(0).truncate().text_size(14).text_color(W50).child(g.branch ?? "detached")))
      .when(Boolean(pr), (el) => el.child(item("pull-request", String(pr))))
      .children(served.map((s) => item("port", this.servers.port(s))))
      .when(g.ahead > 0, (el) => el.child(div().flex_none().text_size(14).text_color(t.ansi2).child(`\u2191${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().text_size(14).text_color(t.ansi1).child(`\u2193${g.behind}`)));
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
          // That text goes back out as one argument, which a big image overruns (fizzy's
          // apple-touch-icon is 2048px, a megabyte), so one past 100 KB is shrunk to 128px there
          // first, with sips on a Mac or ImageMagick elsewhere.
          const b64 = await exec("sh", ["-c", `f=${quote(src)}; `
            + `if [ "$(wc -c < "$f")" -gt 100000 ]; then t="\${TMPDIR:-/tmp}/herdr-favicon-$$.png"; `
            + `if command -v sips >/dev/null; then sips -Z 128 -s format png "$f" --out "$t" >/dev/null 2>&1 && f="$t"; `
            + `elif command -v convert >/dev/null; then convert "$f" -resize 128x128 "$t" 2>/dev/null && f="$t"; fi; fi; `
            + `base64 < "$f"; [ -n "$t" ] && rm -f "$t"; true`], { on: machine });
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

  /** A space's icon at a size: its favicon, or its initial on its colour, rounded 4px. */
  avatar(w, t, size) {
    const colors = shared("space.colors") ?? {};
    const color = colors[w.id] ?? "ansi6";
    const fill = color.startsWith("#") ? color : (MARK[color] ?? t[color]);
    const favicon = this.icons[`${w.machine ?? ""}|${place(w, panes())}`] || "";
    return favicon
      ? h_flex().size(size).flex_none().rounded(4).overflow_hidden().child(image(favicon).size(size).rounded(4))
      : h_flex().size(size).flex_none().rounded(4).bg(fill).items_center().justify_center()
        .text_size(size * 0.6).map(strong).text_color("#ffffff").child([...w.name][0]?.toUpperCase() ?? "?");
  }

  render() {
    const t = skin();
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
    const rows = this.ordered();
    this.noteTab();
    // The dev server each tab's terminal started, as an address the header can open (tabRows fills
    // it in as it draws them); published only when it changes.
    const servedBefore = JSON.stringify(this.tabServers ?? {});
    this.tabServers = {};
    // The agents list used to set this; without it agent.next and agent.prev lose their order.
    setAgentOrder(rows.flatMap((r) => agents().filter((a) => a.space === r.w.id)).map((a) => a.address));
    // The bar above the sidebar names what the panel shows (mods/chrome-plain draws it).
    const pick = this.current();
    const title = pick.space ? sp.find((x) => x.id === pick.space)?.name ?? "" : pick.machine ?? "This computer";
    if (shared(TITLE) !== title) setShared(TITLE, title);
    // And which machine that is, for the bar's + that makes a new space on it ("" this computer).
    const machine = pick.machine ?? "";
    if (shared(TITLE_MACHINE) !== machine) setShared(TITLE_MACHINE, machine);
    // Narrowed to the rail's width, the sidebar is the rail alone.
    // A 4px band of the sidebar's own navy along the window's foot, under the panel as under the
    // conversation (the chat draws its half).
    const view = h_flex().size_full().min_h(0).pb(4).bg(t.chrome).text_size(13)
      .child(this.rail(t, rows))
      .when(!narrow(), (el) => el.child(this.panel(t, rows)));
    if (JSON.stringify(this.tabServers) !== servedBefore) setShared(TAB_SERVERS, this.tabServers);
    return view;
  }
}
