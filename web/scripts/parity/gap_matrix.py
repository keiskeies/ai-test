# 用途：把 MeterSphere 权限点映射到 TestPilot 的**模块作用域**，逐 (对象,动作) 判定能力是否存在。
#
# 为什么不用「服务名前缀」匹配：api_export / functional-cases/export 这类能力，
# 服务名不带实体前缀（api_export 而不是 api_definition_export），按前缀匹配会出**假缺口**。
# 正确口径 = 在该 MS 权限头**归属的 TestPilot 模块**里，找一个「实体词 ∩ 动作词」都命中的
# 服务名或裸路由（routes.py 的上传/导入导出走裸路由，不在 @service 里）。
#
# 输出 gap-matrix.md
import os, json, re, collections

HERE = os.environ.get("TP_PARITY_OUT") or os.path.join(
    os.environ.get("TP_REPO", r"D:/item/ai-test"), "web", ".tmp", "parity")
os.makedirs(HERE, exist_ok=True)
ms = json.load(open(os.path.join(HERE, "ms-endpoints.json"), encoding="utf-8"))
tp = json.load(open(os.path.join(HERE, "tp-surface.json"), encoding="utf-8"))


def mod_of(f):
    # backend/app/modules/<mod>/<file>.py ；shared 与 core 另算
    p = f.replace("\\", "/").split("/")
    return p[3] if len(p) > 3 else "?"


# 模块语料：服务名词元 + 裸路由词元 + 权限位动作词元
corpus = collections.defaultdict(set)
for s in tp["services"]:
    m = mod_of(s["file"])
    corpus[m].update(s["name"].split("_"))
    if s.get("perm"):
        corpus[m].update(s["perm"].split(":"))
for r in tp.get("bare_routes") or []:
    m = mod_of(r["file"])
    seg = re.split(r"[/\-{}]", r["path"])
    corpus[m].update(x for x in seg if x and not x.startswith("_"))

# MS 权限头 -> (中文对象, 归属 TestPilot 模块, 实体词元)
HEAD_MAP = {
    "PROJECT_API_DEFINITION": ("接口定义", ["api_test"], {"api", "definition", "def", "case"}),
    "PROJECT_API_CASE": ("接口用例", ["api_test"], {"api", "case"}),
    "PROJECT_API_SCENARIO": ("接口场景", ["scenario", "execution"], {"scenario"}),
    "PROJECT_API_REPORT": ("接口报告", ["execution"], {"run", "report"}),
    "PROJECT_API_HOME": ("接口首页", ["api_test"], {"api", "home", "summary"}),
    "PROJECT_ERROR_REPORT_LIBRARY": ("误报库", ["project_settings"], {"fake", "error"}),
    "PROJECT_TRACK_CASE": ("功能用例", ["functional"], {"functional", "case"}),
    "PROJECT_TRACK_CASE_MINDER": ("脑图", ["functional"], {"minder", "mind", "tree"}),
    "PROJECT_TRACK_PLAN": ("测试计划", ["testplan"], {"plan"}),
    "PROJECT_TRACK_REVIEW": ("用例评审", ["review"], {"review"}),
    "PROJECT_TRACK_ISSUE": ("缺陷", ["defect"], {"defect", "bug"}),
    "PROJECT_TRACK_REPORT": ("计划报告", ["testplan"], {"plan", "report"}),
    "PROJECT_TRACK_HOME": ("跟踪首页", ["track", "workbench"], {"track", "workbench"}),
    "PROJECT_UI_ELEMENT": ("UI元素", ["ui_test"], {"element"}),
    "PROJECT_UI_SCENARIO": ("UI场景", ["ui_test"], {"ui", "case", "suite"}),
    "PROJECT_UI_REPORT": ("UI报告", ["ui_test"], {"ui", "report"}),
    "PROJECT_PERFORMANCE_TEST": ("压测用例", ["performance"], {"perf", "performance", "case"}),
    "PROJECT_PERFORMANCE_REPORT": ("压测报告", ["performance"], {"perf", "report"}),
    "PROJECT_PERFORMANCE_HOME": ("性能首页", ["performance"], {"perf", "home", "summary"}),
    "PROJECT_ENVIRONMENT": ("环境", ["env"], {"env", "config"}),
    "WORKSPACE_PROJECT_ENVIRONMENT": ("环境组", ["env"], {"env", "group"}),
    "PROJECT_FILE": ("文件库", ["filelib"], {"file", "files", "folder", "attachment", "blob"}),
    "PROJECT_USER": ("项目成员", ["iam"], {"project", "member", "projects"}),
    "WORKSPACE_USER": ("空间成员", ["iam"], {"workspace", "member"}),
    "SYSTEM_USER": ("系统用户", ["iam"], {"user", "users"}),
    "PERSONAL_INFORMATION": ("个人信息", ["iam"], {"personal", "password", "auth", "me"}),
    "PROJECT_GROUP": ("用户组", ["iam"], {"role", "roles", "group"}),
    "SYSTEM_GROUP": ("系统用户组", ["iam"], {"role", "roles", "group"}),
    "SYSTEM_WORKSPACE": ("工作空间", ["iam"], {"workspace"}),
    "SYSTEM_ORGANIZATION": ("组织", ["iam"], {"org"}),
    "PROJECT_MANAGER": ("项目管理", ["project_meta", "iam"], {"project", "projects"}),
    "WORKSPACE_PROJECT_MANAGER": ("空间项目管理", ["iam", "project_meta"], {"project", "workspace"}),
    "PROJECT_TEMPLATE": ("模版", ["project_meta"], {"template", "custom", "field"}),
    "PROJECT_CUSTOM_CODE": ("自定义脚本", ["project_settings"], {"script"}),
    "PROJECT_APP_MANAGER": ("应用管理", ["project_settings"], {"application"}),
    "PROJECT_MESSAGE": ("消息通知", ["notify"], {"notify", "channel", "inbox", "subscription"}),
    "PROJECT_SCHEDULE": ("定时任务", ["schedule"], {"schedule", "task"}),
    "SYSTEM_SETTING": ("系统参数", ["platform_ops", "iam"], {"system", "parameters", "info", "setting"}),
    "SYSTEM_TEST_POOL": ("资源池", ["platform_ops"], {"pool", "resource"}),
    "SYSTEM_PLUGIN": ("插件", ["platform_ops"], {"plugin"}),
    "SYSTEM_QUOTA": ("系统配额", ["iam"], {"quota"}),
    "WORKSPACE_QUOTA": ("空间配额", ["iam"], {"quota", "workspace"}),
    "SYSTEM_OPERATING_LOG": ("系统日志", ["audit", "platform_ops"], {"audit", "log", "operating"}),
    "WORKSPACE_OPERATING_LOG": ("空间日志", ["audit", "platform_ops"], {"audit", "log"}),
    "WORKSPACE_SERVICE": ("第三方集成", ["platform_ops"], {"integration"}),
    "PROJECT_ENTERPRISE_REPORT": ("企业报表", ["analysis"], {"report", "analysis"}),
    "PROJECT_REPORT_STATISTICS": ("报表统计", ["analysis"], {"report", "analysis", "snapshot"}),
    "PROJECT_JENKINS_MANAGEMENT": ("Jenkins", [], set()),
}

