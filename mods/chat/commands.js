// The slash commands an agent takes: Claude Code's own, and the skills and commands it finds on
// its machine — the person's (~/.claude), the project's (.claude in its folder or one above it),
// and those of the plugins that are turned on, named "plugin:skill" as the terminal names them.

import { exec } from "herdr";

const FRESH_MS = 60000;   // between looks at one machine's folder

// Claude Code's own, which are not files anywhere.
const BUILTIN = [
  ["add-dir", "Add a working directory"],
  ["agents", "Manage agent configurations"],
  ["clear", "Clear the conversation and start a new one"],
  ["compact", "Compact the conversation, keeping a summary"],
  ["config", "Open the settings"],
  ["context", "Show how the context window is spent"],
  ["cost", "Show the cost of this session"],
  ["doctor", "Check the installation"],
  ["effort", "Set the effort level"],
  ["exit", "Quit"],
  ["export", "Export the conversation"],
  ["help", "Show help"],
  ["hooks", "Manage hooks"],
  ["init", "Write a CLAUDE.md for this project"],
  ["mcp", "Manage MCP servers"],
  ["memory", "Edit memory files"],
  ["model", "Choose the model"],
  ["permissions", "Manage tool permissions"],
  ["plugin", "Manage plugins"],
  ["resume", "Resume an earlier conversation"],
  ["review", "Review a pull request"],
  ["rewind", "Go back to an earlier point"],
  ["status", "Show the version, model and account"],
  ["todos", "Show the todo list"],
  ["usage", "Show plan usage"],
].map(([name, desc]) => ({ name, desc, kind: "builtin" }));

const SCAN = String.raw`
import json, os, re, sys
home = os.path.expanduser("~")
cwd = sys.argv[1] if len(sys.argv) > 1 and sys.argv[1] else home
out, seen = [], set()
def front(path):
    try: text = open(path, encoding="utf-8", errors="ignore").read(6000)
    except Exception: return {}, ""
    meta, body = {}, text
    m = re.match(r"---\s*\n(.*?)\n---\s*\n?", text, re.S)
    if m:
        body = text[m.end():]
        key = None
        for line in m.group(1).split("\n"):
            k = re.match(r"([A-Za-z_-]+):\s*(.*)$", line)
            if k and not line.startswith((" ", "\t")):
                key, val = k.group(1), k.group(2).strip()
                meta[key] = "" if val in ("|", ">", "|-", ">-") else val.strip("'\"")
            elif key and line.strip():
                meta[key] = (meta[key] + " " + line.strip()).strip()
    return meta, body
def add(name, path, kind):
    if not name or name in seen: return
    meta, body = front(path)
    desc = meta.get("description") or next((l.strip("# ").strip() for l in body.split("\n") if l.strip()), "")
    seen.add(name)
    out.append({"name": name, "desc": desc[:240], "kind": kind})
def skills(root, prefix, kind):
    if not os.path.isdir(root): return
    for dirpath, dirs, files in os.walk(root, followlinks=True):
        if dirpath[len(root):].count(os.sep) > 2: dirs[:] = []; continue
        if os.path.basename(dirpath) == "synced" and dirpath != root: dirs[:] = []; continue
        if "SKILL.md" in files:
            dirs[:] = []
            p = os.path.join(dirpath, "SKILL.md")
            # A name that can't be typed after a slash ("Code Review Distributor") is the folder's.
            name = front(p)[0].get("name") or ""
            if not re.fullmatch(r"[\w.:-]+", name): name = os.path.basename(dirpath)
            add(prefix + name, p, kind)
def commands(root, prefix, kind):
    if not os.path.isdir(root): return
    for dirpath, dirs, files in os.walk(root, followlinks=True):
        for f in sorted(files):
            if f.endswith(".md"):
                rel = os.path.relpath(os.path.join(dirpath, f[:-3]), root)
                add(prefix + rel.replace(os.sep, ":"), os.path.join(dirpath, f), kind)
# The project's, from its folder up to the home folder.
d = os.path.abspath(cwd)
while d.startswith(home) and d != home:
    skills(os.path.join(d, ".claude", "skills"), "", "project")
    commands(os.path.join(d, ".claude", "commands"), "", "project")
    d = os.path.dirname(d)
# Those synced from claude.ai sit a folder deeper, and go by the name the account gives them.
synced = os.path.join(home, ".claude", "skills", "synced")
if os.path.isdir(synced):
    for b in sorted(os.listdir(synced)):
        if not b.startswith("."): skills(os.path.join(synced, b), "anthropic-skills:", "user")
skills(os.path.join(home, ".claude", "skills"), "", "user")
commands(os.path.join(home, ".claude", "commands"), "", "user")
try: on = json.load(open(os.path.join(home, ".claude", "settings.json"))).get("enabledPlugins") or {}
except Exception: on = {}
try: plugins = json.load(open(os.path.join(home, ".claude", "plugins", "installed_plugins.json"))).get("plugins") or {}
except Exception: plugins = {}
for key, installs in plugins.items():
    if on and not on.get(key): continue
    name = key.split("@")[0]
    for i in installs[:1]:
        root = i.get("installPath") or ""
        commands(os.path.join(root, "commands"), name + ":", "plugin")
        skills(os.path.join(root, "skills"), name + ":", "plugin")
print(json.dumps(out))
`;

export class Commands {
  constructor() {
    this.found = new Map();   // "machine|folder" -> { at, list }
    this.busy = new Set();
  }

  /** What one agent takes, as known now; a look is started when that is old or not known yet. */
  of(machine, cwd, cx) {
    const key = `${machine ?? ""}|${cwd ?? ""}`;
    const hit = this.found.get(key);
    if ((!hit || Date.now() - hit.at > FRESH_MS) && !this.busy.has(key)) {
      this.busy.add(key);
      cx?.spawn?.(async (cx) => {
        try {
          const r = await exec("python3", ["-c", SCAN, cwd ?? ""], { on: machine || undefined, timeout: 15000 });
          const list = r.code === 0 ? JSON.parse(r.stdout || "[]") : null;
          if (list) { this.found.set(key, { at: Date.now(), list }); cx.notify(); }
        } catch { /* the machine is away: what it had stays */ }
        this.busy.delete(key);
      });
    }
    return [...(hit?.list ?? []), ...BUILTIN];
  }

  /** The ones a half-typed name could be: those it starts first, then those it is part of. */
  static match(list, query, most = 8) {
    const q = query.toLowerCase();
    const starts = [], within = [];
    for (const c of list) {
      const n = c.name.toLowerCase();
      // "pdf" finds "anthropic-skills:pdf" too: a plugin's prefix is not what anyone types first.
      if (n.startsWith(q) || n.split(":").pop().startsWith(q)) starts.push(c);
      else if (q && n.includes(q)) within.push(c);
    }
    const byName = (a, b) => a.name.length - b.name.length || a.name.localeCompare(b.name);
    return [...starts.sort(byName), ...within.sort(byName)].slice(0, most);
  }
}
