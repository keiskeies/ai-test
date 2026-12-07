"""核「每一枚提交的树自己能否解析全部本地 import」。参数是 rev 或 `A..B` 区间。

为什么单独跑：一批互相引用的改动按卡片切成多枚提交，顺序错了就会出现
「HEAD 上某页 import 了下一枚提交才加入的文件」——工作区永远绿（文件都在盘上），
只有 checkout 到中间提交的人才看见红。只能对**树**测，工作区测不出来。
本批（D417–D429）15 枚提交就是这么切的，`runs.tsx`/`reportDetail.tsx` 里四张卡逐行交错，
只能按文件下刀，所以这一步不是可省的仪式。

用法（cwd 任意，仓库根由本文件位置推出）：
    python web/scripts/commit_tree_import_check.py c822a31..HEAD
    python web/scripts/commit_tree_import_check.py HEAD~3 HEAD

退出码：有任何未解析 import 即 1；区间里一枚提交都没有也判 1（参数写错不该报绿）。

写这版时自己踩过两个假红，记在这儿防止再犯：
  · 候选扩展名必须含 `.d.ts`。第一版没有，于是 24 处 `from "./schema"` 全被判红，
    我还顺手编了个「它是 gitignore 的生成物」的解释——`git ls-files --error-unmatch
    web/src/api/schema.d.ts` 一跑就证伪：它**在版本库里**。
  · 解析用的候选集必须是提交里的**全部**文件。只收 .ts/.tsx 会让
    `import "./styles.css"` 判成断链。被扫描的对象仍然只有 TS。
"""
from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]

# 只认相对 import：包名（react、antd）由 node_modules 决定，不是提交树能证明的事。
SRC = re.compile(r"""(?:from|import)\s+["'](\.[^"']+)["']""")
EXTS = ("", ".ts", ".tsx", ".d.ts", "/index.ts", "/index.tsx")
# 被扫描的目录：源码、脚本、e2e。测试与被测件同树，一起扫才能证明「这枚提交自带它的腿」。
SCAN_DIRS = ("/src/", "/scripts/", "/e2e/")


def git(*args: str) -> str:
    r = subprocess.run(["git", "-C", str(REPO), *args], capture_output=True)
    if r.returncode != 0:
        raise SystemExit(f"git {' '.join(args)} 失败：{r.stderr.decode('utf-8', 'replace').strip()}")
    return r.stdout.decode("utf-8", "replace")


def norm_path(importer: str, spec: str) -> str:
    """importer 所在目录 + 相对 spec ⇒ 仓库相对路径（不含扩展名）。"""
    joined = importer.rsplit("/", 1)[0] + "/" + spec
    out: list[str] = []
    for p in [x for x in joined.split("/") if x not in ("", ".")]:
        if p == "..":
            if out:
                out.pop()
        else:
            out.append(p)
    return "/".join(out)


def broken_in(candidates: set[str], blobs: dict[str, str]) -> list[str]:
    bad: list[str] = []
    for f in sorted(blobs):
        for spec in SRC.findall(blobs[f]):
            cand = norm_path(f, spec)
            if not any(cand + e in candidates for e in EXTS):
                bad.append(f"{f} -> {spec}")
    return bad


def resolve_refs(argv: list[str]) -> list[str]:
    """rev 原样收下；`A..B` 展开成区间内的提交（不含 A、含 B，与 `git log A..B` 同口径），按时间正序。"""
    refs: list[str] = []
    for a in argv:
        if ".." in a:
            refs += git("rev-list", "--reverse", a).split()
        else:
            refs.append(a)
    return refs


# ── 尺子自证：植入即测，不等真实提交 ────────────────────────────────
# 不做这一步，「15 枚全绿」在对齐失败的解析器上同样是绿的（漏 .d.ts 那次就是这么骗过我的）。
CTRL_TREE = {"web/src/a.ts", "web/src/ui/b.tsx", "web/src/ui/style.css"}
CTRL_BLOBS = {
    "web/src/a.ts": 'import { x } from "./ui/b";\nimport "./ui/style.css";\n',
    "web/src/ui/b.tsx": 'import { y } from "./nope";\n',
}
got = broken_in(CTRL_TREE, CTRL_BLOBS)
if got != ["web/src/ui/b.tsx -> ./nope"]:
    raise SystemExit("检查器本身坏了（阳性对照没立起来）：实得 " + repr(got))
print("尺子自证通过：./nope 判红；同目录 .tsx 与 .css 正常解析")

if len(sys.argv) < 2:
    raise SystemExit("用法：commit_tree_import_check.py <rev|A..B> [...]")
refs = resolve_refs(sys.argv[1:])
if not refs:
    raise SystemExit(f"区间 {sys.argv[1:]} 里一枚提交都没有——参数写错不该报绿")

bad_total = 0
for c in refs:
    candidates = set(git("ls-tree", "-r", "--name-only", c).splitlines())
    scan = [
        f
        for f in candidates
        if f.endswith((".ts", ".tsx")) and any(d in f for d in SCAN_DIRS)
    ]
    blobs = {f: git("show", f"{c}:{f}") for f in scan}
    bad = broken_in(candidates, blobs)
    print(f"[{'OK  ' if not bad else '断链'}] {c[:12]}: {len(scan)} 个 TS 源文件，本地 import 未解析 {len(bad)}")
    for b in bad:
        print("   ", b)
    bad_total += len(bad)

print(f"checked={len(refs)} unresolved={bad_total}")
sys.exit(1 if bad_total else 0)
