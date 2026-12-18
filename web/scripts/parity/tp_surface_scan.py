# 用途：机械抽取 TestPilot 现有能力面（后端 @service / 权限位 / 哈希路由 / 菜单叶子 / 前端 api 函数 / 页面 / 测试），
# 输出 .tmp/tp-surface.json 与 .tmp/tp-surface.md，供缺口对账使用。只读，不写仓库受版本管理文件。
import json
import os
import re

ROOT = os.environ.get("TP_REPO", r"D:/item/ai-test")
OUT_DIR = os.environ.get("TP_PARITY_OUT") or os.path.join(ROOT, "web", ".tmp", "parity")
os.makedirs(OUT_DIR, exist_ok=True)
BE = os.path.join(ROOT, "backend", "app")
WEB = os.path.join(ROOT, "web", "src")

def read(p):
    try:
        return open(p, encoding="utf-8", errors="replace").read()
    except Exception:
        return ""

# ---------- 1. 后端 @service ----------
SVC_ANN = re.compile(r'@service\s*\((?P<args>[\s\S]*?)\)\s*\n\s*(?P<sig>(?:async\s+)?def\s+\w+)', re.M)
def KW(s, k):
    return (re.search(k + r'\s*=\s*(?:"([^"]*)"|\'([^\']*)\'|(\w+))', s) and
            next(g for g in re.search(k + r'\s*=\s*(?:"([^"]*)"|\'([^\']*)\'|(\w+))', s).groups() if g)) or ""

services = []
svc_modules = []
for dp, dns, fns in os.walk(BE):
    dns[:] = [d for d in dns if d not in ("__pycache__", ".venv")]
    for fn in fns:
        if not fn.endswith(".py"):
            continue
        p = os.path.join(dp, fn)
        t = read(p)
        if "@service(" not in t:
            continue
        rel = os.path.relpath(p, ROOT).replace("\\", "/")
        for m in SVC_ANN.finditer(t):
            a = m.group("args")
            services.append({
                "name": KW(a, "name"), "perm": KW(a, "perm"), "http": KW(a, "http"),
                "effect": KW(a, "effect"), "tool": KW(a, "tool"),
                "fn": re.search(r'def\s+(\w+)', m.group("sig")).group(1),
                "file": rel,
            })

main_txt = read(os.path.join(BE, "main.py"))
svc_modules = re.findall(r'"([a-z0-9_.]+)"', re.search(r'_SERVICE_MODULES\s*=\s*\(([\s\S]*?)\)', main_txt).group(1)) if re.search(r'_SERVICE_MODULES\s*=\s*\(', main_txt) else []

# routes.py 模块里的裸路由（@service 覆盖不到的形状）
bare_routes = []
ROUTE = re.compile(r'@router\.(get|post|put|delete|patch)\(\s*["\']([^"\']+)["\']', re.I)
for dp, dns, fns in os.walk(os.path.join(BE, "modules")):
    dns[:] = [d for d in dns if d not in ("__pycache__",)]
    for fn in fns:
        if not fn.endswith(".py"):
            continue
        p = os.path.join(dp, fn)
        t = read(p)
        for m in ROUTE.finditer(t):
            bare_routes.append({"method": m.group(1).upper(), "path": m.group(2),
                                "file": os.path.relpath(p, ROOT).replace("\\", "/")})

# ---------- 2. 权限位全集 ----------
perms = sorted({s["perm"] for s in services if ":" in s["perm"]})
perm_files = {}
for dp, dns, fns in os.walk(BE):
    dns[:] = [d for d in dns if d not in ("__pycache__", ".venv")]
    for fn in fns:
        if fn.endswith(".py"):
            t = read(os.path.join(dp, fn))
            for m in re.finditer(r'"([a-z_]+:[a-z_:]+)"', t):
                perm_files.setdefault(m.group(1), set()).add(fn)
perm_all = sorted(perm_files)

# ---------- 3. 前端：哈希路由 / 菜单叶子 ----------
nav = read(os.path.join(WEB, "layout", "navMenu.tsx"))
nav_leaves = re.findall(r'key:\s*"([^"]+)"[^\n]*?', nav)
nav_pairs = re.findall(r'\{\s*key:\s*"([^"]+)",\s*label:\s*"([^"]+)"[^\n]*', nav)
app_tsx = read(os.path.join(WEB, "app.tsx"))
routes = sorted(set(re.findall(r'path:\s*"([^"]+)"', app_tsx)))
route_pairs = routes
# navMenu 里 key -> path 的映射表（ROUTES / PATH_TO_KEY 是菜单叶子与路由对账的真相）
nav_route_map = dict(re.findall(r'\b([a-z0-9\-]+):\s*"/([a-z0-9\-/_:.]*)"', nav))

