// One agent's conversation, read from Claude Code's own session log (or Codex's: CODEX_READER).
//
// Claude Code keeps a JSON Lines log per session, at
// ~/.claude/projects/<the folder, every character that is not a letter or digit turned into "-">/<id>.jsonl.
// What ties a terminal to its session is Claude Code's own registry: every running claude writes
// ~/.claude/sessions/<its pid>.json with the session it is in and the folder it started in, and
// herdr-core reports the pid in front of each terminal. So the log shown is that session's, and two
// agents in one folder each get their own. Only where that cannot be read (an older claude, or a
// tool's process in front for a moment) does the newest log under the folder stand in.
//
// Almost none of that file is the conversation. A 22 MB log here held 17 messages and 22 MB of
// tool results, pasted images and request blobs, so reading its tail and picking messages out of
// it here would mean moving megabytes to find a few lines — and `exec` stops at 8 MiB anyway.
// Instead READER (python3, passed with -c, so nothing has to be installed anywhere) reads the log
// where it lives, keeps only what is drawn, and prints that. The first read scans the whole log
// for the last WANT messages; later reads start where the last one stopped, so a poll costs only
// what the agent has written since.

import { exec, hc } from "herdr";

// `hc` has no time limit, and reading a terminal on another machine has been seen to never answer:
// a poll waiting on it never got as far as the conversation. Reads go through `hcWithin`, which
// gives up after a while; it needs a view's timer, which the chat hands over when it starts.
const HC_MS = 8000;
let after = null;
export function useTimer(cx) { after = (ms, fn) => cx.timer.after(ms, fn); }
export function hcWithin(args, ms = HC_MS) {
  if (!after) return hc(args);
  return Promise.race([hc(args), new Promise((_, no) => after(ms, () => no(new Error(`hc ${args[0]}: no answer`))))]);
}

const WANT = 400;           // messages the first read brings back: a long conversation, not a glimpse
// How often to look again for a newer log: a /clear starts one, and the conversation shown has to
// follow it about as fast as the terminal empties. Only the shown agent's log is pulled, and the
// look is one process lookup, so this can be short.
const RELOCATE_MS = 3000;
const STALE_MS = 120000;    // a log quiet this long is nobody's turn in progress