# MS 动作 token -> (动词词元候选, 附加模块)
ACT_MAP = {
    "READ": (["list", "get", "detail", "tree", "options", "overview", "resolve", "mine"], []),
    "CREATE": (["create", "add", "set"], []),
    "CREATE_API": (["create"], []),
    "CREATE_CASE": (["create"], []),
    "CREATE_GROUP": (["create"], []),
    "ADD_USER": (["member_set", "add", "set"], []),
    "ADD_PUBLIC": (["public", "publish"], ["publiccase"]),
    "EDIT": (["update", "set", "rename"], []),
    "EDIT_API": (["update"], []),
    "EDIT_CASE": (["update"], []),
    "EDIT_GROUP": (["update"], []),
    "EDIT_PASSWORD": (["password"], []),
    "DELETE": (["delete", "purge", "remove", "revoke"], []),
    "DEL": (["delete"], []),
    "DELETE_API": (["delete", "purge"], []),
    "DELETE_CASE": (["delete", "purge"], []),
    "DELETE_USER": (["member_remove", "remove"], []),
    "DELETE_GROUP": (["delete"], []),
    "COPY": (["copy", "clone"], []),
    "COPY_API": (["copy"], []),
    "COPY_CASE": (["copy"], []),
    "COPY_GROUP": (["copy"], []),
    "BATCH_COPY": (["copy"], []),
    "MOVE": (["move"], []),
    "MOVE_BATCH": (["move"], []),
    "BATCH_MOVE": (["move"], []),
    "RECOVER": (["restore"], []),
    "REDUCTION": (["restore"], []),
    "BATCH_REDUCTION": (["restore"], []),
    "RUN": (["run", "execute"], []),
    "DEBUG": (["debug"], []),
    "SCHEDULE": (["schedule"], ["schedule"]),
    "IMPORT": (["import"], []),
    "IMPORT_API": (["import"], []),
    "IMPORT_SCENARIO": (["import"], []),
    "EXPORT": (["export", "download"], []),
    "EXPORT_API": (["export"], []),
    "EXPORT_SCENARIO": (["export"], []),
    "UPLOAD": (["upload", "blob"], []),
    "DOWNLOAD": (["download", "content"], []),
    "MOCK": (["mock"], ["mock"]),
    "COMMENT": (["comment"], []),
    "REVIEW": (["verdict", "review", "result"], []),
    "RELEVANCE_OR_CANCEL": (["relate", "relevance", "link", "ref"], []),
    "CASE_BATCH_DELETE": (["delete"], []),
    "CASE_BATCH_EDIT": (["update"], []),
    "BATCH_DELETE": (["delete"], []),
    "BATCH_EDIT": (["update"], []),
    "BATCH_ADD_PUBLIC": (["public"], ["publiccase"]),
    "BATCH": (["batch"], []),
    "SETTING_PERMISSION": (["perm", "permission"], []),
    "OPERATE": (["minder", "note"], []),
    "CREATE_PERFORMANCE": (["perf", "convert", "from"], ["performance"]),
    "CREATE_PERFORMANCE_BATCH": (["perf", "from"], ["performance"]),
    "JAR": ([], []),
    "THIRD_ACCOUNT": ([], []),
    "API_TEMPLATE": (["template"], []),
    "CASE_TEMPLATE": (["template"], []),
    "ISSUE_TEMPLATE": (["template"], []),
    "CUSTOM": (["custom", "field"], []),
}

