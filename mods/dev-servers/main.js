// Dev servers running on this computer and the other machines, under the spaces in the sidebar.
// A dev server is a process of this user's that listens on a TCP port, answers HTTP there, and was
// started from a folder under the home folder: apps the system starts sit in "/", and the agents'
// own helper ports are left out by name. Click one to open it at its machine's tailnet name; one
// that only listens on its loopback is opened at localhost, through an ssh tunnel from elsewhere. The block resizes itself to
// its rows, down to nothing when none run.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { shared, machines, panes, spaces, run, exec, hc, layout, window as win } from "herdr";

const BLOCK = "servers";      // this mod's block in the layout
const SCAN_MS = 10000;        // between looks on one machine
const MAX_ROWS = 5;
const SERVERS = "chat.servers";   // folder -> the address its agent said its server is at, from the chat mod           // past that the list scrolls

const W05 = "#ffffff0d", W10 = "#ffffff1a", W50 = "#ffffff80";
const strong = (el) => el.font_family("SF Pro Display").font_semibold();
const ICON = 24, PAD = 16, GAP = 12, SECTION = 8;
const HEAD = 40, ROW = 61;

// Run where the servers are, with the machine's own python: one listing of listening sockets,
// one of their folders, one of their commands, then a quick HTTP question to each port.
const SCAN = String.raw`
import json, os, subprocess, http.client
home = os.path.expanduser("~")
SKIP = {"claude", "codex", "adb", "herdr", "herdr-app", "hc", "cursor-agent", "Code Helper"}
os.environ["PATH"] = os.environ.get("PATH", "") + ":/usr/sbin:/usr/bin:/bin:/sbin"
def run(*a):
    try: return subprocess.run(a, capture_output=True, text=True, timeout=8).stdout
    except Exception: return ""
def answers(port):
    for host in ("127.0.0.1", "::1"):
        try:
            c = http.client.HTTPConnection(host, port, timeout=0.8)
            c.request("HEAD", "/")
            c.getresponse()
            return True
        except Exception:
            pass
    return False
procs, pid = {}, None
for line in run("lsof", "-nP", "-iTCP", "-sTCP:LISTEN", "-a", "-u", str(os.getuid()), "-Fpcn").splitlines():
    k, v = line[:1], line[1:]
    if k == "p":
        pid = int(v); procs.setdefault(pid, {"pid": pid, "ports": [], "loopback": True})
    elif k == "c" and pid:
        procs[pid]["name"] = v
    elif k == "n" and pid:
        host, _, port = v.rpartition(":")
        if port.isdigit() and int(port) not in procs[pid]["ports"]:
            procs[pid]["ports"].append(int(port))
        if host not in ("127.0.0.1", "[::1]", "localhost"):
            procs[pid]["loopback"] = False
out = []
if procs:
    ids = ",".join(map(str, procs))
    pid = None
    for line in run("lsof", "-a", "-d", "cwd", "-p", ids, "-Fpn").splitlines():
        if line[:1] == "p": pid = int(line[1:])
        elif line[:1] == "n" and pid in procs: procs[pid]["cwd"] = line[1:]
    for line in run("ps", "-o", "pid=,command=", "-p", ids).splitlines():
        p, _, cmd = line.strip().partition(" ")
        if p.isdigit() and int(p) in procs: procs[int(p)]["cmd"] = cmd.strip()
    for p in procs.values():
        cwd, cmd = p.get("cwd", ""), p.get("cmd", "")
        exe = os.path.basename(cmd.split(" ")[0]) if cmd else ""
        if not cwd.startswith(home + "/") or "/Library/" in cwd: continue
        if exe in SKIP or p.get("name") in SKIP or (p.get("name") or "")[:1].isdigit(): continue
        # Not the system's random ports (49152 and up), where test runs park their throwaway servers.
        ports = sorted(x for x in p["ports"] if x < 49152 and answers(x))
        if not ports: continue
        # A process title can carry its environment (puma's does): only the part before it.
        words = []
        for w in cmd.split(" "):
            if "=" in w and w.split("=")[0].isupper(): break
            words.append(w)
        branch = run("git", "-C", cwd, "branch", "--show-current").strip() or None
        out.append({"pid": p["pid"], "ports": ports, "loopback": p["loopback"], "cwd": cwd, "branch": branch,
                    "name": p.get("name") or exe, "cmd": " ".join(words)[:200]})
# The machine's name on the tailnet, which is where its servers are opened from.
# And what Tailscale Serve publishes there: an app that only trusts its own address (bc3 sends
# anyone at its bare port to a local sign-in) is meant to be opened at that, local port -> https url.
name, served = "", {}
for ts in ("tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"):
    try:
        name = json.loads(run(ts, "status", "--json") or "{}").get("Self", {}).get("DNSName", "").rstrip(".")
    except Exception:
        name = ""
    if not name: continue
    try:
        web = json.loads(run(ts, "serve", "status", "--json") or "{}").get("Web") or {}
    except Exception:
        web = {}
    for at, conf in web.items():
        for path, h in (conf.get("Handlers") or {}).items():
            proxy = h.get("Proxy") or ""
            port = proxy.rsplit(":", 1)[-1].split("/")[0]
            if port.isdigit():
                served.setdefault(int(port), "https://%s%s" % (at.replace(":443", ""), path))
    break
for p in out:
    p["ports"].sort(key=lambda x: x not in served)    # a published port first: that is the one opened
    url = next((served[x] for x in p["ports"] if x in served), None)
    if url: p["url"] = url
print(json.dumps({"host": name, "servers": out}))
`;

