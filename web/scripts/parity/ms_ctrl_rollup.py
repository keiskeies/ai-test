# 用途：把 .tmp/ms-endpoints.json 按「模块 → controller」压成摘要（含端点数、权限点集、路径样例），
# 供逐 controller 判定 TestPilot 有无对应能力。输出 .tmp/ms-controllers.md
import os, json, re, collections

HERE = os.environ.get("TP_PARITY_OUT") or os.path.join(
    os.environ.get("TP_REPO", r"D:/item/ai-test"), "web", ".tmp", "parity")
os.makedirs(HERE, exist_ok=True)
d = json.load(open(os.path.join(HERE, "ms-endpoints.json"), encoding="utf-8"))
rows = d["rows"]

# 按 (模块, controller 文件) 归组
g = collections.OrderedDict()
for r in rows:
    k = (r["mod"], r["cls_file"])
    g.setdefault(k, {"rows": [], "perms": set()})
    g[k]["rows"].append(r)
    g[k]["perms"].update(r["perms"])

# TestPilot 侧：模块目录 + @service 名前缀，作为「有没有对应能力」的候选证据
tp = json.load(open(os.path.join(HERE, "tp-surface.json"), encoding="utf-8"))
tp_mods = sorted({s["file"].split("/")[2] for s in tp["services"] if len(s["file"].split("/")) > 2})
tp_names = sorted({s["name"] for s in tp["services"] if s["name"]})
tp_perms = tp["perms_from_services"]

# 领域关键词 -> TestPilot 模块/服务名前缀（只作候选提示，最终判定人工做）
KEY = {
    "definition": ["api_def", "api_def_modul", "api_definition"],
    "case": ["api_case", "func_case", "adb_case", "ui_case", "perf_case"],
    "automation|scenario": ["scenario"],
    "report": ["run_report", "report", "plan_report"],
    "plan": ["testplan", "plan"],
    "review": ["review", "case_review"],
    "issue|defect": ["defect"],
    "module|node": ["module"],
    "env": ["env"],
    "mock": ["mock"],
    "schedule|cron": ["schedule", "cron"],
    "user|member": ["iam", "user", "member"],
    "group|permission": ["iam", "permission"],
    "workspace|org": ["iam", "org", "workspace"],
    "project": ["project"],
    "file|attachment": ["filelib", "file"],
    "performance|load": ["performance", "perf"],
    "ui|element": ["ui"],
    "plugin": ["plugin"],
    "log|operating": ["audit", "log"],
    "quota": ["quota"],
    "pool|resource": ["resource_pool", "pool"],
    "version": ["version"],
    "template|custom_field": ["custom_field", "template"],
    "notice|message|notification": ["notify", "notice", "message"],
    "share": ["share"],
    "workstation|todo|focus|creation": ["workbench"],
    "auth|login": ["iam", "auth"],
    "graph|relationship": ["relationship", "graph"],
    "demand": [],
    "license": ["license"],
    "code|segment|func": ["code_snippet", "custom_func"],
    "errorreport": ["error_report"],
    "apiDefinitionReport": ["run_report"],
}


def cand(perms, paths, fname):
    blob = (fname + " " + " ".join(paths) + " " + " ".join(perms)).lower()
    hits = set()
    for pat, names in KEY.items():
        if re.search(pat, blob):
            for n in names:
                for t in tp_names:
                    if t.startswith(n):
                        hits.add(t.split("_")[0])
                for m in tp_mods:
                    if n.rstrip("_") in m:
                        hits.add("mod:" + m)
    return sorted(hits)[:6]


md = ["# MeterSphere controller 摘要（判定单位）", ""]
md.append(f"- controller 组：{len(g)}；端点总数：{len(rows)}")
md.append(f"- TestPilot：模块 {len(tp_mods)} 个；@service 名 {len(tp_names)} 个；权限位 {len(tp_perms)} 个")
md.append("")
for m in tp_mods:
    md.append(f"  - TP 模块 `{m}`")
md.append("")

order = ["api-test", "test-track", "ui-test", "performance-test", "report-stat",
         "project-management", "system-setting", "workstation",
         "framework/sdk-parent/sdk", "framework/sdk-parent/xpack-interface"]
for mod in order:
    keys = [k for k in g if k[0] == mod]
    if not keys:
        continue
    tot = sum(len(g[k]["rows"]) for k in keys)
    md.append(f"\n## {mod} — {len(keys)} controller / {tot} 端点\n")
    md.append("| controller | 端点 | 类前缀 | 权限点（去重） | TP 候选 | 路径样例 |")
    md.append("|---|---|---|---|---|---|")
    for k in sorted(keys, key=lambda x: -len(g[x]["rows"])):
        v = g[k]
        paths = [r["path"] for r in v["rows"]]
        pfx = collections.Counter("/".join(p.split("/")[:3]) for p in paths).most_common(1)
        c = cand(v["perms"], paths, k[1])
        ps = " ".join(sorted(v["perms"])[:6]) + (" …" if len(v["perms"]) > 6 else "")
        samp = paths[0] if paths else ""
        md.append("| %s | %d | `%s` | %s | %s | `%s` |" % (
            k[1].replace(".java", ""), len(v["rows"]), pfx[0][0] if pfx else "",
            ps or "—", ", ".join(c) or "**无候选**", samp))

with open(os.path.join(HERE, "ms-controllers.md"), "w", encoding="utf-8") as f:
    f.write("\n".join(md) + "\n")
print("controllers:", len(g), "| md bytes:", os.path.getsize(os.path.join(HERE, "ms-controllers.md")))
no = sum(1 for k in g if not cand(g[k]["perms"], [r["path"] for r in g[k]["rows"]], k[1]))
print("no-candidate controllers:", no)
