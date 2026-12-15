# 用途：机械抽取 TestPilot **每个页面**的界面面（tab / 按钮 / 表格列 / testid / 空态 / 权限门 / 弹窗字段），
# 口径与活站核对 MeterSphere 时一致，便于逐页对比。只读源码，输出到 .tmp。
import os, re, json

ROOT = os.environ.get("TP_REPO", r"D:/item/ai-test")
OUT_DIR = os.environ.get("TP_PARITY_OUT") or os.path.join(ROOT, "web", ".tmp", "parity")
os.makedirs(OUT_DIR, exist_ok=True)
WEB = os.path.join(ROOT, "web", "src")
NAV = os.path.join(WEB, "layout", "navMenu.tsx")
CN = "一-龥"
CAND = re.compile(r"^[" + CN + r"][" + CN + r"A-Za-z0-9（）()/、%＋+ ]{0,12}$")


def read(p):
    try:
        return open(p, encoding="utf-8", errors="replace").read()
    except Exception:
        return ""


def uniq(a):
    seen, out = set(), []
    for x in a:
        x = (x or "").strip()
        if x and x not in seen:
            seen.add(x)
            out.append(x)
    return out


# ---------- 菜单：分组 -> 叶子 ----------
nav = read(NAV)
gs = []
for gm in re.finditer(r'key:\s*"(g-[a-z\-]+)",\s*label:\s*"([^"]+)"', nav):
    gs.append({"gkey": gm.group(1), "glabel": gm.group(2), "start": gm.start(), "leaves": []})
for i, g in enumerate(gs):
    end = gs[i + 1]["start"] if i + 1 < len(gs) else len(nav)
    seg = nav[g["start"]:end]
    for lm in re.finditer(r'\{\s*key:\s*"([^"]+)",\s*label:\s*"([^"]+)"([^}]*)\}', seg):
        tail = lm.group(3)
        to = re.search(r'to:\s*"([^"]*)"', tail)
        app = re.search(r'app:\s*"([^"]*)"', tail)
        g["leaves"].append({
            "key": lm.group(1), "label": lm.group(2),
            "to": to.group(1) if to else "",
            "hidden": "hidden: true" in tail,
            "app": app.group(1) if app else "",
        })
menu = [{"gkey": g["gkey"], "glabel": g["glabel"], "leaves": g["leaves"]} for g in gs]

app_tsx = read(os.path.join(WEB, "app.tsx"))
routes = uniq(re.findall(r'path:\s*"([^"]+)"', app_tsx))

# ---------- 组件 -> 文件 ----------
comp_file = {}
for m in re.finditer(r'import\s+(\w+)\s+from\s+"(\./pages/[^"]+)"', app_tsx):
    comp_file[m.group(1)] = "web/" + m.group(2).replace("./", "src/") + ".tsx"
for k, v in re.findall(r'const\s+(\w+)\s*=\s*lazy\(\s*\(\)\s*=>\s*import\("(\./pages/[^"]+)"\)', app_tsx):
    comp_file[k] = "web/" + v.replace("./", "src/") + ".tsx"


def page_surface(path):
    t = read(os.path.join(ROOT, path.replace("/", os.sep)))
    if not t:
        return None
    tab_lbls = []
    for m in re.finditer(r'items=\{\[([\s\S]{0,1800}?)\]\}', t):
        tab_lbls += [x for x in re.findall(r'label:\s*["\']([^"\']{1,16})["\']', m.group(1)) if CAND.match(x)]
    tab_lbls += re.findall(r'<Tabs\.TabPane[\s\S]{0,200}?label="([^"]+)"', t)
    btns = [b for b in re.findall(r'<Button[^>]*>\s*\{?\s*["\']([^"\'<>{}\n]{2,14})["\']', t) if CAND.match(b)]
    btns += [b for b in re.findall(r'>\s*([' + CN + r'][' + CN + r'A-Za-z0-9（）()/、%＋+ ]{0,12})\s*</(?:span|Button|a|div)>', t) if CAND.match(b)]
    cols = [c for c in re.findall(r'title:\s*["\']([^"\']{1,20})["\']', t) if CAND.match(c)]
    cols += [c for c in re.findall(r'<Column[\s\S]{0,120}?title="([^"]{1,20})"', t) if CAND.match(c)]
    return {
        "file": path, "lines": t.count("\n") + 1,
        "tabs": uniq(tab_lbls)[:16],
        "buttons": uniq(btns)[:40],
        "columns": uniq(cols)[:40],
        "testids": uniq(re.findall(r'data-testid="([^"]+)"', t))[:80],
        "perms": uniq(re.findall(r'["\']([a-z_]+:[a-z_:]+)["\']', t)),
        "empty_texts": uniq(re.findall(r'<EmptyState[\s\S]{0,400}?(?:title|desc)="([^"]{2,40})"', t))[:8],
        "empty_variants": uniq(re.findall(r'variant="(error|locked|empty)"', t)),
        "modals": uniq(re.findall(r'<Modal[\s\S]{0,300}?title="([^"]{2,24})"', t))[:12],
        "drawers": uniq(re.findall(r'<Drawer[\s\S]{0,300}?title="([^"]{2,24})"', t))[:12],
        "form_labels": uniq(re.findall(r'<Form\.Item[\s\S]{0,120}?label="([^"]{2,16})"', t))[:24],
    }