const machineOf = (address) => (address && address.includes("/") ? address.slice(0, address.indexOf("/")) : "");
// The checkout a folder belongs to: a worktree under .claude/worktrees (or a worktrees folder) counts as its repo's.
const repoOf = (path) => path.replace(/\/(?:\.claude\/)?worktrees\/[^/]+(?:\/.*)?$/, "");
// Basecamp (bc3) answers its bare address with a hop to Launchpad's sign-in: it is opened at the
// account instead, which goes straight in.
const BASECAMP = /\/bc3$/;
const BASECAMP_PATH = "/181900405/";
const titled = (word) => word.charAt(0).toUpperCase() + word.slice(1);
const base = (path) => path.replace(/\/+$/, "").split("/").pop() || path;

export default class DevServers extends View {
  init(_props, cx) {
    this.found = {};      // machine ("" here) -> servers found there last time
    this.scanned = {};    // machine -> when it was last looked at
    this.busy = false;
    this.targets = {};    // machine -> its ssh target, for tunnels
    this.tunnels = {};    // "machine|port" -> the local port it is reached at
    this.shown = null;
    this.hovered = null;  // the row under the pointer, which shows its stop button    // the height last asked of the layout, so it is asked only on a change
    cx.timer.every(1000, (cx) => cx.spawn((cx) => this.scan(cx)));
    cx.spawn((cx) => this.scan(cx));
  }

  /** One machine at a time, the one looked at longest ago. */
  async scan(cx) {
    if (this.busy) return;
    const names = ["", ...machines().filter((m) => m.name && m.layout === "ready").map((m) => m.name)];
    for (const k of Object.keys(this.found)) if (!names.includes(k)) delete this.found[k];
    const due = names.filter((n) => Date.now() - (this.scanned[n] ?? 0) >= SCAN_MS)
      .sort((a, b) => (this.scanned[a] ?? 0) - (this.scanned[b] ?? 0))[0];
    if (due === undefined) return;
    this.busy = true;
    this.scanned[due] = Date.now();
    try {
      const r = await exec("python3", ["-c", SCAN], { on: due || undefined, timeout: 20000 });
      const got = r.code === 0 ? JSON.parse(r.stdout || "{}") : null;
      const list = got ? (got.servers ?? []).map((x) => ({ ...x, host: got.host || null })) : null;
      if (list && JSON.stringify(list) !== JSON.stringify(this.found[due])) {
        this.found[due] = list;
        cx.notify();
      }
    } catch { /* the machine is away: keep what it showed */ }
    this.busy = false;
  }

  /** The servers as rows, each named for its project. */
  rows() {
    const ps = panes();
    const out = [];
    for (const [machine, list] of Object.entries(this.found)) {
      for (const s of list ?? []) {
        // The agent's own link wins: it names the page to land on (bc3's account path), where the
        // bare address only sends anyone not signed in there off to a sign-in elsewhere.
        const said = (shared(SERVERS) ?? {})[s.cwd];
        out.push({ ...s, machine, url: said ?? s.url, project: this.project(s.cwd, machine, ps) });
      }
    }
    return out.sort((a, b) => a.machine.localeCompare(b.machine) || a.ports[0] - b.ports[0]);
  }

