"""D383：压测报告分享不出去——「分享目标」词表被手抄多份，且 perf_run 不在其中。

与 test_d341 的分工（同一轴，两把不同的尺，各钉各的维度）：
  d341 判「六份清单是否相等」——真值是 share/models.py 的 TARGET_TYPES，把
  schemas._TARGET_PATTERN、services 的 tbl 字典、share.ts / ShareButton.tsx 的
  TS union 都钉到这份真值上；它**不**判「perf_run 该不该在」。
  d383 判「perf_run **必须在**」——这是审计 B5 的真缺陷：压测报告今天分享不出去，
  因为整条链（正则／字典／两份 TS union／解析器 payload 分支）都不认 perf_report。
  另 d341 的 union 正则只认 `target_type:`/`targetType:`（行尾 `;`），漏掉 SharePayload
  里那份**裸 `type:`** union（同文件第二份，本洞的真实形状）；d383 的 S3 分母把它算进来。

六份手写（d341 已钉五份到 TARGET_TYPES，本卡把 perf_report 补齐到全六份）：
  0 `share/models.py:15` TARGET_TYPES（真值，d341 的量表）
  A `share/schemas.py`   _TARGET_PATTERN 正则
  B `share/services.py`  _target 的 tbl = {...}[target_type] 字典
  C `api/share.ts`       ShareLink.target_type 与 SharePayload.type 两份 union
  D `ui/ShareButton.tsx` targetType 组件 prop
（解析器 resolve_share 的 payload 分支 + shareView 的渲染分支是「能力被派发」的两端，
 d341 的 branch-scanner 已钉前者；本卡不再重复，避免两份门读同一处读成「门在」。）

【腿】
S1 压测跑次必须是可分享目标（静态）：tbl 字典**值**引用的表名集合必须含 perf_run
   （performance/models.py 的 PerfRun）。钉「表」不钉「键名拼法」——键叫 perf_report
   由 A/TARGET_TYPES 决定，本腿只量「字典真的指到了一张压测表」。
S2 后端两份（正则 A / 字典 B）必须同集合。半修（只扩正则）⇒ tbl[type] 抛 KeyError
   ⇒ errors.py 兜底 500。本卡落地后此腿绿，守的是下一次扩类。
S3 前端 union（share.ts 的两份 + ShareButton.tsx 一份，含裸 `type:`）各自 == A。
S4 正对照 + 反方向自证：四目标齐全的合成源码三条尺全绿；少一个目标必须判不一致。
"""
from __future__ import annotations

import ast
import pathlib
import re


def _repo() -> pathlib.Path:
    here = pathlib.Path(__file__).resolve()
    for cand in [here.parent, *here.parents]:
        for sub in ("", "backend"):
            root = cand / sub if sub else cand
            if (root / "app" / "modules" / "share" / "services.py").exists():
                return cand
    raise AssertionError("找不到仓库根（backend/app/modules/share/services.py 不存在）⇒ 宁可抛，不静默 skip")


REPO = _repo()
# 本测试住在 backend/tests/ 下 ⇒ _repo() 返回的是 backend/ 本身（app/ 直接在它下面），
# 不是仓库根。所以后端根 = REPO，web 在 REPO.parent/web（与 D341 的 parents[2] 同义）。
BACKEND = REPO
WEB = REPO.parent / "web"
SCH = BACKEND / "app" / "modules" / "share" / "schemas.py"
SVC = BACKEND / "app" / "modules" / "share" / "services.py"
TS_API = WEB / "src" / "api" / "share.ts"
TS_BTN = WEB / "src" / "ui" / "ShareButton.tsx"

PERF_TABLE = "perf_run"


def _read(p: pathlib.Path) -> str:
    assert p.exists(), "被钉文件不存在：" + str(p)
    # D369：utf-8-sig。本文件含 CJK，BOM 会让 utf-8 解出首字符 U+FEFF 让 ast.parse 当场抛
    return p.read_text(encoding="utf-8-sig")


