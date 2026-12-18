# 用途：从 MeterSphere 源码机械抽取「全部 HTTP 端点台账」，写到 .tmp 供实现 agent 引用。
# 只读源码，不写仓库任何受版本管理的文件。
import json
import os
import re

ROOT = os.environ.get("MS_SRC", r"D:/item/metersphere")
# 产物落点：web/.tmp/parity/（gitignore）。尺子进版本库，**读数不进** ——
# 生成物一旦提交就有第二套真相，且 MS 源码升级后旧 JSON 会假装自己还是事实。
OUT = os.environ.get("TP_PARITY_OUT") or os.path.join(
    os.environ.get("TP_REPO", r"D:/item/ai-test"), "web", ".tmp", "parity")
os.makedirs(OUT, exist_ok=True)


# 模块目录 -> (service name, 端口)
MODULES = [
    ("api-test", "api", "8004"),
    ("test-track", "track", "8005"),
    ("ui-test", "ui", "8008"),
    ("performance-test", "performance", "8003"),
    ("system-setting", "setting", "8001"),
    ("project-management", "project", "8002"),
    ("report-stat", "report", "8006"),
    ("workstation", "workstation", "8007"),
    ("framework/sdk-parent/sdk", "（随各服务加载）", "-"),
    ("framework/sdk-parent/xpack-interface", "（接口声明）", "-"),
]

MAP_ANN = re.compile(
    r'@(Get|Post|Put|Delete|Patch|Request)Mapping\s*(?:\(\s*(?P<body>[^)]*)\))?', re.S)
PERM = re.compile(r'@RequiresPermissions\s*\((?P<body>.*?)\)\s*(?:\n\s*@Logical)?', re.S)
LOGICAL = re.compile(r'logical\s*=\s*Logical\.(AND|OR)')
AUDIT = re.compile(r'@MsAuditLog\s*\((?P<body>[^;]*?)\)\s*\n', re.S)
NOTICE = re.compile(r'@SendNotice\s*\((?P<body>[^)]*)\)')
OWNER = re.compile(r'@CheckOwner\s*\((?P<body>[^)]*)\)')
CLASS_MAP = re.compile(r'@RequestMapping\s*\(\s*(?:value\s*=\s*)?"(?P<p>[^"]*)"')
CONST = re.compile(r'PermissionConstants\.([A-Z0-9_]+)')
STR = re.compile(r'"([^"]*)"')
PERM_JSON_NAME = re.compile(r'PermissionConstants\.([A-Z0-9_]+)')

# PermissionConstants.java -> 常量名: 权限串
CONSTS = {}
for dirpath, _dirnames, filenames in os.walk(ROOT):
    if "PermissionConstants.java" in filenames:
        p = os.path.join(dirpath, "PermissionConstants.java")
        txt = open(p, encoding="utf-8", errors="replace").read()
        for m in re.finditer(r'String\s+([A-Z0-9_]+)\s*=\s*"([^"]+)"', txt):
            CONSTS[m.group(1)] = m.group(2)

def resolve_perms(body):
    """把 @RequiresPermissions 体里的常量/字面量解析成权限串"""
    out = []
    for c in CONST.findall(body):
        if c in CONSTS:
            out.append(CONSTS[c])
        else:
            out.append("??" + c)
    for s in STR.findall(re.sub(r'PermissionConstants\.[A-Z0-9_]+', '', body)):
        if ":" in s:
            out.append(s)
    seen, res = set(), []
    for x in out:
        if x not in seen:
            seen.add(x)
            res.append(x)
    return res

def first_paths(body):
    """从注解体里取路径（支持 value= / path= / 裸串 / {}）"""
    if not body:
        return [""]
    vs = re.search(r'(?:value|path)\s*=\s*\{?(?P<v>(?:"[^"]*"(?:\s*,\s*"[^"]*")*)|\{[^}]*\})', body, re.S)
    src = vs.group("v") if vs else body
    ps = STR.findall(src)
    # method= 之类剔除
    ps = [p for p in ps if not re.match(r'^(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS|REQUEST)$', p)]
    if not ps:
        ps = [p for p in STR.findall(body) if ("/" in p or p == "") and "perm" not in p]
    return ps or [""]

def join(cls, meth):
    """Spring 的真实拼接：类前缀 + 方法路径，缺前导斜杠就粘连（MS 已知缺陷）"""
    cls = (cls or "").rstrip("/")
    meth = meth or ""
    if not meth:
        return cls or "/"
    if meth.startswith("/"):
        return cls + meth
    return cls + "/" + meth

def clean_doc(block):
    """取方法上方注释的首句做功能说明"""
    lines = []
    for ln in block.splitlines():
        ln = ln.strip()
        ln = re.sub(r'^/\*+|\*+/$', '', ln).strip()
        ln = re.sub(r'^\*+', '', ln).strip()
        ln = re.sub(r'^//+', '', ln).strip()
        if not ln or ln.startswith("@") or ln.startswith("public") or ln.startswith("private"):
            continue
        if re.match(r'^(Copyright|Licensed|Unless|distributed|You may|warranties)', ln, re.I):
            continue
        lines.append(ln)
    for ln in lines:
        if len(ln) >= 4:
            return ln[:80]
    return ""