# ---------- 4. 前端 api 请求函数 ----------
api_fns = []
for dp, _dns, fns in os.walk(os.path.join(WEB, "api")):
    for fn in fns:
        if not fn.endswith(".ts"):
            continue
        t = read(os.path.join(dp, fn))
        rel = os.path.relpath(os.path.join(dp, fn), ROOT).replace("\\", "/")
        for m in re.finditer(r'export (?:async )?function (\w+)|export const (\w+) =', t):
            api_fns.append({"fn": m.group(1) or m.group(2), "file": rel})
        for _m in re.finditer(r'request[^(]{0,20}\(\s*[\'"`]([A-Z]+)\s+(/[^\s\'"`]+)', t):
            pass
        for m in re.finditer(r'[\'"`]([A-Z]{3,6})\s+(/[a-z0-9\-_/{}.:]+)[\'"`]', t):
            api_fns.append({"call": m.group(1) + " " + m.group(2), "file": rel})

# ---------- 5. 页面文件 + 页内按钮/testid ----------
pages = []
pdir = os.path.join(WEB, "pages")
for dp, _dns, fns in os.walk(pdir):
    for fn in fns:
        if not fn.endswith(".tsx"):
            continue
        p = os.path.join(dp, fn)
        t = read(p)
        rel = os.path.relpath(p, ROOT).replace("\\", "/")
        pages.append({
            "file": rel,
            "lines": t.count("\n") + 1,
            "testids": sorted(set(re.findall(r'data-testid="([^"]+)"', t))),
            "buttons": sorted(set(re.findall(r'>([^<>{}\n]{2,12})</(?:span|button)>', t)))[:0],
        })

# ---------- 6. 测试文件 ----------
tests = []
for base in ("tests",):
    for dp, dns, fns in os.walk(os.path.join(ROOT, "backend", base)):
        dns[:] = [d for d in dns if d not in ("__pycache__",)]
        for fn in fns:
            if fn.startswith("test_") and fn.endswith(".py"):
                tests.append(os.path.relpath(os.path.join(dp, fn), ROOT).replace("\\", "/"))
fe_tests = []
for dp, dns, fns in os.walk(WEB):
    dns[:] = [d for d in dns if d not in ("node_modules", ".tmp")]
    for fn in fns:
        if re.search(r'\.(test|drift|contract|redline|mirror)\.(ts|tsx)$', fn):
            fe_tests.append(os.path.relpath(os.path.join(dp, fn), ROOT).replace("\\", "/"))

out = {
    "services": services,
    "service_count": len(services),
    "service_modules_registered": svc_modules,
    "bare_routes": bare_routes,
    "perms_from_services": perms,
    "perms_all_literals": perm_all,
    "nav_pairs": nav_pairs,
    "routes_in_app_tsx": routes,
    "route_pairs": route_pairs,
    "api_fns": api_fns,
    "pages": pages,
    "backend_tests": sorted(tests),
    "frontend_tests": sorted(fe_tests),
}
with open(os.path.join(OUT_DIR, "tp-surface.json"), "w", encoding="utf-8") as f:
    json.dump(out, f, ensure_ascii=False, indent=1)

md = ["# TestPilot 现有能力面（机械抽取）", ""]
md.append(f"- `@service` 注册点：**{len(services)}**")
md.append(f"- `_SERVICE_MODULES` 登记：**{len(svc_modules)}**")
md.append(f"- routes.py 裸路由：**{len(bare_routes)}**")
md.append(f"- 权限位（@service 用到的）：**{len(perms)}**；全仓权限字面量：**{len(perm_all)}**")
md.append(f"- app.tsx 路由串：**{len(routes)}**；navMenu 叶子(key,label)：**{len(nav_pairs)}**")
md.append(f"- 前端 api 导出/调用条目：**{len(api_fns)}**")
md.append(f"- 页面 .tsx：**{len(pages)}**")
md.append(f"- 后端测试文件：**{len(tests)}**；前端形状/契约测试：**{len(fe_tests)}**")
md.append("")
md.append("## 模块清单（按 @service 分布）")
mod = {}
for s in services:
    m = s["file"].split("/")[2] if len(s["file"].split("/")) > 2 else "?"
    mod[m] = mod.get(m, 0) + 1
for k, v in sorted(mod.items(), key=lambda x: -x[1]):
    md.append(f"- `{k}` — {v}")
md.append("")
md.append("## 已登记 _SERVICE_MODULES")
md.append("```")
for m in svc_modules:
    md.append(m)
md.append("```")
md.append("")
md.append("## 权限位全集（@service）")
md.append("```")
md.extend(perms)
md.append("```")
with open(os.path.join(OUT_DIR, "tp-surface.md"), "w", encoding="utf-8") as f:
    f.write("\n".join(md) + "\n")

print("services:", len(services), "| registered:", len(svc_modules), "| bare routes:", len(bare_routes))
print("perms(service):", len(perms), "| perms(literal):", len(perm_all))
print("routes:", len(routes), "| nav pairs:", len(nav_pairs), "| api entries:", len(api_fns))
print("pages:", len(pages), "| be tests:", len(tests), "| fe tests:", len(fe_tests))
print("no-name services:", sum(1 for s in services if not s["name"]))