def pattern_alts(src: str) -> set[str]:
    m = re.search(r'_TARGET_PATTERN\s*=\s*"(.*)"', src)
    assert m, "读不到 _TARGET_PATTERN（口径变了就先读文件，别猜键名）"
    inner = re.fullmatch(r"\^\((.*)\)\$", m.group(1))
    assert inner, "pattern 形状不是 ^(a|b|c)$，量法要改：" + m.group(1)
    return set(inner.group(1).split("|"))


def _tbl_dict(node: ast.AST) -> ast.Dict:
    """`tbl = {...}[target_type]` 里那个 dict 字面量。

    `Assign.value` 是 **Subscript**（下标取表），字面量挂在它的 `.value` 上——
    只认「value 是 Dict」会一条都找不到，而找不到必须**抛**：
    返回空集会让 S1 假绿、让 S2 把「没找到」读成「后端两份严重不同步」。
    """
    for n in ast.walk(node):
        if not (isinstance(n, ast.Assign)
                and any(isinstance(t, ast.Name) and t.id == "tbl" for t in n.targets)):
            continue
        d = n.value.value if isinstance(n.value, ast.Subscript) else n.value
        assert isinstance(d, ast.Dict), "tbl 右侧不再是 dict 字面量，量法要改"
        return d
    raise AssertionError("找不到 `tbl = {...}` 字面量（改名了就先改判据，别让门静默放过）")


def tbl_keys(src: str) -> set[str]:
    d = _tbl_dict(ast.parse(src))
    keys = [k.value for k in d.keys if isinstance(k, ast.Constant) and isinstance(k.value, str)]
    assert len(keys) == len(d.keys), "tbl 字典里有非字符串字面量键，口径要改"
    return set(keys)


def tbl_tables(src: str) -> set[str]:
    """字典**值**引用的表名：`X = table("run_record", ...)` 里的那个第一个字符串实参。"""
    tree = ast.parse(src)
    table_names: dict[str, str] = {}
    for n in ast.walk(tree):
        if (isinstance(n, ast.Assign) and isinstance(n.value, ast.Call)
                and isinstance(n.value.func, ast.Name) and n.value.func.id == "table"
                and n.value.args and isinstance(n.value.args[0], ast.Constant)):
            for t in n.targets:
                if isinstance(t, ast.Name):
                    table_names[t.id] = n.value.args[0].value
    out: set[str] = set()
    for k in _tbl_dict(tree).values:
        if isinstance(k, ast.Name) and k.id in table_names:
            out.add(table_names[k.id])
        else:
            raise AssertionError("tbl 字典的值不是已登记的 table(...) 变量，量法要改：" + ast.dump(k))
    return out


def ts_unions(src: str) -> list[set[str]]:
    """该文件里**所有** `target_type:`／`targetType:`／`type:` 后面跟字符串 union 的成员集合。

    与 d341 的区别在分母：d341 的 union 正则只认 `target_?[tT]ype:`（行尾 `;`），
    会把 SharePayload 里那份**裸 `type:`** union 漏掉。这里三者都量——同文件两份 union
    是本洞的真实形状，漏掉第二份就是把「只数第一处」读成「都一致」。
    """
    out: list[set[str]] = []
    for m in re.finditer(r'^\s*(?:target_type|targetType|type):\s*((?:"[^"]+"\s*\|?\s*)+)',
                         src, re.M):
        out.append({s for s in re.findall(r'"([^"]+)"', m.group(1))})
    assert out, "该文件里读不到任何 target_type/targetType/type 的字符串 union ⇒ 前端词表口径变了"
    return out


# —— 正对照：四目标齐全 + 含 perf_run 的合成源码 ——
FIXED_SVC = '''
run_record = table("run_record", column("id"))
plan_report = table("plan_report", column("id"))
api_definition = table("api_definition", column("id"))
perf_run = table("perf_run", column("id"))


async def _target(target_type, target_id):
    tbl = {"report": run_record, "plan_report": plan_report,
           "api_doc": api_definition, "perf_report": perf_run}[target_type]
    return tbl, target_id
'''
FIXED_PATTERN = '_TARGET_PATTERN = "^(report|plan_report|api_doc|perf_report)$"'
FIXED_TS = '  target_type: "report" | "plan_report" | "api_doc" | "perf_report";\n' \
           '  type: "report" | "plan_report" | "api_doc" | "perf_report";\n'