// Prints the kept entries, then "@@<offset>": where the next read starts, always a line boundary.
// Each entry keeps its shape, so the parser below reads log lines and these alike — only the
// weight is gone: a tool result keeps its id and whether it failed, a tool call the few input
// fields its one line shows, and nothing else travels.
const READER = `
import json, os, re, sys
from collections import deque
path, mode, arg = sys.argv[1], sys.argv[2], int(sys.argv[3])
FIELDS = ("description", "command", "file_path", "notebook_path", "pattern", "path", "url", "query")
MAX_LINE = 2000000

def slim(e):
    # Written when a response ends, and never between tool calls: that is the agent going idle.
    if e.get("type") == "system" and e.get("subtype") == "turn_duration":
        return json.dumps({"type": "system", "subtype": "turn_duration"}, separators=(",", ":"))
    # A compaction summary is written as a message of the person's own, but it is the model
    # recapping itself when the context ran out — not something anybody said. Claude Code flags it
    # twice (isCompactSummary, isVisibleInTranscriptOnly) and both only ever mean this.
    if e.get("isCompactSummary") or e.get("isVisibleInTranscriptOnly"):
        return None
    if e.get("type") not in ("user", "assistant") or e.get("isSidechain") or e.get("isMeta"):
        return None
    m = e.get("message") or {}
    c = m.get("content")
    if isinstance(c, list):
        out = []
        for b in c:
            k = b.get("type")
            if k == "text":
                out.append({"type": "text", "text": b.get("text") or ""})
            elif k == "thinking":
                out.append({"type": "thinking", "thinking": b.get("thinking") or ""})
            elif k == "image":
                out.append({"type": "image"})
            elif k == "tool_result":
                out.append({"type": "tool_result", "tool_use_id": b.get("tool_use_id"),
                            "is_error": bool(b.get("is_error"))})
            elif k == "tool_use":
                src = b.get("input") or {}
                # A command is kept whole (within reason): a permission card shows it to be approved,
                # and a cut-off command is not the one being approved.
                inp = {f: str(src[f])[:8000 if f == "command" else 300] for f in FIELDS
                       if isinstance(src.get(f), (str, int, float))}
                if isinstance(src.get("todos"), list):
                    inp["todos"] = [None] * len(src["todos"])
                out.append({"type": "tool_use", "id": b.get("id"), "name": b.get("name"), "input": inp})
        c = out
    return json.dumps({"type": e.get("type"), "uuid": e.get("uuid"),
                       "message": {"role": m.get("role"), "content": c}}, separators=(",", ":"))

# A message typed while the agent works waits in Claude Code's queue, which the log follows: it goes
# in ("enqueue"), then out, either as a message of its own ("dequeue", oldest first, which names
# nothing; the message follows as usual) or into the turn under way ("remove", which names it). That
# last kind is logged only as an attachment, so it is passed on as the message it is. Task
# notifications go through the same queue; they are not anybody's message (commandMode).
def queued(e):
    t = e.get("type")
    if t == "queue-operation":
        if e.get("operation") not in ("enqueue", "dequeue", "remove"):
            return None
        c = e.get("content")
        return json.dumps({"type": "queue", "op": e.get("operation"), "text": c if isinstance(c, str) else ""},
                          separators=(",", ":"))
    a = e.get("attachment") if t == "attachment" else None
    if (isinstance(a, dict) and a.get("type") == "queued_command" and a.get("commandMode") == "prompt"
            and isinstance(a.get("prompt"), str) and not e.get("isSidechain")):
        return json.dumps({"type": "user", "uuid": e.get("uuid"), "message": {"role": "user", "content": a["prompt"]}},
                          separators=(",", ":"))
    return None

# What the footer under the conversation says about this agent: the model that answered last,
# the permission mode in force, and how much of the context window is spent. All three are in the
# log already; none of them is a message, so they travel beside the rows rather than as one.
meta = {}
USED = ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "output_tokens")

# "/model" answers in the log ("Set model to 'Opus 5.5 (default)'", "Kept model as …", quoted in backticks), long before
# the next reply names the model: a switch shows in the footer as soon as it is made.
MODEL_SET = re.compile(r"(?:Set|Kept) model (?:to|as) \\x60?(?:\\x1b\\[[0-9;]*m)?([^\\x60\\x1b(<\\n]+)")
EFFORT_SET = re.compile(r"(?:Set|Kept) effort level (?:to|as) \\x60?(?:\\x1b\\[[0-9;]*m)?([a-z]+)")

def stdout(e):
    # Only a command's own answer counts: a message that merely quotes one ("Set model to X")
    # is someone talking about a switch, not making it.
    m = e.get("message")
    c = m.get("content") if isinstance(m, dict) else e.get("content")
    return c if isinstance(c, str) and c.lstrip().startswith("<local-command-stdout>") else ""

def note(e, raw):
    said = stdout(e) if (b"model to" in raw or b"model as" in raw or b"effort level" in raw) else ""
    if said:
        # The last one in the answer: an entry can carry several commands' answers.
        found = MODEL_SET.findall(said)
        if found and found[-1].strip():
            meta["model"] = found[-1].strip()
        # And "/effort" ("Set effort level to high"), for the same reason.
        found = EFFORT_SET.findall(said)
        if found:
            meta["effort"] = found[-1]
    t = e.get("type")
    # Where the agent works now: an agent can move into a worktree while its terminal stays put.
    c = e.get("cwd")
    if isinstance(c, str) and c and t in ("user", "assistant"):
        meta["cwd"] = c
    if t == "permission-mode":
        meta["mode"] = e.get("permissionMode") or meta.get("mode")
        return True
    # The pull request this conversation opened or was pointed at, which is the one Claude Code's
    # own status line names, whatever branch the terminal happens to be on.
    if t == "pr-link":
        if isinstance(e.get("prNumber"), int) and e.get("prUrl"):
            meta["pr"] = {"number": e["prNumber"], "url": e["prUrl"]}
        return True
    # Nothing in a log names the context window, so the most this conversation ever held stands
    # in for it: a compaction says how big it had grown, and the answers say it the rest of the
    # time. The reader only reports that high-water mark; which window it implies is the drawing's
    # business.
    if t == "system" and e.get("subtype") == "compact_boundary":
        pre = (e.get("compactMetadata") or {}).get("preTokens")
        if isinstance(pre, int) and pre > 0:
            meta["peak"] = max(meta.get("peak", 0), pre)
        return True
    if t == "assistant":
        m = e.get("message") or {}
        model = m.get("model")
        if isinstance(model, str) and not model.startswith("<"):
            meta["model"] = model
        # How hard it was asked to think ("low" … "max"), written beside each reply.
        if isinstance(e.get("effort"), str) and e.get("effort"):
            meta["effort"] = e["effort"]
        u = m.get("usage") or {}
        spent = sum(int(u.get(k) or 0) for k in USED if isinstance(u.get(k), int))
        # The newest answer carries the whole prompt it was given, so its own total is the
        # conversation's: a sum over answers would count the same context once per turn.
        if spent:
            meta["used"] = spent
            meta["peak"] = max(meta.get("peak", 0), spent)
    return False

keep = deque(maxlen=arg) if mode == "head" else None
pos = 0 if mode == "head" else arg
with open(path, "rb") as f:
    f.seek(pos)
    while True:
        raw = f.readline()
        if not raw.endswith(b"\\n"):
            break                      # a line still being written: leave it for the next read
        pos += len(raw)
        # When the conversation began: the first time written in it. Only the first read starts
        # at the top, and what it finds stays (a later read's meta is laid over, never replaces).
        if mode == "head" and "started" not in meta:
            m = re.search(rb'"timestamp":"([^"]+)"', raw[:4000])
            if m:
                meta["started"] = m.group(1).decode()
        if len(raw) > MAX_LINE:
            continue
        if (b'"type":"user"' not in raw and b'"type":"assistant"' not in raw
                and b'"turn_duration"' not in raw and b'"permission-mode"' not in raw and b'"pr-link"' not in raw
                and b'compact_boundary' not in raw and b'model to' not in raw and b'model as' not in raw
                and b'effort level' not in raw and b'"queue-operation"' not in raw and b'"queued_command"' not in raw):
            continue
        try:
            e = json.loads(raw)
        except Exception:
            continue
        if note(e, raw):
            continue
        line = queued(e) or slim(e)
        if line is None:
            continue
        if keep is None:
            sys.stdout.write(line + "\\n")
        else:
            keep.append(line)
if keep:
    sys.stdout.write("\\n".join(keep) + "\\n")
if meta:
    sys.stdout.write("##" + json.dumps(meta, separators=(",", ":")) + "\\n")
sys.stdout.write("@@%d\\n" % pos)
`;