route_page = {}
for m in re.finditer(r'\{\s*path:\s*"([^"]+)",\s*element:\s*([\s\S]{0,340}?)\},\s*\n', app_tsx):
    rt, seg = m.group(1), m.group(2)
    for cname, cfile in comp_file.items():
        if re.search(r"<" + cname + r"[\s/>]", seg):
            route_page[rt] = {"component": cname, "file": cfile}
            break

pages = {}
for rt, info in sorted(route_page.items()):
    s = page_surface(info["file"])
    if s:
        s["component"] = info["component"]
        pages[rt] = s

all_page_files = []
for dp, dns, fns in os.walk(os.path.join(WEB, "pages")):
    dns[:] = [d for d in dns if d not in ("node_modules", ".tmp")]
    for fn in fns:
        if fn.endswith(".tsx") and ".test." not in fn:
            all_page_files.append(os.path.relpath(os.path.join(dp, fn), ROOT).replace("\\", "/"))

shared = []
for sub in ("ui", "shared", "components", "features"):
    d = os.path.join(WEB, sub)
    if not os.path.isdir(d):
        continue
    for dp, dns, fns in os.walk(d):
        dns[:] = [x for x in dns if x not in ("node_modules", ".tmp")]
        for fn in fns:
            if fn.endswith(".tsx") and ".test." not in fn:
                p = os.path.join(dp, fn)
                t = read(p)
                shared.append({
                    "file": os.path.relpath(p, ROOT).replace("\\", "/"),
                    "lines": t.count("\n") + 1,
                    "exports": uniq(re.findall(r'export (?:function|const|class)\s+(\w+)', t))[:12],
                })

out = {"menu": menu, "routes": routes, "route_page": route_page,
       "pages": pages, "all_page_files": sorted(all_page_files), "shared": shared}
with open(os.path.join(OUT_DIR, "tp-pages.json"), "w", encoding="utf-8") as f:
    json.dump(out, f, ensure_ascii=False, indent=1)

md = ["# TestPilot 页面面（机械抽取，口径同活站核对 MeterSphere）", ""]
md.append("- 菜单分组 %d / 叶子 %d" % (len(menu), sum(len(g["leaves"]) for g in menu)))
md.append("- 路由条目 %d；已挂页面 %d；pages/*.tsx %d；共享组件 %d" % (
    len(routes), len(pages), len(all_page_files), len(shared)))
md.append("")
for g in menu:
    md.append("\n## %s（%s）" % (g["glabel"], g["gkey"]))
    for l in g["leaves"]:
        rt = (l["to"] or "").lstrip("/")
        p = pages.get(rt)
        md.append("\n### %s — `%s`%s" % (l["label"], l["to"] or "—", " 〔隐藏〕" if l["hidden"] else ""))
        if not p:
            md.append("- 未挂页面或路由不匹配")
            continue
        md.append("- 文件 `%s`（%d 行）" % (p["file"], p["lines"]))
        if p["tabs"]:
            md.append("- tab: " + " / ".join(p["tabs"][:14]))
        if p["buttons"]:
            md.append("- 按钮: " + " / ".join(p["buttons"][:32]))
        if p["columns"]:
            md.append("- 列: " + " / ".join(p["columns"][:32]))
        if p["perms"]:
            md.append("- 权限位: " + " / ".join(p["perms"][:14]))
        if p["empty_variants"]:
            md.append("- 空态: " + " / ".join(p["empty_variants"]) +
                      (" | " + " / ".join(p["empty_texts"][:4]) if p["empty_texts"] else ""))
        if p["modals"] or p["drawers"]:
            md.append("- 弹窗/抽屉: " + " / ".join(p["modals"] + p["drawers"])[:220])
        if p["form_labels"]:
            md.append("- 表单字段: " + " / ".join(p["form_labels"][:20]))
        if p["testids"]:
            md.append("- testid: " + " / ".join(p["testids"][:24]))
with open(os.path.join(OUT_DIR, "tp-pages.md"), "w", encoding="utf-8") as f:
    f.write("\n".join(md) + "\n")

print("menu groups:", len(menu), "leaves:", sum(len(g["leaves"]) for g in menu))
print("routes:", len(routes), "routed:", len(pages), "page files:", len(all_page_files), "shared:", len(shared))
print("no page:", [r for r in routes if r not in pages and r not in ("*", "/", "/login")][:12])
