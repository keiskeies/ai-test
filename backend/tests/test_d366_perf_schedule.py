"""D366 perf_case 进定时 —— 反扩展门（台账 §210.3.3：「能不能堵」的取舍落地）。

洞的形状：D377 已钉住「往 `SUBJECT_TYPES` 加词而 `fire_task` 没分支 ⇒ 拿错的域 id 去查
scenario 表、回执『场景不存在』」。D366 就是把 `perf_case` **正确地**加进去的那个消费者：
白名单 + 展示名 + 派发分支 + worker 任务 + 前端下拉，**五端同一份词**，缺一端就造出
「能选、能建、到点却静默落进 scenario 兜底 / 或投递了一个没登记的 worker 任务名」的假功能。

四条反扩展腿（加词必须同批把五端都接上，缺任何一端 ⇒ 红）：
1. S1 后端白名单有词：`"perf_case" in service.SUBJECT_TYPES` 且 `SUBJECT_LABELS["perf_case"]` 存在
   （`:84` 那条模块级 `assert frozenset(SUBJECT_LABELS)==frozenset(SUBJECT_TYPES)` 已钉住两份同步，
   这里再钉「词在」这件事本身）。
2. S2 派发器有**显式分支**：`fire_task` 体里对 `subject_type == "perf_case"` 有 `==` 比较
   （不能落 scenario 兜底）。判据形状取自 D377 的 `_strings_eq_subject_type`：只数 `==` 字面量。
3. S3 前端下拉有项：`ScheduleTaskDrawer.tsx` 的 `SUBJECT_OPTIONS` 里 `value: "perf_case"`。
4. S4 worker 任务已登记：`perf_case.run in worker.celery_app.tasks`（投递口认得这个名，
   否则 `send_task("perf_case.run")` 落进 broker 也没 worker 认领 ⇒ 回执 ok 但 run 永远不跑）。

【为什么 S2 的判别句要钉 `==` 而不是「函数体里出现字符串 perf_case」】只数出现会把
「白名单加了词、但分支忘写、兜底文案里恰好提到 perf_case」误判成已接上——同 D377 的
「兜底文案承诺→兑现」一族。钉 `==` 字面量才量到「真的有这条 if」。

【落地回执（留白，落地当批填）】基线读数 = `4 failed, N passed`（D377 同形：反扩展门今天
全红是**预期**，它红是因为「还没加词」，不是没牙；判据 = 落地后恰好 4 条 S 腿翻绿、
阳性对照不动）。本文件与 schedule/worker/performance 源码补丁**必须同批**进 `backend/tests/`，
否则下一轮门禁 ① 白红 4 条。
"""
from __future__ import annotations

import ast
import pathlib
import re

from app.modules.schedule import service

# 路径从被测模块自己推，不从 __file__ 推：本文件在 `.tmp/d366_pre/` 量基线、落地后在
# `backend/tests/`，两种位置都要能跑（用 parents[N] 会在暂存位置指到不存在的目录）。
_SVC_PATH = pathlib.Path(service.__file__)
BACKEND = _SVC_PATH.parents[3]                      # …/schedule→modules→app→backend
assert (BACKEND / "app" / "modules" / "schedule" / "service.py").samefile(_SVC_PATH), \
    "路径层级推导错位：BACKEND = " + str(BACKEND)
SVC_SRC = _SVC_PATH.read_text(encoding="utf-8")
TSX_SRC = (BACKEND.parent / "web" / "src" / "ui" / "ScheduleTaskDrawer.tsx").read_text(encoding="utf-8")
WORD = "perf_case"


def _fn(name: str) -> ast.AST:
    for n in ast.parse(SVC_SRC).body:
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name == name:
            return n
    raise AssertionError("找不到函数 " + name + " ⇒ 被测形状变了，锚点要重定，不许判绿")


def _eq_branch_subjects(fn: ast.AST) -> set[str]:
    """函数体里对 `subject_type` 用 `==` 显式判过的那些字符串字面量（只数 ==，不数出现）。"""
    out: set[str] = set()
    for node in ast.walk(fn):
        if not (isinstance(node, ast.Compare)
                and any(isinstance(o, ast.Eq) for o in node.ops)):
            continue
        sides = [node.left] + list(node.comparators)
        reads_subject = any((isinstance(s, ast.Attribute) and s.attr == "subject_type")
                            or (isinstance(s, ast.Name) and s.id == "subject_type")
                            for s in sides)
        if not reads_subject:
            continue
        for s in sides:
            if isinstance(s, ast.Constant) and isinstance(s.value, str):
                out.add(s.value)
    return out


def _tsx_subject_options() -> set[str]:
    i = TSX_SRC.index("const SUBJECT_OPTIONS = [")
    seg = TSX_SRC[i:TSX_SRC.index("];", i)]
    return set(re.findall(r'value:\s*"([^"]+)"', seg))


def test_s1_word_in_whitelist_and_labels() -> None:
    assert WORD in service.SUBJECT_TYPES, "perf_case 未进 SUBJECT_TYPES：D366 没落地"
    assert WORD in service.SUBJECT_LABELS, "perf_case 未进 SUBJECT_LABELS（:84 的 assert 也靠它）"


def test_s2_fire_task_has_explicit_branch() -> None:
    explicit = _eq_branch_subjects(_fn("fire_task"))
    assert WORD in explicit, (
        "fire_task 对 perf_case 没有显式 == 分支 ⇒ 到点会落进 scenario 兜底拿 case_id 去查"
        "场景表，回执『场景不存在』把用户支去查错的域。要的是 `if row.subject_type == "
        "'perf_case':` 这种显式分支。")


def test_s3_front_subject_options_has_word() -> None:
    assert WORD in _tsx_subject_options(), (
        "前端 ScheduleTaskDrawer.tsx 的 SUBJECT_OPTIONS 没有 perf_case：下拉选不出、后端却认，"
        "用户照着下拉永远建不出这条定时。")


def test_s4_worker_task_registered() -> None:
    import app.worker as worker_mod
    task_names = set(worker_mod.celery_app.tasks)
    assert "perf_case.run" in task_names, (
        "worker 没登记 perf_case.run：fire 腿 send_task('perf_case.run') 落进 broker 却无 worker "
        "认领，回执 ok 而 run 永不执行。")


def test_positive_control_s2_subset_not_occurrence() -> None:
    """阳性对照：把判别句写成「函数体里出现字符串 perf_case」会同时绿掉『分支忘了写、
    兜底文案恰好提到 perf_case』这种假绿。钉 == 字面量才量得到『真有这条 if』。"""
    # 一个只把 WORD 写进 raise 文案、没有 == 比较的伪分支：occurrence 判据会误绿，== 判据必须红。
    fake_body = (
        "if subject_type not in ALLOWED:\n"
        "    raise ApiError('perf_case not wired', 422)\n"
    )
    occurrence = WORD in fake_body                       # True（假绿来源）
    eqs = set()
    for node in ast.walk(ast.parse(fake_body)):
        if isinstance(node, ast.Compare) and any(isinstance(o, ast.Eq) for o in node.ops):
            for s in [node.left] + list(node.comparators):
                if isinstance(s, ast.Constant) and isinstance(s.value, str):
                    eqs.add(s.value)
    assert occurrence is True, "阳性对照失效：伪分支里根本没出现 perf_case"
    assert WORD not in eqs, "== 判据必须读不出这条分支（它确实没写 ==）⇒ S2 的判别句有牙"