rows = []
for mod, svc, _port in MODULES:
    base = os.path.join(ROOT, mod.replace("/", os.sep), "backend", "src", "main", "java")
    if not os.path.isdir(base):
        base = os.path.join(ROOT, mod.replace("/", os.sep), "src", "main", "java")
    if not os.path.isdir(base):
        continue
    for dirpath, _dirnames, filenames in os.walk(base):
        for fn in filenames:
            if not fn.endswith(".java"):
                continue
            path = os.path.join(dirpath, fn)
            txt = open(path, encoding="utf-8", errors="replace").read()
            if "@RestController" not in txt and "@Controller" not in txt:
                continue
            cm = CLASS_MAP.search(txt)
            cls_prefix = cm.group("p") if cm else ""
            # 类声明位置：在它之前出现的 @RequestMapping 是「类级前缀」，不是端点
            cls_decl = re.search(r'\b(?:public\s+)?(?:abstract\s+)?(?:class|interface)\s+\w+', txt)
            cls_at = cls_decl.start() if cls_decl else 0
            # 逐个方法映射注解
            for m in MAP_ANN.finditer(txt):
                if m.start() < cls_at:
                    continue
                ann = m.group(1).upper()
                if ann == "REQUEST":
                    body = m.group("body") or ""
                    if re.search(r'method\s*=', body):
                        ann = re.search(r'RequestMethod\.(\w+)', body).group(1).upper()
                pre = txt[max(0, m.start() - 1400):m.start()]
                # 只取紧邻本注解之前的注释块（最后一段 /** */ 或 //）
                blocks = re.findall(r'(?:/\*[\s\S]*?\*/|//[^\n]*(?:\n[ \t]*//[^\n]*)*)', pre)
                doc = clean_doc(blocks[-1]) if blocks else ""
                tail = pre[-1200:]
                pm = None
                for pm2 in PERM.finditer(tail):
                    pm = pm2
                perms = resolve_perms(pm.group("body")) if pm else []
                logical = "OR"
                if pm:
                    lm = LOGICAL.search(pm.group("body"))
                    if lm:
                        logical = lm.group(1)
                am = None
                for am2 in AUDIT.finditer(tail):
                    am = am2
                audit = ""
                if am:
                    t = re.search(r'moduleType\s*=\s*ModuleType\.(\w+)', am.group("body"))
                    a = re.search(r'moduleEvent\s*=\s*ModuleEvent\.(\w+)', am.group("body"))
                    if t or a:
                        audit = (t.group(1) if t else "?") + "/" + (a.group(1) if a else "?")
                nm = re.findall(r'@SendNotice\s*\(([^)]*)\)', tail)
                om = re.findall(r'@CheckOwner\s*\(([^)]*)\)', tail)
                sig = re.search(r'(?:public|private|protected)\s+[\w<>,\[\]\.\?\s]+?\s+(\w+)\s*\(', txt[m.end():m.end()+600])
                for p in first_paths(m.group("body")):
                    rows.append({
                        "mod": mod, "svc": svc, "file": os.path.relpath(path, ROOT).replace("\\", "/"),
                        "cls_file": fn, "java": sig.group(1) if sig else "",
                        "method": ann if ann in ("GET", "POST", "PUT", "DELETE", "PATCH") else "ANY",
                        "path": join(cls_prefix, p), "perms": perms, "logical": logical,
                        "audit": audit, "notice": bool(nm), "owner": bool(om), "doc": doc,
                    })

# permission.json 汇总（权限全集）
permjson = {}
for dirpath, _dirnames, filenames in os.walk(ROOT):
    if "permission.json" in filenames and os.sep + "resources" in dirpath:
        try:
            data = json.load(open(os.path.join(dirpath, "permission.json"), encoding="utf-8"))
        except Exception:
            continue
        names = []
        def walk(x, names):
            if isinstance(x, dict):
                if x.get("id") and ":" in str(x.get("id")):
                    names.append(x["id"])
                for v in x.values():
                    walk(v, names)
            elif isinstance(x, list):
                for v in x:
                    walk(v, names)
        walk(data, names)
        permjson[os.path.relpath(dirpath, ROOT).replace("\\", "/")] = sorted(set(names))

outdir = OUT
with open(os.path.join(outdir, "ms-endpoints.json"), "w", encoding="utf-8") as f:
    json.dump({"rows": rows, "permjson": permjson}, f, ensure_ascii=False, indent=1)

lines = ["# MeterSphere v2.10 端点台账（源码机械抽取，非人工摘要）", ""]
lines.append(f"共 {len(rows)} 条映射；网关前缀 = /{{service-id}} + 本表路径。")
lines.append("")
by_mod = {}
for r in rows:
    by_mod.setdefault(r["mod"], []).append(r)
for mod, svc, port in MODULES:
    rs = by_mod.get(mod) or []
    if not rs:
        continue
    lines.append(f"\n## {mod}（service `{svc}`，端口 {port}）— {len(rs)} 端点\n")
    by_file = {}
    for r in rs:
        by_file.setdefault((r["cls_file"], r["file"]), []).append(r)
    for (fn, fp), items in sorted(by_file.items()):
        lines.append(f"\n### {fn}（{len(items)}）\n`{fp}`\n")
        lines.append("| 方法 | 路径 | 权限点 | 审计 | 通知 | 属主 | Java 方法 | 说明 |")
        lines.append("|---|---|---|---|---|---|---|---|")
        for r in items:
            pm = (" / ".join(r["perms"]) if r["perms"] else "—") + (
                "（AND）" if r["logical"] == "AND" and len(r["perms"]) > 1 else "")
            lines.append(
                f'| {r["method"]} | `{r["path"]}` | {pm} | {r["audit"] or "—"} | '
                f'{"N" if r["notice"] else "—"} | {"O" if r["owner"] else "—"} | '
                f'{r["java"]} | {r["doc"] or "—"} |'
            )
with open(os.path.join(outdir, "ms-endpoints.md"), "w", encoding="utf-8") as f:
    f.write("\n".join(lines) + "\n")

print("rows =", len(rows))
print("modules:", {m: len(v) for m, v in by_mod.items()})
print("perm.json files:", {k: len(v) for k, v in permjson.items()})
print("const resolved:", len(CONSTS))