// Codex keeps its own log, one per session: ~/.codex/sessions/<y>/<m>/<d>/rollout-<when>-<id>.jsonl,
// a line per event. CODEX_READER reads it the way READER reads Claude Code's and prints the same
// shapes READER does — a user message, an assistant reply with its tool calls, a tool's result,
// the end of a turn — so everything past the reader draws a Codex conversation like any other.
const CODEX_READER = `
import json, re, sys
from collections import deque
path, mode, arg = sys.argv[1], sys.argv[2], int(sys.argv[3])
MAX_LINE = 2000000
meta = {}
PATCHED = re.compile(r"^\\*\\*\\* (?:Update|Add|Delete) File: (.+)$", re.M)

def dump(e):
    return json.dumps(e, separators=(",", ":"))

def said(uid, role, content):
    return dump({"type": role, "uuid": uid, "message": {"role": role, "content": content}})

def call(p):
    # A shell command, a patch, or a tool of its own: as the one line a collapsed call shows.
    name = p.get("name") or "tool"
    raw = p.get("arguments") if p.get("type") == "function_call" else p.get("input")
    args = {}
    if isinstance(raw, str):
        try:
            args = json.loads(raw)
        except Exception:
            args = {}
    if not isinstance(args, dict):
        args = {}
    if name in ("exec_command", "shell", "local_shell") or p.get("type") == "local_shell_call":
        cmd = args.get("cmd") or args.get("command") or ((p.get("action") or {}).get("command"))
        if isinstance(cmd, list):
            cmd = " ".join(str(x) for x in cmd)
            cmd = re.sub(r"^(?:bash|zsh|sh) -l?c ", "", cmd)
        return "Bash", {"command": str(cmd or "")[:8000]}
    if name == "apply_patch":
        text = raw if isinstance(raw, str) and not args else str(args.get("input") or raw or "")
        files = PATCHED.findall(text)
        return "Edit", {"file_path": files[0].strip() if files else "", "command": text[:8000]}
    inp = {k: str(v)[:300] for k, v in args.items() if isinstance(v, (str, int, float))}
    if isinstance(raw, str) and not args:
        inp["command"] = raw[:8000]
    return name, inp

def convert(e, uid):
    t = e.get("type")
    p = e.get("payload") or {}
    k = p.get("type")
    if t == "turn_context":
        if isinstance(p.get("model"), str):
            meta["model"] = p["model"]
        effort = p.get("effort") or ((p.get("collaboration_mode") or {}).get("settings") or {}).get("reasoning_effort")
        if isinstance(effort, str):
            meta["effort"] = effort
        sandbox = (p.get("sandbox_policy") or {}).get("type")
        approval = p.get("approval_policy")
        plan = ((p.get("collaboration_mode") or {}).get("mode")) == "plan"
        meta["mode"] = ("plan" if plan else "readOnly" if sandbox == "read-only"
                        else "fullAccess" if sandbox == "danger-full-access" else "auto" if sandbox else approval)
        return None
    if t == "event_msg":
        if k == "user_message" and isinstance(p.get("message"), str):
            return said(uid, "user", p["message"])
        if k in ("task_complete", "turn_aborted"):
            return dump({"type": "system", "subtype": "turn_duration"})
        if k == "token_count":
            info = p.get("info") or {}
            last = info.get("last_token_usage") or {}
            if isinstance(last.get("total_tokens"), int):
                meta["used"] = last["total_tokens"]
            # Codex says how big its window is, which Claude Code's log never does.
            if isinstance(info.get("model_context_window"), int):
                meta["limit"] = info["model_context_window"]
        return None
    if t != "response_item":
        return None
    if k == "message" and p.get("role") == "assistant":
        text = "".join(b.get("text") or "" for b in p.get("content") or [] if b.get("type") == "output_text")
        return said(uid, "assistant", [{"type": "text", "text": text}]) if text.strip() else None
    if k == "reasoning":
        text = "\\n\\n".join(b.get("text") or "" for b in p.get("summary") or [] if isinstance(b, dict))
        return said(uid, "assistant", [{"type": "thinking", "thinking": text}]) if text.strip() else None
    if k in ("function_call", "custom_tool_call", "local_shell_call"):
        name, inp = call(p)
        return said(uid, "assistant", [{"type": "tool_use", "id": p.get("call_id") or uid, "name": name, "input": inp}])
    if k in ("function_call_output", "custom_tool_call_output"):
        out = p.get("output")
        text = out if isinstance(out, str) else json.dumps(out)[:4000]
        failed = bool(re.search(r"(?:Process exited with code|exit(?:ed)? code:?) [1-9]", text[:600]))
        return said(uid, "user", [{"type": "tool_result", "tool_use_id": p.get("call_id"), "is_error": failed}])
    return None

keep = deque(maxlen=arg) if mode == "head" else None
pos = 0 if mode == "head" else arg
with open(path, "rb") as f:
    f.seek(pos)
    while True:
        raw = f.readline()
        if not raw.endswith(b"\\n"):
            break
        at = pos
        pos += len(raw)
        if len(raw) > MAX_LINE or b'"world_state"' in raw[:80] or b'"session_meta"' in raw[:80]:
            continue
        try:
            e = json.loads(raw)
        except Exception:
            continue
        line = convert(e, "cx%d" % at)
        if line is None:
            continue
        if keep is None:
            sys.stdout.write(line + "\\n")
        else:
            keep.append(line)
if keep:
    sys.stdout.write("\\n".join(keep) + "\\n")
if meta:
    sys.stdout.write("##" + json.dumps(meta, separators=(",", ":")) + "\\n")
sys.stdout.write("@@%d\\n" % pos)
`;