def test_s1_perf_run_must_be_shareable() -> None:
    """S1：压测跑次必须是可分享目标——tbl 引用的表集合必须含 perf_run。"""
    tables = tbl_tables(_read(SVC))
    assert PERF_TABLE in tables, (
        "分享目标里没有压测跑次表：" + PERF_TABLE + " 不在 " + str(sorted(tables))
        + " ⇒ 压测报告分享不出去（对标 MS 的 PERFORMANCE_REPORT，审计文档 B5 行）")


def test_s2_backend_two_copies_must_agree() -> None:
    """S2：后端两份（正则 A / 字典 B）必须同集合——落地后绿，守的是下一次扩类。"""
    a, b = pattern_alts(_read(SCH)), tbl_keys(_read(SVC))
    assert a == b, (
        "后端词表散开了：正则多 " + str(sorted(a - b)) + "、字典多 " + str(sorted(b - a))
        + "｜正则多而字典没有 ⇒ tbl[type] 抛 KeyError ⇒ errors.py 兜底 ⇒ 500")


def test_s3_frontend_unions_must_agree_with_backend() -> None:
    """S3：前端 union（share.ts 两份含裸 type: + ShareButton 一份）各自必须等于后端正则。"""
    a = pattern_alts(_read(SCH))
    bad: list[str] = []
    for label, src in (("api/share.ts", _read(TS_API)), ("ui/ShareButton.tsx", _read(TS_BTN))):
        for i, u in enumerate(ts_unions(src)):
            if u != a:
                bad.append(label + "#" + str(i) + "=" + str(sorted(u)))
    assert not bad, "前端分享目标 union 与后端不一致：" + str(bad) + "｜后端：" + str(sorted(a))


def test_s4_positive_control_all_rulers_can_go_green() -> None:
    """S4：三条尺子量「四目标齐全」的合成源码必须全绿，且两条基线绿的尺必须**能红**。

    S2/S3 基线是绿的 ⇒ 单看基线无法区分「门是好的」与「门是恒真的」。
    所以除可满足性（能变绿）外，各配一条**反方向自证**：少一个目标时必须判不一致。
    判别句：「这条基线绿的尺子，在什么输入下会红？」
    """
    assert PERF_TABLE in tbl_tables(FIXED_SVC), "正对照没过 S1 形状 ⇒ S1 恒假"
    p = pattern_alts(FIXED_PATTERN)
    assert p == tbl_keys(FIXED_SVC), "正对照没过 S2 形状 ⇒ S2 恒假"
    assert all(u == p for u in ts_unions(FIXED_TS)), "正对照没过 S3 形状 ⇒ S3 恒假"
    # 反向自证 ①：正则少一个 ⇒ S2 必须判不一致（否则 S2 零覆盖面）
    assert pattern_alts('_TARGET_PATTERN = "^(report|plan_report|api_doc)$"') != tbl_keys(FIXED_SVC), \
        "S2 在少一个目标时也不红 ⇒ 恒真门，零覆盖面"
    # 反向自证 ②：前端 union 少一个 ⇒ S3 必须判不一致
    assert ts_unions('  target_type: "report" | "plan_report" | "api_doc";\n')[0] != p, \
        "S3 在前端少一个目标时也不红 ⇒ 恒真门，零覆盖面"
    # 反向自证 ③：分母不能只有第一处——同文件第二份 union（裸 type:）少一个也要被抓到
    two = ('  target_type: "report" | "plan_report" | "api_doc" | "perf_report";\n'
           '  type: "report" | "plan_report" | "api_doc";\n')
    assert any(u != p for u in ts_unions(two)), \
        "同文件第二份 union（裸 type:）散开却没被抓到 ⇒ S3 只数了第一处，分母是假的"