OUT_OF_SCOPE_HEADS = {"WORKSPACE_SERVICE", "PROJECT_JENKINS_MANAGEMENT"}
OUT_OF_SCOPE_ACTS = {"THIRD_ACCOUNT", "JAR"}

ms_head = collections.defaultdict(collections.Counter)
for r in ms["rows"]:
    for p in r["perms"]:
        h, t = p.split(":", 1) if ":" in p else (p, "")
        for tok in t.split("+"):
            if tok:
                ms_head[h][tok] += 1


def probe(mods, ents, verbs):
    """在模块语料里找：同一模块内既含实体词又含动词词元的对象"""
    hits = []
    for m in mods:
        c = corpus.get(m, set())
        if not c:
            continue
        if ents & c and verbs & c:
            hits.append(m)
    return hits


rows = []
covered = gaps = oos = 0
for head in sorted(ms_head):
    obj, mods, ents = HEAD_MAP.get(head, (head, [], set()))
    for tok, cnt in sorted(ms_head[head].items()):
        verbs, extra = ACT_MAP.get(tok, ([], []))
        if head in OUT_OF_SCOPE_HEADS or tok in OUT_OF_SCOPE_ACTS:
            oos += 1
            st, hit = "裁定不做", ""
        else:
            h = probe(mods + extra, ents, set(verbs))
            if h:
                covered += 1
                st, hit = "有", ",".join(h)
            else:
                gaps += 1
                st, hit = "**缺**", ""
        rows.append((head, obj, tok, cnt, st, hit))

tot = covered + gaps + oos
md = ["# 缺口矩阵 A —— 后端能力：MeterSphere 权限点 ↔ TestPilot 模块（机械判定）", ""]
md.append("| 结论 | 数量 | 占比 |")
md.append("|---|---|---|")
md.append("| TestPilot 已有 | %d | %.0f%% |" % (covered, 100.0 * covered / tot))
md.append("| **缺** | **%d** | **%.0f%%** |" % (gaps, 100.0 * gaps / tot))
md.append("| 业主裁定不做（第三方） | %d | %.0f%% |" % (oos, 100.0 * oos / tot))
md.append("| 合计 (对象,动作) | %d |  |" % tot)
md.append("")
md.append("> 判定口径：在该权限头**归属的 TestPilot 模块**语料（`@service` 服务名 + `routes.py` 裸路由 +")
md.append("> 权限位词元）里，找同时含「实体词」与「动作词」的对象。命中即认为该能力后端已存在。")
md.append("> 依据：能力名不一定带实体前缀（`api_export` 而非 `api_definition_export`），")
md.append("> 且导入导出/上传类端点走 `routes.py` 而不在 `@service` 里 —— 两个坑都会造成假缺口。")
md.append("")
md.append("## 未命中明细（= 后端要补的活，需人工复核）")
md.append("")
md.append("| MS 权限头 | 对象 | 动作 | MS 出现 | 建议归属模块 |")
md.append("|---|---|---|---|---|")
for head, obj, tok, cnt, st, hit in rows:
    if st != "**缺**":
        continue
    _, mods, _ = HEAD_MAP.get(head, (head, [], set()))
    md.append("| %s | %s | %s | %d | %s |" % (head, obj, tok, cnt, ", ".join("`%s`" % m for m in mods) or "?"))
md.append("")
md.append("> 命中 %d 项、裁定不做 %d 项不列出。" % (covered, oos))

with open(os.path.join(HERE, "gap-matrix.md"), "w", encoding="utf-8") as f:
    f.write("\n".join(md) + "\n")
print("covered=%d gaps=%d oos=%d total=%d" % (covered, gaps, oos, tot))
print("未映射头:", [h for h in ms_head if h not in HEAD_MAP])
print("未映射动作:", sorted({t for h in ms_head for t in ms_head[h] if t not in ACT_MAP}))