// The log a codex process writes. It holds the file open, so the process (or the one it runs —
// the npm codex is node starting the real binary) says which; until it has said anything it has
// no log, which is the empty conversation (exit 5). Failing that, the newest interactive session
// started in this folder since the process did. Exit 4: no codex here.
const CODEX_SESSION = `
import glob, json, os, subprocess, sys, time
pid, cwd = int(sys.argv[1]), sys.argv[2]
def kids(p):
    try:
        out = subprocess.run(["pgrep", "-P", str(p)], capture_output=True, text=True).stdout.split()
    except Exception:
        return []
    return [int(x) for x in out] + [k for x in out for k in kids(int(x))]
for p in [pid] + kids(pid):
    try:
        names = subprocess.run(["lsof", "-p", str(p), "-Fn"], capture_output=True, text=True).stdout
    except Exception:
        continue
    for n in names.splitlines():
        if n.startswith("n") and "/.codex/sessions/" in n and n.endswith(".jsonl"):
            sys.stdout.write(n[1:])
            sys.exit(0)
try:
    started = time.mktime(time.strptime(subprocess.run(["ps", "-o", "lstart=", "-p", str(pid)],
        capture_output=True, text=True).stdout.strip()))
except Exception:
    started = 0
logs = sorted(glob.glob(os.path.expanduser("~/.codex/sessions/*/*/*/rollout-*.jsonl")), key=os.path.getmtime, reverse=True)
for f in logs[:40]:
    if os.path.getmtime(f) < started:
        break
    try:
        first = json.loads(open(f).readline())
    except Exception:
        continue
    m = first.get("payload") or {}
    if first.get("type") == "session_meta" and m.get("cwd") == cwd and m.get("originator") != "codex_exec":
        sys.stdout.write(f)
        sys.exit(0)
sys.stdout.write("-")
sys.exit(5)
`;

