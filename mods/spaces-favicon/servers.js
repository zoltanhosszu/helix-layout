// Dev servers running on this computer and the other machines, shown by their port on the row of
// the terminal that started them. A dev server is a process of this user's that listens on a TCP
// port, answers HTTP there, and was started from a folder under the home folder: apps the system
// starts sit in "/", and the agents' own helper ports are left out by name. Its terminal is the
// nearest of its ancestors carrying HC_TERMINAL_ID (puma rewrites its own title, environment and
// all, so the server itself often doesn't show it).

import { machines, exec } from "herdr";

const SCAN_MS = 10000;        // between looks on one machine

// Run where the servers are, with the machine's own python: one listing of listening sockets,
// one of their folders, one of every process with its parent and environment, then a quick HTTP
// question to each port.
const SCAN = String.raw`
import json, os, re, subprocess, time, http.client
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
    # Every process of this user's: its parent, and the terminal its environment names (Linux
    # keeps the environment apart from the title, in /proc).
    parent, term, cmds, age = {}, {}, {}, {}
    flag = [] if os.path.isdir("/proc") else ["-E"]
    for line in run("ps", *flag, "-ww", "-U", str(os.getuid()), "-o", "pid=,ppid=,etime=,command=").splitlines():
        f = line.split(None, 3)
        if len(f) < 3 or not f[0].isdigit(): continue
        p = int(f[0]); parent[p] = int(f[1]); cmds[p] = f[3] if len(f) > 3 else ""
        # How long it has run: [[dd-]hh:]mm:ss.
        d, _, hms = f[2].rpartition("-")
        secs = 0
        for x in hms.split(":"): secs = secs * 60 + int(x or 0)
        age[p] = secs + int(d or 0) * 86400
        env = cmds[p]
        if not flag:
            try: env = open("/proc/%d/environ" % p, "rb").read().decode(errors="ignore").replace("\0", " ")
            except Exception: env = ""
        m = re.search(r"\bHC_TERMINAL_ID=(\S+)", env)
        if m: term[p] = m.group(1)
    def started(p):
        seen = set()
        while p and p > 1 and p not in seen:
            seen.add(p)
            if p in term: return term[p]
            p = parent.get(p)
        return None
    for p in procs.values():
        cwd, cmd = p.get("cwd", ""), cmds.get(p["pid"], "")
        exe = os.path.basename(cmd.split(" ")[0]) if cmd else ""
        if not cwd.startswith(home + "/") or "/Library/" in cwd: continue
        if exe in SKIP or p.get("name") in SKIP or (p.get("name") or "")[:1].isdigit(): continue
        # Not the system's random ports (49152 and up), where test runs park their throwaway servers.
        ports = sorted(x for x in p["ports"] if x < 49152 and answers(x))
        if not ports: continue
        out.append({"pid": p["pid"], "ports": ports, "loopback": p["loopback"], "cwd": cwd,
                    "terminal": started(p["pid"]), "since": int((time.time() - age.get(p["pid"], 0)) * 1000)})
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

export class Servers {
  constructor() {
    this.found = {};      // machine ("" here) -> servers found there last time
    this.scanned = {};    // machine -> when it was last looked at
    this.busy = false;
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
      // A terminal elsewhere is addressed by its machine: "mac-mini/t25".
      const list = got ? (got.servers ?? []).map((x) => ({ ...x, machine: due, host: got.host || null,
        terminal: x.terminal && due ? `${due}/${x.terminal}` : x.terminal })) : null;
      if (list && JSON.stringify(list) !== JSON.stringify(this.found[due])) {
        this.found[due] = list;
        cx.notify();
      }
    } catch { /* the machine is away: keep what it showed */ }
    this.busy = false;
  }

  /** The servers a tab's terminals started. One started outside any terminal (or by one since
   *  closed) goes to an agent working in its very folder instead, when `folders` names one. Only
   *  those started since `after` (ms), when given: a conversation cleared leaves the servers the
   *  one before it started running, but they are no longer this one's. */
  of(terminals, folders, after = 0) {
    const out = [];
    for (const list of Object.values(this.found)) {
      for (const s of list ?? []) {
        const own = s.terminal ? terminals.includes(s.terminal) : folders.some((f) => f.machine === s.machine && f.cwd === s.cwd);
        if (own && (s.since ?? 0) >= after) out.push(s);
      }
    }
    return out.sort((a, b) => a.ports[0] - b.ports[0]);
  }

  /** Where a server is opened: the address Tailscale Serve publishes it at, else its machine's
   *  tailnet name when it listens beyond its loopback, else localhost (on this computer; one on
   *  another machine that only listens on its loopback has no address here). */
  address(s) {
    const port = s.ports[0];
    if (s.url) return s.url;
    if (s.host && !s.loopback) return `http://${s.host}:${port}`;
    return s.machine ? null : `http://localhost:${port}`;
  }

  /** The port a server is shown by: on another machine its tailnet one (Serve's, when it publishes it). */
  port(s) {
    const at = s.machine && s.url ? s.url.match(/^\w+:\/\/[^/:]+:(\d+)/)?.[1] ?? null : null;
    return at ?? String(s.ports[0]);
  }
}