  /** What the server is of: the space working in its repo (named "Basecamp" for bc3), else the
   *  repo's own folder, capitalised. */
  project(cwd, machine, ps) {
    const repo = repoOf(cwd);
    const mine = (s) => (s.machine ?? "") === machine;
    const tabsIn = (s) => new Set((s.tabs ?? []).map((c) => c.id));
    // The space with the most terminals in the repo now, else one started there: where a space
    // was made goes stale (Agota.art began in a bc3 worktree), and one terminal that wandered over
    // from another project's space doesn't make the repo that project's.
    const named = spaces().filter((s) => mine(s) && s.named);
    const inRepo = (s) => ps.filter((p) => tabsIn(s).has(p.tab) && p.cwd && repoOf(p.cwd) === repo).length;
    const space = named.map((s) => [s, inRepo(s)]).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1])[0]?.[0]
      ?? named.find((s) => s.folder && repoOf(s.folder) === repo);
    return space?.name ?? titled(base(repo));
  }

  /** The block takes the height of its rows, and none when there are none. Never hidden: a hidden
   *  block draws nothing, so it would not be here to grow again when a server starts. */
  fit(count) {
    const want = count ? HEAD + Math.min(count, MAX_ROWS) * ROW + SECTION * 2 + 1 : 0;
    if (want === this.shown) return;
    this.shown = want;
    run("layout.resize", { id: BLOCK, px: want });
  }

  openUrl(url) {
    const platform = win()?.platform ?? "macos";
    const argv = platform === "macos" ? ["open", [url]]
      : platform === "windows" ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
    exec(argv[0], argv[1]).catch(() => {});
  }

  /** Where Tailscale Serve publishes it, if it does; else at the machine's tailnet name when the server listens beyond its loopback, on this computer
   *  as on the others. One that only listens on its loopback: localhost here, and from another
   *  machine a tunnel from the same port here (ssh -f leaves once the tunnel is up). */
  async open(s) {
    const port = s.ports[0];
    const go = (url) => this.openUrl(BASECAMP.test(repoOf(s.cwd)) ? url.replace(/^(\w+:\/\/[^/]+).*$/, "$1") + BASECAMP_PATH : url);
    if (s.url) return go(s.url);
    if (s.host && !s.loopback) return go(`http://${s.host}:${port}`);
    if (!s.machine) return go(`http://localhost:${port}`);
    if (!this.targets[s.machine]) {
      try {
        const r = await hc(["machine", "ls", "--json"]);
        for (const m of JSON.parse(r.stdout || "{}").machines ?? []) this.targets[m.name] = m.target;
      } catch { /* no list: nothing to reach it by */ }
    }
    const target = this.targets[s.machine];
    if (!target) return;
    const key = `${s.machine}|${port}`;
    if (!this.tunnels[key]) {
      const r = await exec("ssh", ["-f", "-N", "-o", "ExitOnForwardFailure=yes", "-o", "BatchMode=yes",
        "-L", `${port}:localhost:${port}`, target], { timeout: 15000 }).catch(() => null);
      if (!r || r.code !== 0) return;   // the port is taken here, or ssh can't get in
      this.tunnels[key] = port;
    }
    go(`http://localhost:${this.tunnels[key]}`);
  }

  stop(s, cx) {
    exec("kill", [String(s.pid)], { on: s.machine || undefined })
      .then(() => { this.scanned[s.machine] = 0; })
      .catch(() => {});
    this.found[s.machine] = (this.found[s.machine] ?? []).filter((x) => x.pid !== s.pid);
    cx.notify();
  }

  row(s, many, cx) {
    const id = `${s.machine}-${s.pid}`;
    // Only the port it opens at, on another machine its tailnet one (Serve's, when it publishes it).
    const at = s.machine && s.url ? s.url.match(/^\w+:\/\/[^/:]+:(\d+)/)?.[1] ?? null : null;
    const detail = [many ? s.machine || "This computer" : null, s.branch, `:${at ?? s.ports[0]}`].filter(Boolean).join(" · ");
    const over = this.hovered === id;
    return h_flex().id(`server-${id}`).h(ROW).flex_none().px(PAD).gap(GAP)
      .items_center().rounded(8).cursor_pointer().hover((st) => st.bg(W05))
      .on_hover((on, cx) => {
        if (on) this.hovered = id;
        else if (this.hovered === id) this.hovered = null;
        cx.notify();
      })
      .on_click(() => { this.open(s); })
      .child(svg("mods/dev-servers/globe.svg").size(ICON).flex_none().text_color("#ffffff"))
      .child(v_flex().flex_1().min_w(0).text_color("#ffffff")
        .child(div().h(24).truncate().text_size(16).child(s.project))
        .child(div().h(21).truncate().text_size(14).text_color(W50).child(detail)))
      .child(h_flex().id(`server-stop-${id}`).w(ICON + 8).h(ICON + 8).mx(-4).my(-4).flex_none().rounded(6)
        .items_center().justify_center().cursor_pointer().when(!over, (el) => el.invisible())
        .hover((st) => st.bg(W10)).tooltip("Stop")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.stop(s, cx); })
        .child(svg("mods/dev-servers/stop.svg").size(16).text_color(W50)));
  }

  render(cx) {
    const list = this.rows();
    // Not before the first look here: an empty list then only means nothing has been asked yet.
    if ("" in this.found) this.fit(list.length);
    const many = new Set(list.map((s) => s.machine)).size > 1 || list.some((s) => s.machine);
    return v_flex().size_full().p(SECTION).border_t(1).border_color(W10)
      .child(h_flex().h(HEAD).flex_none().px(PAD).items_center()
        .child(strong(div().text_size(14).text_color(W50).child("Dev servers"))))
      .child(v_flex().id("server-list").flex_1().min_h(0).overflow_y_scroll()
        .children(list.map((s) => this.row(s, many, cx))));
  }
}