/** "mac-mini/t8" → "mac-mini"; a local address → null, which \`exec\` reads as this machine. */
export const machineOf = (address) => (address && address.includes("/") ? address.slice(0, address.indexOf("/")) : null);

const slug = (dir) => String(dir).replace(/[^a-zA-Z0-9]/g, "-");
const quote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;

async function sh(script, on) {
  try {
    const r = await exec("sh", ["-c", script], { on });
    return { code: r.code, out: r.stdout ?? "", err: (r.stderr ?? "").trim() };
  } catch (e) {
    return { code: -1, out: "", err: String(e?.message ?? e) };
  }
}

// Prints the log of the session a claude process is in, from its registry entry; exits 4 without
// one, and 5 when the session is known but has not written its log yet (nothing said so far).
const SESSION = `
import json, os, re, sys
try:
    e = json.load(open(os.path.expanduser("~/.claude/sessions/%s.json" % int(sys.argv[1]))))
except Exception:
    sys.exit(4)
slug = re.sub(r"[^a-zA-Z0-9]", "-", e.get("cwd") or "")
path = os.path.expanduser("~/.claude/projects/%s/%s.jsonl" % (slug, e.get("sessionId") or ""))
sys.stdout.write(path)
sys.exit(0 if os.path.isfile(path) else 5)
`;

/** The session running in this terminal: { path, ready } (ready: its log exists yet), or null
 *  when that cannot be told. */
async function sessionLog(address, on, kind, cwd) {
  try {
    const r = await hcWithin(["get", address, "--json"]);
    const pid = JSON.parse(r.stdout || "{}").foreground?.pid;
    if (!pid) return null;
    const found = kind === "codex"
      ? await exec("python3", ["-c", CODEX_SESSION, String(pid), cwd ?? ""], { on })
      : await exec("python3", ["-c", SESSION, String(pid)], { on });
    const path = (found.stdout ?? "").trim();
    if (!path || (found.code !== 0 && found.code !== 5)) return null;
    return { path, ready: found.code === 0 };
  } catch {
    return null;
  }
}

/** The newest .jsonl under the agent's folder. */
async function locate(cwd, on) {
  if (!cwd) return { path: null, why: "This pane has no folder." };
  const r = await sh(`d="$HOME/.claude/projects/"${quote(slug(cwd))}; [ -d "$d" ] || exit 3; ls -t "$d"/*.jsonl 2>/dev/null | head -1`, on);
  if (r.code === 3) return { path: null, why: "No Claude Code conversation for this folder yet." };
  const path = r.out.split("\n")[0]?.trim();
  if (!path) return { path: null, why: r.err || "No conversation log under this folder yet." };
  return { path, why: null };
}

/** Runs READER over the log: `head` brings back the last `arg` messages, `tail` those after byte `arg`. */
async function read(path, mode, arg, on, kind) {
  let r;
  try {
    r = await exec("python3", ["-c", kind === "codex" ? CODEX_READER : READER, path, mode, String(arg)], { on });
  } catch (e) {
    return { err: `python3 could not run (${e?.message ?? e}).` };
  }
  if (r.code !== 0) return { err: (r.stderr ?? "").trim().split("\n").pop() || `The log could not be read (exit ${r.code}).` };
  const lines = String(r.stdout ?? "").split("\n").filter(Boolean);
  const last = lines.pop() ?? "";
  if (!last.startsWith("@@")) return { err: "The log reader answered with something unexpected." };
  let meta = null;
  if (lines[lines.length - 1]?.startsWith("##")) {
    try { meta = JSON.parse(lines.pop().slice(2)); } catch { /* a line half written: next poll */ }
  }
  return { pos: Number(last.slice(2)), lines, meta };
}

// Context Claude Code injects into a user message. It is not what the person typed, so it goes;
// what they typed around it stays, which is why these are cut out rather than the message dropped.
const INJECTED = ["system-reminder", "command-name", "command-message", "command-args", "command-contents",
  "local-command-stdout", "local-command-caveat", "task-notification", "user-prompt-submit-hook"];

export function userText(text) {
  let s = String(text ?? "");
  // What herdr-core types into a terminal it marks with where it came from:
  // `<hc from="zoltan/ppid:40340">the message</hc>`. The message is what was said, and what the
  // chat compares its own just-sent copy against — unwrapped, or every send shows twice.
  s = s.replace(/<hc\b[^>]*>([\s\S]*?)<\/hc>/g, "$1");
  for (const tag of INJECTED) s = s.replace(new RegExp(`<${tag}>[\\s\\S]*?</${tag}>`, "g"), "\n");
  // Pasted text is stored wrapped; it is the person's, so keep it without its wrapper.
  s = s.replace(/<pasted_content[^>]*>([\s\S]*?)<\/pasted_content[^>]*>/g, "$1");
  return s.replace(/\n{3,}/g, "\n\n").trim();
}

// An image sent from the chat goes as its path on the agent's machine, after the words (or, in
// older logs, as "[Image: source: …]"). The path is not what anybody typed, so it comes out of the
// text — or the just-sent copy never matches and the message shows twice — and the image is kept
// by its file name, which is the one the chat pasted it under in data/chat.
const PASTED = /\s*(?:\[Image: source: )?\S*\/(paste-\d+\.(?:png|jpe?g|gif|webp))\]?(?=\s|$)/g;

export function pastedImages(text) {
  const pics = [];
  const rest = String(text ?? "").replace(PASTED, (_m, name) => { pics.push(name); return ""; });
  return { text: rest.trim(), pics };
}

const tail2 = (p) => String(p).split("/").filter(Boolean).slice(-2).join("/");

// A reply is split at its fenced blocks, so every block is a row of its own. A row is the
// smallest thing the list reports a click for — handlers cannot be put on parts of a row — so
// this is what lets one block be copied with a click.
function splitCode(text) {
  const out = [];
  let prose = [], code = null, lang = "", indent = 0, item = 0;
  const flush = () => {
    // After a block inside a list item, the item goes on in lines indented as far as the fence:
    // those are a row of their own, drawn indented under the block, and the list resumes after.
    if (item) {
      const i = prose.findIndex((l) => l.trim() && !l.startsWith(" ".repeat(item)));
      const own = i < 0 ? prose : prose.slice(0, i);
      if (own.join("").trim()) out.push({ k: "assistant", text: own.map((l) => l.slice(item)).join("\n").trim(), indent: true });
      prose = i < 0 ? [] : prose.slice(i);
      item = 0;
    }
    if (prose.join("\n").trim()) out.push({ k: "assistant", text: prose.join("\n") });
    prose = [];
  };
  for (const line of String(text ?? "").split("\n")) {
    const m = /^(\s*)```(.*)$/.exec(line);
    if (m) {
      if (code === null) { flush(); code = []; lang = m[2].trim(); indent = m[1].length; }
      else {
        const pad = " ".repeat(indent);
        out.push({ k: "code", lang, text: code.map((l) => (l.startsWith(pad) ? l.slice(indent) : l)).join("\n"), indent: indent > 0 });
        code = null;
        item = indent;
      }
      continue;
    }
    (code ?? prose).push(line);
  }
  if (code?.length) out.push({ k: "code", lang, text: code.join("\n"), indent: indent > 0 });   // a fence left open
  flush();
  return out;
}

/** The one line a collapsed tool call shows. */
export function toolTitle(name, input) {
  const i = input ?? {};
  switch (name) {
    case "Bash": return i.description || String(i.command ?? "").split("\n")[0];
    case "Read": case "Write": case "Edit": case "NotebookEdit": return tail2(i.file_path || i.notebook_path || "");
    case "Grep": return i.pattern ? `${i.pattern}${i.path ? " in " + tail2(i.path) : ""}` : "";
    case "Glob": return i.pattern || "";
    case "Task": case "Agent": return i.description || "";
    case "WebFetch": return i.url || "";
    case "WebSearch": return i.query || "";
    case "TodoWrite": return `${(i.todos ?? []).length} items`;
    default: return i.description || i.query || tail2(i.file_path || i.path || "") || "";
  }
}

// A dev server the conversation handed back: Tailscale serves it, so its host carries .ts.net and
// its port is the one bin/dev picked. The newest mention wins, and within that message a link with
// a path (a login link) beats the bare origin — it is the one worth opening.
const SERVER = /https:\/\/[A-Za-z0-9._-]+\.ts\.net:\d{2,5}(?:\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]*)?/g;
// The command that serves one, at a command position: the start of the line, or after ; && || ( .
const RAN_SERVER = /(?:^|[\n;&|(]\s*)[^\s;&|]*\b(?:dev-server|bin\/dev)(?=\s|$)/;

// The server itself, not a way in: the host and port, plus the account segment when the link
// carries one (`/181900405/`), with the sign-in path and any query dropped.
function trimServer(url) {
  const m = /^(https:\/\/[^/?#]+)(?:\/(\d+))?/.exec(url);
  return m ? `${m[1]}/${m[2] ? `${m[2]}/` : ""}` : url;
}

export function findServer(rows) {
  // A URL alone is not a server: a conversation that merely talks about one — this feature being
  // built, say — names the same address. What makes it one is this conversation having *run* the
  // thing that serves it, so the script has to sit where a command goes, not be an argument to
  // `grep` or `head` reading it.
  const started = rows.some((r) => r.k === "tools"
    && (r.calls ?? []).some((c) => RAN_SERVER.test(c.cmd ?? "")));
  if (!started) return null;
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    const text = r.k === "tools" ? (r.calls ?? []).map((c) => c.title ?? "").join(" ") : (r.text ?? "");
    const found = [...String(text).matchAll(SERVER)].map((m) => m[0].replace(/[.,)\]]+$/, ""));
    if (!found.length) continue;
    // A link with a path is preferred because that is where the account segment is; what comes
    // after it is trimmed away.
    return trimServer(found.find((u) => /\.ts\.net:\d+\/.+/.test(u)) ?? found[0]);
  }
  return null;
}

/** The rows one agent's chat draws, kept in step with its log. */
export class Log {
  constructor(address, cwd, kind = "claude") {
    this.address = address;
    this.cwd = cwd;
    this.kind = kind;       // whose log: "claude" (Claude Code) or "codex"
    this.on = machineOf(address);
    this.path = null;
    this.err = null;
    this.locatedAt = 0;
    this.reset();
  }

  reset() {
    this.off = -1;
    this.meta = {};         // model, permission mode, tokens spent: what the footer says
    this.metaChanged = false;
    this.ended = false;
    this.rows = [];
    this.group = null;      // the open run of tool calls, collapsed into one row
    this.calls = new Map(); // tool_use id → its entry in a group, so its result can mark it
    this.changed = false;
  }

  /** True while the agent looks busy: a tool call still waiting for its answer, or a log that grew
   *  a moment ago. An agent that reports no status — a claude started by hand in a shell — has
   *  nothing else to go on. */
  busy() {
    if (!this.rows.length || this.ended) return false;
    // A log that has not moved in minutes belongs to an agent that stopped, however it stopped —
    // interrupted, killed, or quit before it could write its turn down.
    return Date.now() - (this.grewAt ?? 0) <= STALE_MS;
  }

  /** Look for the log again on the next poll: something was just sent that starts a new one. */
  relocate() { this.locatedAt = 0; }

  // One poll: find the log if needed, then take what the reader has for us.
  async pull() {
    const now = Date.now();
    if (!this.path || this.waiting || now - this.locatedAt > RELOCATE_MS) {
      // The session's own log first. A log found that way is kept when a later look cannot say
      // (a tool's process in front of claude for a moment): the folder's newest would be a guess,
      // and in a folder two agents share, the other one's conversation.
      const own = await sessionLog(this.address, this.on, this.kind, this.cwd);
      if (own) this.bySession = true;
      // A session that has said nothing yet has no log: it is an empty conversation, looked for
      // again on every poll so its first message shows as soon as it is written.
      this.waiting = Boolean(own && !own.ready);
      if (this.waiting) {
        this.locatedAt = Date.now();
        if (this.path) { this.path = null; this.reset(); }
        this.err = "Nothing said in this conversation yet.";
        return true;
      }
      const found = own ? { path: own.path, why: null }
        : this.bySession && this.path ? { path: this.path, why: null }
        : this.kind === "codex" ? { path: null, why: "No Codex conversation found for this terminal." }
        : await locate(this.cwd, this.on);
      this.locatedAt = Date.now();
      if (found.path && found.path !== this.path) { this.path = found.path; this.reset(); this.changed = true; }
      this.err = found.why;
      if (!this.path) return true;
    }
    const first = this.off < 0;
    const r = await read(this.path, first ? "head" : "tail", first ? WANT : this.off, this.on, this.kind);
    if (r.err) { this.err = r.err; return true; }
    this.err = null;
    if (r.pos < this.off) { this.reset(); return true; }   // the log was replaced under us
    this.off = r.pos;
    // A later read only sees what was written since, so what it says about the agent is laid
    // over what is known rather than replacing it.
    if (r.meta) {
      const next = { ...this.meta, ...r.meta };
      if (JSON.stringify(next) !== JSON.stringify(this.meta)) { this.meta = next; this.metaChanged = true; }
    }
    if (!r.lines.length) {
      const moved = this.metaChanged === true;   // nothing said, but what is known of it changed
      this.metaChanged = false;
      return moved;
    }
    this.metaChanged = false;
    this.changed = false;
    for (const line of r.lines) this.ingest(line);
    if (this.changed) this.grewAt = Date.now();
    return this.changed;
  }

  openGroup(id) {
    if (!this.group) {
      this.group = { id: `${id}-tools`, k: "tools", calls: [] };
      this.rows.push(this.group);
      this.changed = true;
    }
    return this.group;
  }

  closeGroup() { this.group = null; }

  push(row) { this.closeGroup(); this.rows.push(row); this.changed = true; }

  ingest(line) {
    // Most of a log by weight is attachments and request blobs, some of them megabytes on one line.
    // This keeps them out of JSON.parse; a line that passes is still checked properly below.
    if (!/"type":"(user|assistant|queue)"|"turn_duration"/.test(line)) return;
    let e;
    try { e = JSON.parse(line); } catch { return; }
    // Sub-agents keep their own conversation; this view is the one the person is in.
    if (e.isSidechain || e.isMeta || e.isCompactSummary || e.isVisibleInTranscriptOnly) return;
    if (e.type === "queue") { this.queue(e); return; }
    if (e.type === "system") {       // the turn ended: nothing more is coming until someone asks
      this.ended = true;
      // Nothing waits past the end of a turn: what was queued goes in next. And what this read
      // never saw taken out (its "enqueue" before the window, say) doesn't stay forever.
      this.queued = [];
      this.closeGroup();
      this.changed = true;
      return;
    }
    this.ended = false;
    if (e.type === "user") {
      const c = e.message?.content;
      if (this.shell(e, typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => b.text ?? "").join("") : "")) return;
      if (typeof c === "string") {
        const { text, pics } = pastedImages(userText(c));
        if (text || pics.length) this.push({ id: e.uuid, k: "user", text, images: 0, pics });
        return;
      }
      if (!Array.isArray(c)) return;
      let text = "", images = 0;
      for (const b of c) {
        if (b.type === "tool_result") this.result(b);
        else if (b.type === "text") text += b.text ?? "";
        else if (b.type === "image") images++;
      }
      const { text: clean, pics } = pastedImages(userText(text));
      if (clean || images || pics.length) this.push({ id: e.uuid, k: "user", text: clean, images, pics });
      return;
    }
    if (e.type !== "assistant") return;
    for (const b of e.message?.content ?? []) {
      if (b.type === "text" && String(b.text ?? "").trim()) {
        splitCode(b.text).forEach((part, i) => this.push({ id: `${e.uuid}-t${i}`, ...part }));
      } else if (b.type === "thinking" && String(b.thinking ?? "").trim()) {
        this.push({ id: `${e.uuid}-k`, k: "think", text: b.thinking });
      } else if (b.type === "tool_use") {
        const call = { id: b.id, name: b.name, title: toolTitle(b.name, b.input), state: "running",
          cmd: String((b.input ?? {}).command ?? ""), desc: String((b.input ?? {}).description ?? ""),
          file: String((b.input ?? {}).file_path ?? (b.input ?? {}).notebook_path ?? "") };
        this.openGroup(e.uuid).calls.push(call);
        this.calls.set(b.id, call);
        this.changed = true;
      }
    }
  }

  // The queue, as READER passes it on: what is waiting is in the order it was typed.
  queue(e) {
    const q = this.queued ??= [];
    if (e.op === "enqueue") q.push(e.text ?? "");
    else if (e.op === "dequeue") q.shift();
    else { const i = q.indexOf(e.text ?? ""); if (i >= 0) q.splice(i, 1); }
    this.changed = true;
  }

  /** The messages typed while the agent works, still waiting for it: their words, oldest first. */
  pending() {
    return (this.queued ?? []).map((s) => userText(s)).filter(Boolean);
  }

  // A command the person ran themselves ("! git pull") is logged as two messages of theirs: the
  // command, then what it printed. The command shows as theirs, as code; its output, which the
  // agent reads but nobody said, is left out.
  shell(e, text) {
    const s = String(text).trim();
    const cmd = /^<bash-input>([\s\S]*?)<\/bash-input>$/.exec(s);
    if (cmd) {
      const line = cmd[1].trim();
      const ticks = "`".repeat(Math.max(0, ...(line.match(/`+/g) ?? []).map((m) => m.length)) + 1);
      // A command of several lines is a block, as markdown can't break a line inside backticks.
      const text = line.includes("\n") ? `\`\`\`sh\n${line}\n\`\`\`` : `${ticks} ! ${line} ${ticks}`;
      this.push({ id: e.uuid, k: "user", text, images: 0 });
      return true;
    }
    return /^<bash-(stdout|stderr)>/.test(s);
  }

  // A tool's answer, which only marks the call it belongs to. An id from before the read window
  // has no call here, and is ignored.
  result(b) {
    const call = this.calls.get(b.tool_use_id);
    if (!call) return;
    call.state = b.is_error ? "error" : "ok";
    this.changed = true;
  }
}
