"""D422 判据刀：失败可解释性（分类器纯函数 / 分布聚合 / flaky 推断 / 写点唯一静态门）。

钉的契约（对应 docs/2026-12-07-ux-hardening-batch-plan.md §D422 的七条验收）：

1. **分类器 = 纯函数**：词表每一键都有一条**真实执行侧定论句**做信号样本
   （句子逐字摘自源码出处，见 shared/failure_kind.py 的规则注释）；信号不足返回
   None，绝不硬猜；passed/fake_error/queued/running 不参与归因（None）。
   覆盖率哨兵：样本键集合必须 == FAILURE_KINDS——新增键没带信号样本即红。
2. **NULL = 未判定**：分布端点把 failure_kind IS NULL 单列成「未分类」桶，
   不并入任何具名类型；total 含 NULL 行（丢 NULL 行 = 分母说谎）；零计数键也出行。
3. **flaky 是推断不是结论**：响应带 samples/passes/fails 三样证据 + inconclusive/
   window/min_samples；样本 < FLAKY_MIN_SAMPLES 不判；话术是「疑似不稳定」；
   窗口默认 15 的推导必须留在源码注释里（数字可以漂，依据不许丢）。
4. **无 N+1**：分布对 run_record 的语句数恒 1（行多 20 倍语句数不许变）；
   flaky 恒 2（锚行 + 窗口采样）。用 before_cursor_execute 计数器（test_ui_case
   的 sql_log 同款），不引新依赖。
5. **权限与项目隔离**：两个端点都吃 api:run:read（非成员 403 forbidden、
   成员无位 403 insufficient_permission）；A 项目的行不出现在 B 项目聚合里；
   跨项目 run_id → 404。
6. **写点唯一（静态门 + 阳性对照）**：全仓给 `failure_kind` 赋值的语句
   （属性赋值、RunRecord 构造 kwarg、`update().values(...)`、字面量名 setattr
   四种形态，见 `_scan_failure_kind_assigns` 注）右侧必须调用 classify_failure——
   字面量绕过即红。门自带分母哨兵（扫到 0 条 = 尺子瞎了也红）与阳性对照
   （植入违规必须红）；盖不住的口子在同一处注明，不默吞。如实口径：写点**不止一处**（地板 14 处 / 5 文件），
   「唯一」指纪律不指数目——全部在「状态被定论」处、全部经 classifier。
7. **写点是行为**：settle_dead_run / save_run / new_run 三条构造链在 DB 面验证
   「定论腿落值，passed/fake_error/queued 恒 NULL」，GET 详情回显 failure_kind；
   pattern 与词表正反互逆；列宽不许抄魔数（从迁移源码正则推导）。
8. **docstring 三处规则冲突各钉一条「调换即红」**：配置 vs 网络字样、崩溃前缀 vs
   断言字样、执行机缺依赖 vs 「无法执行」——句子同时带两条规则的信号，断言靠前
   那条赢；把 _RULES 里点名的那一对调换顺序，对应测试必红。
9. **迁移形状 + 权限钥匙同源**：head 库对 information_schema——可空 / varchar
   宽度 / 索引名都从链头迁移源码读；upgrade 零回填有静态门；两端点权限位从
   REGISTRY 声明处取，授位成员转绿（403 卡的正是注册表里那一枚）。
"""
from __future__ import annotations

import ast
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from sqlalchemy import event, select, text

from app.core.db import new_id
from app.modules.execution.models import RunRecord
from app.shared.failure_kind import (
    FAILURE_KIND_LABELS,
    FAILURE_KIND_PATTERN,
    FAILURE_KIND_SUGGESTIONS,
    FAILURE_KINDS,
    FLAKY_MIN_SAMPLES,
    UNCLASSIFIED_KEY,
    UNCLASSIFIED_LABEL,
    classify_failure,
)

BASE = "/api/v1"
APP_DIR = Path(__file__).resolve().parents[1] / "app"
NOW = datetime.now(UTC).replace(tzinfo=None, microsecond=0)


# --------------------------------------------------------------------------
# 工具
# --------------------------------------------------------------------------

async def _proj(client, h, name: str) -> str:
    r = await client.post(BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _run(session, pid: str, name: str, *, status: str = "failed",
               failure_kind: str | None = None, trigger: str = "manual",
               subject_type: str = "scenario", subject_id: str | None = None,
               started_at: datetime | None = None,
               created_at: datetime | None = None) -> str:
    """直插 run_record（与 test_d242 同约定：查询面测试不经过写服务）。
    failure_kind 显式给 None = 未判定行（列的 NULL 态），不是「忘了填」。"""
    r = RunRecord(project_id=pid, subject_type=subject_type,
                  subject_id=subject_id or ("subj-" + name), subject_name=name,
                  trigger=trigger, status=status, failure_kind=failure_kind,
                  created_by=new_id(), started_at=started_at, finished_at=started_at)
    if created_at is not None:
        r.created_at = created_at
    session.add(r)
    await session.commit()
    return r.id


async def _dist(client, h, pid: str, **params) -> dict:
    r = await client.get(BASE + "/runs/failure-distribution",
                         params={"project_id": pid, **params}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


def _counts(body: dict) -> dict[str, int]:
    return {i["kind"]: i["count"] for i in body["items"]}


# --------------------------------------------------------------------------
# ① 分类器：每一键一条真实信号样本（句子逐字摘自源码）+ 判不了 None
# --------------------------------------------------------------------------

# (key, status, message, assertions)：message 全部是对应模块真实落进
# run_record.error / RunResult.error 的句子形状（出处见 failure_kind.py 规则注释）。
SIGNAL_SAMPLES: list[tuple[str, str, str | None, list[dict] | None]] = [
    ("interrupted", "error", "运行异常：RuntimeError: 引擎炸穿", None),          # runner.py
    ("interrupted", "error", "执行异常：KeyError: 'steps'", None),               # orchestration.py
    ("interrupted", "error", "步骤执行异常：KeyError: 'steps'", None),           # handlers 吸收腿
    ("interrupted", "error", "执行进程中断", None),                              # settle_dead_run
    ("timeout", "failed", "运行超时：已达 max_runtime_ms 上限，剩余步骤已跳过", None),  # adb/ui_core
    ("timeout", "error", "TCP 读取超时（5000ms）", None),                        # tcp_exec.py
    ("timeout", "failed", "请求失败：ConnectTimeout: timed out", None),  # 超时抢在「请求失败」网络腿前
    ("network_error", "failed", "ConnectError: [Errno 111] Connection refused", None),  # core 落类名
    ("network_error", "failed", "WebSocket 握手失败（status=401）", None),       # ws_exec.py
    ("network_error", "failed", "TCP 连接已建立但未收到任何数据", None),          # tcp_exec.py
    ("http_status", "failed", "1/1 条断言未通过：status_code 期望 200 实际 500", None),  # handlers
    ("http_status", "failed", None, [{"type": "status_code", "passed": False,
                                      "expected": "200", "actual": "500"}]),      # 消息腿落空→断言腿
    ("assertion_failed", "failed", "断言不成立：jsonpath $.code 期望 0 实际 1", None),  # 沙箱断言腿
    ("assertion_failed", "failed", "2/3 条场景公共断言未通过：jsonpath 期望 ok", None),
    ("assertion_failed", "failed", None, [{"type": "jsonpath", "passed": False}]),
    ("selector_not_found", "failed", "定位器 css:#login-btn 没找到，超时 5000ms", None),  # ui_core
    ("script_error", "error", "脚本执行失败：NameError: name 'x' is not defined", None),  # handlers
    ("script_error", "error", "环境前置脚本失败：SyntaxError", None),
    ("env_unavailable", "failed", "环境不可用：环境「联调」没绑定执行机", None),   # runner 环境腿
    ("env_unavailable", "failed", "浏览器启动失败（检查 chromium 是否已装）", None),  # ui_core
    ("env_unavailable", "failed", "缺少数据库驱动：asyncmy", None),               # sql_exec.py
    ("env_unavailable", "failed", "未安装 asyncssh 依赖，无法执行 SSH 请求", None),  # 见规则顺序注释
    ("config_missing", "error", "用例不可执行：步骤 2 的断言缺期望值", None),      # debug_services
    ("config_missing", "failed", "环境未配置 SSH 连接「c1」：请先在环境面板添加", None),  # protocols
    ("config_missing", "failed", "缺少变量：${token}", None),                     # handlers
    ("config_missing", "error", "debug 运行缺少入队时的图快照，无法执行", None),   # orchestration
    ("config_missing", "error", "场景不存在或已被删除，无法执行", None),
    ("config_missing", "error", "UI 用例不存在或已被回收，无法执行", None),
    ("config_missing", "failed", "TCP 请求缺少 host", None),
    ("config_missing", "failed", "SQL 语句不能为空", None),
    ("cancelled", "cancelled", None, None),                                        # 状态事实直写
]


@pytest.mark.parametrize("sample", SIGNAL_SAMPLES,
                         ids=[f"{i}-{s[0]}" for i, s in enumerate(SIGNAL_SAMPLES)])
def test_classifier_each_signal_sentence_maps_to_key(sample) -> None:
    key, status, message, assertions = sample
    assert classify_failure(status=status, message=message,
                            assertions=assertions) == key


def test_classifier_covers_every_vocab_key() -> None:
    """分母哨兵：信号样本集必须覆盖词表每一键——新增键没带来路信号即红。"""
    covered = {s[0] for s in SIGNAL_SAMPLES}
    assert covered == set(FAILURE_KINDS), f"缺信号样本的键：{set(FAILURE_KINDS) - covered}"
    # pattern / 标签 / 建议 三张表逐键对表（前端只拿这一份）
    import re
    for k in FAILURE_KINDS:
        assert re.match(FAILURE_KIND_PATTERN, k)
        assert k in FAILURE_KIND_LABELS and k in FAILURE_KIND_SUGGESTIONS
    assert UNCLASSIFIED_KEY not in FAILURE_KINDS  # NULL 展示名不是词表键


def test_classifier_insufficient_signal_is_none() -> None:
    # 有失败状态、没可用信号：宁可未分类，不许硬猜
    assert classify_failure(status="failed") is None
    assert classify_failure(status="failed", message=None) is None
    assert classify_failure(status="failed", message="一个词表里查无出处的新错误") is None
    assert classify_failure(status="failed", message="", assertions=[]) is None
    # 断言行全通过 = 没有未通过行，不是信号
    assert classify_failure(status="failed",
                            assertions=[{"type": "status_code", "passed": True}]) is None


@pytest.mark.parametrize("status", ["passed", "fake_error", "queued", "running"])
def test_classifier_non_failure_statuses_never_attributed(status: str) -> None:
    """passed 运行不参与归因：哪怕消息里全是失败字样也返回 None；
    fake_error 有自己的状态，不是失败子类（D325）。"""
    assert classify_failure(status=status, message="1/1 条断言未通过：status_code",
                            assertions=[{"type": "status_code", "passed": False}]) is None


def test_classifier_rule_order_discriminators() -> None:
    """有序表的顺序就是口径——这几条把优先级钉死，重排规则必须过脑子。"""
    # 设备等待超时走的是「用例不可执行：」前缀，但事实是超时不是配置缺
    assert classify_failure(status="error", message="用例不可执行：等待空闲设备超时（max_runtime_ms 已到）") == "timeout"
    # 执行机缺依赖的「无法执行」不是用例缺配置（处置动作是 pip install，不是改用例）
    assert classify_failure(status="error", message="未安装 websockets 依赖，无法执行 WebSocket 请求") == "env_unavailable"
    # 崩溃前缀先于断言字样：炸穿的消息顺带提到断言
    assert classify_failure(status="error", message="运行异常：AssertionError: 断言不成立") == "interrupted"
    # 定位器句带「超时」字样，根因是定位器失效
    assert classify_failure(status="failed", message="定位器 xpath://div 没找到，超时 8000ms") == "selector_not_found"
    # 消息腿命中后断言腿不再说话（消息 > 断言行）
    assert classify_failure(status="failed", message="TCP 连接已建立但未收到任何数据",
                            assertions=[{"type": "jsonpath", "passed": False}]) == "network_error"
    # cancelled 是状态事实：带什么消息都归 cancelled
    assert classify_failure(status="cancelled", message="运行超时：已达 max_runtime_ms 上限") == "cancelled"


# --------------------------------------------------------------------------
# ② 分布聚合：NULL 桶显式、total 含 NULL、零计数出行、口径筛
# --------------------------------------------------------------------------

async def test_distribution_null_bucket_explicit_and_total_keeps_null(
        client, session, make_user) -> None:
    _, h = await make_user("d422a", admin=True)
    pid = await _proj(client, h, "D422NULL桶")
    await _run(session, pid, "t1", status="failed", failure_kind="timeout")
    await _run(session, pid, "t2", status="error", failure_kind="timeout")
    # 三条未判定行：词表落地前的存量形状 = 终态 + failure_kind IS NULL
    await _run(session, pid, "n1", status="failed")
    await _run(session, pid, "n2", status="failed")
    await _run(session, pid, "n3", status="error")
    await _run(session, pid, "c1", status="cancelled", failure_kind="cancelled")

    body = await _dist(client, h, pid)
    counts = _counts(body)
    # NULL 单列成「未分类」，不并入 timeout/cancelled——并桶就是把「不知道」说成「知道」
    assert counts[UNCLASSIFIED_KEY] == 3
    assert counts["timeout"] == 2 and counts["cancelled"] == 1
    # total 不许丢 NULL 行
    assert body["total"] == 6
    assert body["total"] == sum(i["count"] for i in body["items"])
    unk = next(i for i in body["items"] if i["kind"] == UNCLASSIFIED_KEY)
    assert unk["label"] == UNCLASSIFIED_LABEL and unk["suggestion"]


async def test_distribution_emits_zero_buckets_in_vocab_order(
        client, session, make_user) -> None:
    _, h = await make_user("d422b", admin=True)
    pid = await _proj(client, h, "D422骨架")
    await _run(session, pid, "唯一一条", status="failed", failure_kind="http_status")
    body = await _dist(client, h, pid)
    kinds = [i["kind"] for i in body["items"]]
    # 展示序 = 词表枚举序 + 未分类垫底；零计数键也出行（缺桶=今天没有，不是不存在）
    assert kinds == list(FAILURE_KINDS) + [UNCLASSIFIED_KEY]
    counts = _counts(body)
    assert counts["http_status"] == 1
    assert sum(counts.values()) == 1
    assert sum(1 for k, v in counts.items() if v == 0) == len(FAILURE_KINDS)  # 9 个零桶
    first = body["items"][0]
    assert first["label"] == FAILURE_KIND_LABELS["timeout"] and first["suggestion"]


async def test_distribution_denominator_excludes_non_terminal_states(
        client, session, make_user) -> None:
    _, h = await make_user("d422c", admin=True)
    pid = await _proj(client, h, "D422分母")
    await _run(session, pid, "过", status="passed")
    await _run(session, pid, "误报", status="fake_error")
    await _run(session, pid, "排队", status="queued")
    await _run(session, pid, "在跑", status="running")
    await _run(session, pid, "败", status="failed", failure_kind="assertion_failed")
    body = await _dist(client, h, pid)
    assert body["total"] == 1 and _counts(body)["assertion_failed"] == 1


async def test_distribution_debug_axis_and_time_window_and_subject(
        client, session, make_user) -> None:
    _, h = await make_user("d422d", admin=True)
    pid = await _proj(client, h, "D422口径筛")
    await _run(session, pid, "调试败", status="failed", failure_kind="timeout",
               trigger="debug")
    await _run(session, pid, "手动败", status="failed", failure_kind="timeout")
    # 调试不污染质量结论（默认）；include_debug 显式放开
    assert _counts(await _dist(client, h, pid))["timeout"] == 1
    assert _counts(await _dist(client, h, pid, include_debug="true"))["timeout"] == 2

    jan = datetime(2026, 1, 15, 8, 0, 0)
    await _run(session, pid, "一月跑", status="failed", failure_kind="network_error",
               started_at=jan)
    await _run(session, pid, "三月跑", status="failed", failure_kind="network_error",
               started_at=datetime(2026, 3, 1, 8, 0, 0))
    win = {"since": "2026-01-01T00:00:00", "until": "2026-01-31T23:59:59"}
    body = await _dist(client, h, pid, **win)
    assert _counts(body)["network_error"] == 1, "started_at 命中窗内一条"
    assert body["since"] == win["since"] and body["until"] == win["until"]
    # started_at 为 NULL 的老行走 COALESCE(created_at) 兜底（D177 口径）
    await _run(session, pid, "无开始时刻", status="failed", failure_kind="script_error",
               started_at=None, created_at=jan)
    assert _counts(await _dist(client, h, pid, **win))["script_error"] == 1
    # 主体轴下钻
    await _run(session, pid, "接口败", status="failed", failure_kind="http_status",
               subject_type="api_case", subject_id="api-42")
    by_type = await _dist(client, h, pid, subject_type="api_case")
    assert _counts(by_type)["http_status"] == 1 and by_type["total"] == 1
    by_id = await _dist(client, h, pid, subject_id="api-42")
    assert by_id["total"] == 1
    assert by_id["subject_type"] is None and by_id["subject_id"] == "api-42"


# --------------------------------------------------------------------------
# ③ flaky：三样证据、地板、话术、窗口推导与可配置回落
# --------------------------------------------------------------------------

async def _flaky(client, h, pid: str, rid: str) -> tuple[int, dict]:
    r = await client.get(f"{BASE}/runs/{rid}/flaky", params={"project_id": pid}, headers=h)
    return r.status_code, r.json()


async def test_flaky_suspect_carries_three_evidences_and_inferential_label(
        client, session, make_user) -> None:
    _, h = await make_user("d422e", admin=True)
    pid = await _proj(client, h, "D422疑似")
    for i in range(4):
        await _run(session, pid, f"过{i}", status="passed", subject_id="subj-x")
    for i in range(2):
        await _run(session, pid, f"败{i}", status="failed", subject_id="subj-x")
    anchor = await _run(session, pid, "锚", status="failed", subject_id="subj-x")
    code, body = await _flaky(client, h, pid, anchor)
    assert code == 200, body
    # 证据三件套必须在场（suspect 只是推断位，读者要能自己核账）
    assert body["samples"] == 7 and body["passes"] == 4
    assert body["fails"] == 3  # failed+error 同尺；error 也算失败腿
    assert body["suspect"] is True
    # 话术是「疑似不稳定」，不是「不稳定」也不是裸布尔结论
    assert body["label"] == "疑似不稳定"
    assert body["run_id"] == anchor and body["subject_id"] == "subj-x"
    assert body["min_samples"] == FLAKY_MIN_SAMPLES and body["window"] == 15
    assert body["inconclusive"] == 0
    # 响应形状钉死：没有 flaky=true 这种把推断冒充成结论的字段
    assert set(body) == {"run_id", "subject_type", "subject_id", "suspect", "label",
                         "samples", "passes", "fails", "inconclusive", "window",
                         "min_samples"}


async def test_flaky_below_min_samples_is_not_suspect(client, session, make_user) -> None:
    """行为上已经既过又败，但样本没有统计资格——地板必须压住「改坏又改回」。"""
    _, h = await make_user("d422f", admin=True)
    pid = await _proj(client, h, "D422地板")
    await _run(session, pid, "过1", status="passed", subject_id="subj-f")
    await _run(session, pid, "过2", status="passed", subject_id="subj-f")
    await _run(session, pid, "败1", status="failed", subject_id="subj-f")
    anchor = await _run(session, pid, "败2", status="error", subject_id="subj-f")
    # 别的主体类型的行不许混进窗口（subject_type 也是采样键）
    for i in range(5):
        await _run(session, pid, f"串台{i}", status="passed", subject_id="subj-f",
                   subject_type="api_case")
    code, body = await _flaky(client, h, pid, anchor)
    assert code == 200
    assert body["samples"] == 4 < body["min_samples"]
    assert body["passes"] == 2 and body["fails"] == 2
    assert body["suspect"] is False and body["label"] is None


async def test_flaky_needs_both_pass_and_fail(client, session, make_user) -> None:
    _, h = await make_user("d422g", admin=True)
    pid = await _proj(client, h, "D422单桶")
    for i in range(6):
        await _run(session, pid, f"全败{i}", status="failed", subject_id="subj-all")
    a1 = await _run(session, pid, "全败锚", status="error", subject_id="subj-all")
    _, b1 = await _flaky(client, h, pid, a1)
    assert b1["samples"] == 7 and b1["fails"] == 7 and b1["passes"] == 0
    assert b1["suspect"] is False
    # queued/running 没有结论，不进样本
    await _run(session, pid, "排队", status="queued", subject_id="subj-q")
    await _run(session, pid, "在跑", status="running", subject_id="subj-q")
    a2 = await _run(session, pid, "样本少", status="failed", subject_id="subj-q")
    _, b2 = await _flaky(client, h, pid, a2)
    assert b2["samples"] == 1 and b2["suspect"] is False


async def test_flaky_inconclusive_states_take_sample_slots(
        client, session, make_user) -> None:
    """fake_error/cancelled 占样本位但不进通过/失败两桶（D325：两桶都不进）。"""
    _, h = await make_user("d422h", admin=True)
    pid = await _proj(client, h, "D422误报位")
    for i in range(3):
        await _run(session, pid, f"误报{i}", status="fake_error", subject_id="subj-i")
    await _run(session, pid, "取消1", status="cancelled", subject_id="subj-i")
    await _run(session, pid, "过1", status="passed", subject_id="subj-i")
    anchor = await _run(session, pid, "败1", status="failed", subject_id="subj-i")
    _, body = await _flaky(client, h, pid, anchor)
    assert body["samples"] == 6
    assert body["passes"] == 1 and body["fails"] == 1
    assert body["inconclusive"] == 4  # 3 误报 + 1 取消
    assert body["suspect"] is True  # 样本够 + 既过又败（误报没资格压结论也没资格撑结论）


async def test_flaky_window_default_truncates_and_kv_override_falls_back(
        client, session, make_user) -> None:
    from app.modules.schedule.models import KvSetting

    _, h = await make_user("d422i", admin=True)
    pid = await _proj(client, h, "D422窗口")
    base = NOW - timedelta(hours=2)
    # 17 条老通过 + 1 条新失败：默认窗 15 ⇒ 只数最近的 15（1 败 + 14 过），
    # 证明默认 N=15 真在截断，而不是「有多少数多少」。
    for i in range(17):
        await _run(session, pid, f"老过{i}", status="passed", subject_id="subj-w",
                   created_at=base + timedelta(minutes=i))
    anchor = await _run(session, pid, "新败", status="failed", subject_id="subj-w",
                        created_at=base + timedelta(hours=1))
    _, body = await _flaky(client, h, pid, anchor)
    assert body["window"] == 15 and body["samples"] == 15
    assert body["passes"] == 14 and body["fails"] == 1

    kv = KvSetting(key="flaky_window_samples", value=7)
    session.add(kv)
    await session.commit()
    _, body = await _flaky(client, h, pid, anchor)
    assert body["window"] == 7 and body["samples"] == 7  # 合法覆盖：≥地板即采用
    for bad, why in [(2, "低于地板"), ("9", "非 int"), (True, "bool 不是 int")]:
        kv.value = bad  # type: ignore[assignment]  # 故意塞非 int 的形状，测回落腿
        await session.commit()
        _, body = await _flaky(client, h, pid, anchor)
        assert body["window"] == 15, f"{why}的配置必须回落默认，不许配穿地板"


def test_flaky_window_default_has_derivation_comment() -> None:
    """业主口径：魔法数字必须带设计依据。删注释 = 依据丢失 = 红。"""
    src = (APP_DIR / "modules/execution/failure_services.py").read_text(encoding="utf-8")
    lines = src.splitlines()
    idx = next(i for i, line in enumerate(lines) if "FLAKY_WINDOW_DEFAULT = 15" in line)
    block = "\n".join(lines[max(0, idx - 12):idx])
    assert "# " in block and "FLAKY_MIN_SAMPLES" in block and "地板" in block, \
        "N=15 的推导注释（地板 5 / 窗口为何取 15）必须留在赋值语句旁边"


# --------------------------------------------------------------------------
# ④ 无 N+1：run_record 语句数与行数无关（before_cursor_execute 计数器）
# --------------------------------------------------------------------------

def _run_record_listener(captured: list[str]):
    """before_cursor_execute 计数器（test_ui_case 的 sql_log 同款），返回可 remove 的具名监听。"""
    def _catch(conn, cursor, statement, parameters, context, executemany) -> None:
        captured.append(statement)
    return _catch


async def test_distribution_sql_count_is_one_regardless_of_rows(
        client, session, make_user, engine) -> None:
    """20 条行 vs 语句数：聚合是一条 GROUP BY。改成逐行查询（N+1）语句数会跳到 ≥20。"""
    _, h = await make_user("d422j", admin=True)
    pid = await _proj(client, h, "D422无N+1")
    kinds = ["timeout", "network_error", None, "http_status", "cancelled"]
    for i in range(20):
        await _run(session, pid, f"r{i}", status="failed", failure_kind=kinds[i % 5])
    captured: list[str] = []
    listener = _run_record_listener(captured)
    event.listen(engine.sync_engine, "before_cursor_execute", listener)
    try:
        body = await _dist(client, h, pid)
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", listener)
    assert body["total"] == 20
    rr = [s for s in captured if "run_record" in s]
    assert len(rr) == 1, f"分布聚合对 run_record 必须恒一条 GROUP BY，实际 {len(rr)} 条：{rr}"
    assert "GROUP BY" in rr[0].upper()


async def test_flaky_sql_count_is_bounded(client, session, make_user, engine) -> None:
    """flaky 对 run_record 恒 2 条（锚行 + 窗口采样），不随窗口内行数增长。"""
    _, h = await make_user("d422k", admin=True)
    pid = await _proj(client, h, "D422flakySQL")
    for i in range(18):
        await _run(session, pid, f"s{i}", status="passed" if i % 3 else "failed",
                   subject_id="subj-s")
    anchor = await _run(session, pid, "锚", status="failed", subject_id="subj-s")
    captured: list[str] = []
    listener = _run_record_listener(captured)
    event.listen(engine.sync_engine, "before_cursor_execute", listener)
    try:
        code, body = await _flaky(client, h, pid, anchor)
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", listener)
    assert code == 200 and body["samples"] == 15  # 窗口截断也在有界语句里完成
    rr = [s for s in captured if "run_record" in s]
    assert len(rr) == 2, f"锚行 + 采样共 2 条，实际 {len(rr)}：{rr}"


# --------------------------------------------------------------------------
# ⑤ 权限位与项目隔离
# --------------------------------------------------------------------------

async def test_distribution_requires_perm_and_stays_in_project(
        client, session, make_user) -> None:
    from app.modules.iam.models import RoleTemplate

    u, h = await make_user("d422l", admin=True)
    pid = await _proj(client, h, "D422甲项目")
    other = await _proj(client, h, "D422乙项目")
    await _run(session, pid, "甲败", status="failed", failure_kind="timeout")
    await _run(session, pid, "甲未判定", status="error")

    # 非成员 403 forbidden
    lurk0, h0 = await make_user("d422m")
    r = await client.get(BASE + "/runs/failure-distribution",
                         params={"project_id": pid}, headers=h0)
    assert r.status_code == 403 and r.json()["code"] == "forbidden"
    # 成员但无 api:run:read 位
    session.add(RoleTemplate(code="D422_NO_RUN", name="看不到运行",
                             perms=["project:read"], builtin=False))
    await session.commit()
    lurk1, h1 = await make_user("d422n")
    put = await client.put(f"{BASE}/projects/{pid}/members/{lurk1.id}",
                           json={"role_code": "D422_NO_RUN"}, headers=h)
    assert put.status_code == 200, put.text
    r2 = await client.get(BASE + "/runs/failure-distribution",
                          params={"project_id": pid}, headers=h1)
    assert r2.status_code == 403 and r2.json()["code"] == "insufficient_permission"

    # A 的行不出现在 B 的聚合里（连未分类桶都不许漏）
    body = await _dist(client, h, other)
    assert body["total"] == 0
    assert all(i["count"] == 0 for i in body["items"]), "B 项目全桶皆零"
    assert body["project_id"] == other


async def test_flaky_requires_perm_and_cross_project_is_404(
        client, session, make_user) -> None:
    from app.modules.iam.models import RoleTemplate

    u, h = await make_user("d422o", admin=True)
    pid = await _proj(client, h, "D422flaky甲")
    pid2 = await _proj(client, h, "D422flaky乙")
    rid = await _run(session, pid, "锚", status="failed", failure_kind="timeout")

    lurk0, h0 = await make_user("d422p")
    code, body = await _flaky(client, h0, pid, rid)
    assert code == 403 and body["code"] == "forbidden"
    session.add(RoleTemplate(code="D422_NO_RUN2", name="看不到运行2",
                             perms=["project:read"], builtin=False))
    await session.commit()
    lurk1, h1 = await make_user("d422q")
    put = await client.put(f"{BASE}/projects/{pid}/members/{lurk1.id}",
                           json={"role_code": "D422_NO_RUN2"}, headers=h)
    assert put.status_code == 200, put.text
    code, body = await _flaky(client, h1, pid, rid)
    assert code == 403 and body["code"] == "insufficient_permission"
    # 拿甲项目的 run_id 查乙项目 → 404（与 run_get 同尺，不泄露存在性）
    code, body = await _flaky(client, h, pid2, rid)
    assert code == 404 and body["code"] == "not_found"


# --------------------------------------------------------------------------
# ⑥ 写点唯一静态门：failure_kind 的每个赋值右侧必须是 classify_failure
# --------------------------------------------------------------------------

def _name_of(node: ast.expr) -> str | None:
    """`foo` → "foo"、`a.b` → "b"（与 helper 同名取末段），其余 None。"""
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        return node.attr
    return None


def _is_classifier_call(value: ast.expr) -> bool:
    return _name_of(value.func) == "classify_failure" if isinstance(value, ast.Call) else False


def _scan_failure_kind_assigns(path: Path) -> tuple[list[tuple[int, str]], list[int]]:
    """返回 (全部写点 [(行号, 形态)], 非 classifier 的写点行号)。

    写点四种形态，全是本仓在用的列写入手法（不是假想形状）：
      assign  `rec.failure_kind = ...`（属性赋值）
      ctor    `RunRecord(failure_kind=...)`（构造 kwarg）
      values  `update(...).values(failure_kind=...)`（ORM bulk UPDATE；本仓
              update().values() 有 12+ 处在用，见 iam/personal_services.py:50 等）
      setattr `setattr(row, "failure_kind", ...)`（model_cfg/services.py:145、
              performance/services.py:404 就是这个形状）

    RunOut/dict 里的 failure_kind 是读面输出不是写点，不算。

    **盖不住的口子（明说，别当成盖住了）**：
      · `setattr(row, field, v)` 的 field 来自变量（如 performance/services.py:401 的
        `for field in simple`）时静态分不清值，本门不判——那种列表里塞进 "failure_kind"
        只能靠 review。
      · 老式 `session.query(...).update({"failure_kind": ...})` 不判。不是懒得写：
        `.update({` 在本仓同时是 ORM bulk UPDATE 与**普通字典合并**（pair_services.py:306
        的 `e.details.update({...})`、exchange.py:265、dubbo_exec.py:187 都是后者），
        静态分不清 receiver 类型；而字面 key `"failure_kind"` 也确实在读面出现
        （execution/services.py:59 的 FieldDecl 注册表）。按 key 硬认会把读面判成写点，
        要精准就得做类型推断——那条腿留给 review，不假装静态门能盖。
    """
    tree = ast.parse(path.read_text(encoding="utf-8-sig"))
    writes: list[tuple[int, str]] = []
    bad: list[int] = []

    def _check(node: ast.AST, value: ast.expr, form: str) -> None:
        # lineno 只在这些节点上有（Assign / keyword=values·ctor / Call=setattr）
        assert isinstance(node, (ast.Assign, ast.keyword, ast.Call))
        writes.append((node.lineno, form))
        if not _is_classifier_call(value):
            bad.append(node.lineno)

    for node in ast.walk(tree):
        if isinstance(node, ast.Assign):
            for t in node.targets:
                if isinstance(t, ast.Attribute) and t.attr == "failure_kind":
                    _check(node, node.value, "assign")
        elif isinstance(node, ast.Call):
            fname = _name_of(node.func)
            if fname == "RunRecord":
                for kw in node.keywords:
                    if kw.arg == "failure_kind":
                        _check(kw, kw.value, "ctor")
            elif fname == "values":
                for kw in node.keywords:
                    if kw.arg == "failure_kind":
                        _check(kw, kw.value, "values")
            elif fname == "setattr" and len(node.args) >= 2:
                target, field = node.args[0], node.args[1]
                if (isinstance(field, ast.Constant) and field.value == "failure_kind"
                        and isinstance(target, ast.Name)):
                    # 只认具名对象：self./row.attr 那类已由 assign 腿覆盖，重复计会虚抬分母。
                    _check(node, node.args[2] if len(node.args) > 2 else target, "setattr")
    return writes, bad


def _scan_app() -> tuple[list[tuple[Path, list[tuple[int, str]]]], list[tuple[Path, list[int]]]]:
    all_writes: list[tuple[Path, list[tuple[int, str]]]] = []
    offenders: list[tuple[Path, list[int]]] = []
    for p in APP_DIR.rglob("*.py"):
        writes, bad = _scan_failure_kind_assigns(p)
        if writes:
            all_writes.append((p, writes))
        if bad:
            offenders.append((p, bad))
    return all_writes, offenders


def test_write_point_gate_repo_is_clean() -> None:
    all_writes, offenders = _scan_app()
    total = sum(len(w) for _, w in all_writes)
    # 分母哨兵：扫到零写点 = 尺子坏了，同样不许绿（d337 同款纪律）。
    # 13 属性赋值 + 1 构造 kwarg 是 D422 落地时逐一数过的地板；新增合法写点
    # （经 classify_failure）只会抬数，不会误红。
    assert total >= 14, f"扫描器没扫到既有写点（{total}），尺子失效"
    files = {p.relative_to(APP_DIR.parent).as_posix() for p, _ in all_writes}
    assert files == {
        "app/modules/execution/services.py",
        "app/modules/scenario/engine/runner.py",
        "app/modules/scenario/orchestration.py",
        "app/modules/ui_test/debug_services.py",
        "app/modules/adb_test/debug_services.py",
    }, f"failure_kind 写点文件集变了：{sorted(files)}——改口径要连门一起改"
    assert not offenders, (
        "这些 failure_kind 赋值没走 classify_failure（字面量/旁路 = 第二真源）："
        + "; ".join(f"{p.relative_to(APP_DIR.parent).as_posix()}:{ls}" for p, ls in offenders))


def test_write_point_gate_positive_control(tmp_path) -> None:
    """阳性对照：植入违规必须红，合规必须放过——0 findings 在对红之前只是假设。"""
    bad_assign = tmp_path / "bad_assign.py"
    bad_assign.write_text('def f(rec):\n    rec.failure_kind = "timeout"\n', encoding="utf-8")
    bad_ctor = tmp_path / "bad_ctor.py"
    bad_ctor.write_text('def f():\n    return RunRecord(project_id="p", failure_kind="cancelled")\n',
                        encoding="utf-8")
    good = tmp_path / "good.py"
    good.write_text("from app.shared.failure_kind import classify_failure\n\n"
                    'def f(rec, s, m):\n    rec.failure_kind = classify_failure(status=s, message=m)\n',
                    encoding="utf-8")
    quiet = tmp_path / "quiet.py"
    quiet.write_text("x = {'failure_kind': 'not_a_write'}\n", encoding="utf-8")

    w1, b1 = _scan_failure_kind_assigns(bad_assign)
    assert w1 and b1 == [2], "字面量属性赋值必须判违规"
    w2, b2 = _scan_failure_kind_assigns(bad_ctor)
    assert w2 and b2, "RunRecord 构造里的字面量 kwarg 必须判违规"
    w3, b3 = _scan_failure_kind_assigns(good)
    assert w3 and not b3, "classify_failure 赋值是合规写点：计入分母、不判违规"
    w4, b4 = _scan_failure_kind_assigns(quiet)
    assert not w4 and not b4, "dict 字面量里的同名 key 不是写点"

    # 以下四组是"盖住的形状"与"刻意不盖的形状"各自的对照——新腿没有对照
    # ＝那条腿只是代码，不是门禁（半修即绿）。
    bad_values = tmp_path / "bad_values.py"
    bad_values.write_text("from sqlalchemy import update\n\n"
                          "def f(db, rid):\n"
                          "    db.execute(update(RunRecord).where(RunRecord.id == rid)"
                          ".values(failure_kind=\"timeout\"))\n", encoding="utf-8")
    w5, b5 = _scan_failure_kind_assigns(bad_values)
    assert w5 and b5 == [4], "bulk update().values(failure_kind=字面量) 必须判违规"

    good_values = tmp_path / "good_values.py"
    good_values.write_text("from app.shared.failure_kind import classify_failure\n"
                           "from sqlalchemy import update\n\n"
                           "def f(db, rid, s, m):\n"
                           "    db.execute(update(RunRecord).where(RunRecord.id == rid)"
                           ".values(failure_kind=classify_failure(status=s, message=m)))\n",
                           encoding="utf-8")
    w6, b6 = _scan_failure_kind_assigns(good_values)
    assert [f for _, f in w6] == ["values"] and not b6, "values 形态合规写点：计 1 条、不判违规"

    bad_setattr = tmp_path / "bad_setattr.py"
    bad_setattr.write_text('def f(rec):\n    setattr(rec, "failure_kind", "timeout")\n',
                           encoding="utf-8")
    w7, b7 = _scan_failure_kind_assigns(bad_setattr)
    assert w7 and b7 == [2], "字面量名 setattr 写点必须判违规"

    # 负向对照：这就是 docstring 里明说"盖不住"的口子——field 是变量。
    # 断言它**不判**，是为了让这个盲区有记录：哪天有人补上类型推断让它变红，
    # 会立刻知道自己改变了门的覆盖面（而不是悄悄多盖了一块）。
    dyn_setattr = tmp_path / "dyn_setattr.py"
    dyn_setattr.write_text('FIELDS = ("failure_kind",)\n\n'
                           "def f(rec, v):\n"
                           "    for field in FIELDS:\n        setattr(rec, field, v)\n",
                           encoding="utf-8")
    w8, b8 = _scan_failure_kind_assigns(dyn_setattr)
    assert not w8 and not b8, "变量名 setattr 是已知盲区（docstring 注明），此腿记录覆盖面"

    # 接收者是属性（self.row.failure_kind = ...）由 assign 腿计一次；
    # setattr(self.row, "failure_kind", ...) 刻意不计，防止同一写点虚抬分母。
    attr_setattr = tmp_path / "attr_setattr.py"
    attr_setattr.write_text('def f(self):\n    setattr(self.row, "failure_kind", "timeout")\n',
                            encoding="utf-8")
    w9, b9 = _scan_failure_kind_assigns(attr_setattr)
    assert not w9, "接收者是属性表达式时不重复计数（避免分母虚高）"


# --------------------------------------------------------------------------
# ⑦ pattern ↔ 词表正反互逆（只测了正向 = 半把尺子）
# --------------------------------------------------------------------------

# 反例集：每一个都必须被 pattern 拒收。逐类讲清它守的是什么——
# 反例集是空的或太宽，pattern 就退化成「什么都像键」。
PATTERN_REJECTS: list[str] = [
    UNCLASSIFIED_KEY,     # 「未分类」是展示名不是词表键——混进来就是第二真源开门
    "_first",             # 内部实现字样不是对外键
    "",                   # 空串
    "timeoutx",           # 尾部拖字
    "xtimeout",           # 头部添字
    "time out",           # 中缀空格
    "Timeout",            # 大小写敏感（键的唯一写法在 pattern 里钉死）
    "timeout|network_error",  # 没锚定的话这就是两条键的拼接后门
    "a" * 33,             # 比迁移列宽（⑧ 从源码推导）还长一格
]


@pytest.mark.parametrize("bad", PATTERN_REJECTS)
def test_pattern_rejects_everything_outside_vocab(bad: str) -> None:
    """§D422 裁定①的反向腿：正向（每键必中）在 ① 的哨兵里，负向在这里。

    「键长度容得下列宽」不在这里抄一个 32 来断言——那是 ⑧ 从迁移源码推导的事；
    这里只放一个比推导值严格更长的串，值本身用 "a"×33 构造，判据在 ⑧ 补齐。
    """
    import re

    assert not re.match(FAILURE_KIND_PATTERN, bad)


def test_pattern_and_vocab_are_mutually_inverse() -> None:
    """互逆的另一半：pattern 能接受的合法形状只有词表这 10 个键——
    alternation 里若漂进一个词表没有的键（或漏掉一个），这里必须红。"""
    import re

    alt = FAILURE_KIND_PATTERN[len("^("):-len(")$")]
    assert tuple(alt.split("|")) == FAILURE_KINDS, \
        "pattern 的 alternation 必须与 FAILURE_KINDS 同键同序（前端逐字抠这段对表）"
    for k in FAILURE_KINDS:
        assert re.match(FAILURE_KIND_PATTERN, k)


# --------------------------------------------------------------------------
# ⑧ 列宽不许抄魔数：从迁移源码推导，再与模型/词表三方对表
# --------------------------------------------------------------------------

MIG_0092 = APP_DIR.parent / "migrations" / "versions" / "0092_failure_kind.py"


def _migration_column_width() -> int:
    """从 0092 迁移源码正则抠出 failure_kind 列的 String(length=N)。

    测试里出现字面量 32 就是抄答案——列宽改了，这里读不到新值才算对。
    """
    import re

    src = MIG_0092.read_text(encoding="utf-8")
    m = re.search(r'Column\(\s*"failure_kind".*?String\(length=(\d+)\)', src, re.S)
    assert m, "0092 里 failure_kind 列的 String(length=N) 形状变了，推导器要跟着改"
    return int(m.group(1))


def test_vocab_key_length_fits_migration_column_width() -> None:
    """§D422 裁定①的第三角：最长键 ≤ 迁移列宽，列宽以模型列 = 迁移声明为准。

    三方对表：迁移源码（推导）、RunRecord 运行时列（ORM 真身）、词表最长键。
    任何一侧漂了（键加长没改列 / 列改了没同步键），这里红。
    """
    width = _migration_column_width()
    col = RunRecord.__table__.c.failure_kind
    col_width = getattr(col.type, "length", None)  # mypy：TypeEngine 基类没有 length，String 才有
    assert col_width == width, \
        f"模型列宽 {col_width} ≠ 迁移声明 {width}：alembic autogen 会偷偷改列"
    longest = max(FAILURE_KINDS, key=len)
    assert len(longest) <= width, f"最长键 {longest!r}（{len(longest)}）放不进 varchar({width})"
    # 词表是闭集：键长地板 = 最长键本身（「刚好容得下」与「宽出一截」都放行，
    # 宽出的富余是迁移自己声明的口径，不由测试替它收紧）。
    assert len(longest) == max(len(k) for k in FAILURE_KINDS)


# --------------------------------------------------------------------------
# ⑨ docstring 的三处规则冲突：各钉一条「调换即红」（裁定②硬要求）
# --------------------------------------------------------------------------

def _rules_order() -> list[tuple[str, str]]:
    """AST 读 _RULES：按声明序返回 [(规则键, 谓词字样拼接)]。

    不用行号：谓词跨行换行、注释里也引用同样的字样——行号定位器会被这两种形状绊倒。
    AST 拿到的是「规则的声明顺序 + 每条规则真正匹配的字样」，正是判据本体。
    """
    tree = ast.parse((APP_DIR / "shared/failure_kind.py").read_text(encoding="utf-8"))
    assign = next(n for n in tree.body
                  if isinstance(n, (ast.Assign, ast.AnnAssign))
                  and any(isinstance(t, ast.Name) and t.id == "_RULES"
                          for t in ([n.target] if isinstance(n, ast.AnnAssign) else n.targets)))
    value = assign.value
    assert isinstance(value, ast.Tuple)
    out: list[tuple[str, str]] = []
    for elt in value.elts:
        assert isinstance(elt, ast.Tuple) and len(elt.elts) == 2
        key_node, pred_node = elt.elts[0], elt.elts[1]
        assert isinstance(key_node, ast.Constant) and isinstance(key_node.value, str)
        assert isinstance(pred_node, ast.Call)
        text = "".join(a.value for a in pred_node.args
                       if isinstance(a, ast.Constant) and isinstance(a.value, str))
        out.append((key_node.value, text))
    assert len(out) >= 10, f"_RULES 形状变了（读到 {len(out)} 条），定位器要跟着改"
    return out


def _first_rule_with(signal: str) -> int:
    """第一个谓词含 signal 的规则下标——「调换这两条规则」里的第一条。"""
    hits = [i for i, (_, text) in enumerate(_rules_order()) if signal in text]
    assert hits, f"信号 {signal!r} 不在任何规则谓词里——判别法失效（规则被改名？）"
    return hits[0]


def test_order_conflict_a_config_before_network_swap_makes_it_red() -> None:
    """冲突 (a)「资产/配置缺失先于网络失败」——一句双信号。

    句子取 protocols.py 真实话术（「环境未配置数据源「x」」），拼上 ssh/tcp 执行器
    的「连接失败」字样（failure_kind.py 注释自己举例的复合句形状）。
    判别法：config_missing 规则（含「环境未配置」）在 _RULES 里必须排在
    network_error 规则（含「连接失败」）之前。把这两条规则调换顺序——
    「环境未配置」的处置动作（补数据源）就被「连接失败」（查网络）顶掉——
    本断言即红。
    """
    msg = "环境未配置数据源「主库」：请先在环境面板添加（连接失败：目标库不可达）"
    assert classify_failure(status="failed", message=msg) == "config_missing"

    order = _rules_order()
    i_cfg = _first_rule_with("环境未配置")
    i_net = _first_rule_with("连接失败")
    assert order[i_cfg][0] == "config_missing" and order[i_net][0] == "network_error"
    assert i_cfg < i_net, \
        f"config_missing（#{i_cfg}）必须排在带「连接失败」的 network_error（#{i_net}）之前"


def test_order_conflict_b_interrupted_before_assertion_swap_makes_it_red() -> None:
    """冲突 (b)「崩溃前缀先于断言字样」——引擎炸穿的消息顺带提到断言。

    判别法：interrupted 规则（startswith「运行异常：」）必须先于 assertion_failed
    规则（contains「断言不成立」）。调换那两条规则，
    「运行异常：AssertionError: 断言不成立」会被判成 assertion_failed——
    「没跑完」被说成「跑完了但断言不对」，处置动作从查引擎变成查断言——本断言即红。
    """
    msg = "运行异常：AssertionError: 断言不成立"
    assert classify_failure(status="error", message=msg) == "interrupted"

    order = _rules_order()
    i_int = _first_rule_with("运行异常：")
    i_ast = _first_rule_with("断言不成立")
    assert order[i_int][0] == "interrupted" and order[i_ast][0] == "assertion_failed"
    assert i_int < i_ast, \
        f"interrupted（#{i_int}）必须排在带「断言不成立」的 assertion_failed（#{i_ast}）之前"


def test_order_conflict_c_env_before_config_swap_makes_it_red() -> None:
    """冲突 (c)「执行机缺依赖先于配置缺失」——真句出自 ssh_exec.py。

    「未安装 asyncssh 依赖，无法执行 SSH 请求」一句双信号：env 规则（「未安装」）
    与 config 规则（「无法执行」）。处置动作完全不同（pip install vs 改用例）。
    判别法：带「未安装」的 env_unavailable 规则必须先于带「无法执行」的
    config_missing 规则。调换这两条规则，本断言即红。
    """
    msg = "未安装 asyncssh 依赖，无法执行 SSH 请求"
    assert classify_failure(status="error", message=msg) == "env_unavailable"

    order = _rules_order()
    i_env = _first_rule_with("未安装")
    i_cfg = _first_rule_with("无法执行")
    assert order[i_env][0] == "env_unavailable" and order[i_cfg][0] == "config_missing"
    assert i_env < i_cfg, \
        f"env_unavailable（#{i_env}，含「未安装」）必须排在 config_missing（#{i_cfg}，含「无法执行」）之前"


# --------------------------------------------------------------------------
# ⑩ 写点是行为：三条构造链在 DB 面各走一遭（静态门⑥只保证「经过 classifier」，
#    这里保证「定论腿落值、非定论腿恒 NULL、详情读得回来」）
# --------------------------------------------------------------------------

@pytest.fixture
def fake_bus():
    """settle_dead_run 只吃总线；总线故障时它返回 False（不判中断），断言 True 即红——
    不存在「总线坏了却假绿」这条路。teardown 换回新假服，不把假总线漏给后续用例
    （get_bus 在 _bus=None 时会按 settings 连真 Redis，测试进程永远不许碰它）。
    """
    import fakeredis
    import fakeredis.aioredis as fa

    from app.core.eventbus import init_bus

    init_bus(client=fa.FakeRedis(server=fakeredis.FakeServer(), decode_responses=True))
    yield
    init_bus(client=fa.FakeRedis(server=fakeredis.FakeServer(), decode_responses=True))


async def test_write_point_settle_dead_run_classifies_interrupted(session, fake_bus) -> None:
    """裁定③行为腿之一：settle_dead_run 与 status/error 同刻归因（services.py 写点 :156）。"""
    from app.modules.execution.services import LEASE_KEY_PREFIX, new_run, settle_dead_run

    pid = "d422wp-settle"
    dead = RunRecord(id="d422-dead", project_id=pid, subject_type="scenario",
                     subject_id="s1", subject_name="死掉的", trigger="manual",
                     status="running", lease_owner="worker-gone")
    queued = await new_run(session, project_id=pid, subject_type="scenario",
                           subject_id="s1", subject_name="排队的", env_id=None,
                           env_name=None, trigger="manual", created_by=None,
                           request_snapshot_grade=None)
    session.add(dead)
    await session.commit()
    # 租约键不在假服里 = 执行进程已死；总线在场但键缺失，正是 settle 的判定条件
    assert await _bus_exists(LEASE_KEY_PREFIX + dead.id) is False

    assert await settle_dead_run(session, dead) is True
    assert dead.status == "error" and dead.error == "执行进程中断"
    # 这一腿的定论句本身就是 interrupted 的信号——写死在定论点，不让分布端点猜
    assert dead.failure_kind == "interrupted"
    # 没被定论的行不许被顺手染上：queued 仍 queued、failure_kind 仍 NULL
    back = (await session.execute(
        select(RunRecord).where(RunRecord.id == queued.id))).scalar_one()
    assert back.status == "queued" and back.failure_kind is None


async def _bus_exists(key: str) -> bool:
    from app.core.eventbus import get_bus

    return await get_bus().exists_key(key)


def _res(**kw):
    """execution.core.RunResult 工厂（test_run_record_v2 同形状）：默认是一次成功执行。"""
    from app.modules.execution.core import RunResult

    base = dict(
        ok=True, status=200, headers={"content-type": "application/json"},
        body_text='{"code":"0"}', truncated=False, body_size=13, elapsed_ms=42,
        error=None, assertions=[{"name": "code", "passed": True}],
    )
    base.update(kw)
    return RunResult(**base)


async def _save(session, pid: str, u, result, *, sid: str):
    from app.modules.execution.services import save_run

    rec = await save_run(session, project_id=pid, subject_type="api_case",
                         subject_id=sid, subject_name="写点行为", env_id=None,
                         env_name=None, trigger="debug", result=result,
                         request_snapshot={}, created_by=u.id,
                         request_snapshot_grade="half")
    await session.commit()
    return rec


async def test_write_point_save_run_matrix_terminal_statuses(
        client, session, make_user) -> None:
    """裁定③行为腿之二：save_run 一个构造点、五种终态各一遭。

    钉的是「谁落值谁恒 NULL」：error/failed(有信号)/failed(仅断言信号) 落词表键；
    passed/fake_error 恒 NULL——门槛在 classifier 内部（①已测纯函数面），
    这里保证调用点没有「顺手给 passed 编一个类型」的旁路。
    """
    u, h = await make_user("d422r", admin=True)
    pid = await _proj(client, h, "D422写点行为")

    err = await _save(session, pid, u, _res(ok=False, status=None, headers={},
                                            body_text=None, error="ConnectError: [Errno 111]"),
                      sid="e1")
    assert err.status == "error" and err.failure_kind == "network_error"

    fail_msg = await _save(session, pid, u, _res(
        assertions=[{"type": "status_code", "name": "code", "passed": False,
                     "expected": "200", "actual": "500"}]),
        sid="f1")
    assert fail_msg.status == "failed" and fail_msg.failure_kind == "http_status"

    fail_assert = await _save(session, pid, u, _res(
        assertions=[{"type": "jsonpath", "passed": False, "expected": "0", "actual": "1"}]),
        sid="f2")
    assert fail_assert.status == "failed" and fail_assert.failure_kind == "assertion_failed"

    ok = await _save(session, pid, u, _res(), sid="p1")
    assert ok.status == "passed" and ok.failure_kind is None

    marked = await _save(session, pid, u, _res(
        assertions=[{"name": "code", "passed": False}],
        fake_error={"rule_names": ["已知抖动"], "rule_ids": ["r1"], "subjects": []}),
        sid="fe1")
    assert marked.status == "fake_error" and marked.failure_kind is None

    # 读面闭环：详情端点把列原样回显（RunOut 带 failure_kind），前端不用二次推断
    r = await client.get(BASE + f"/runs/{err.id}", params={"project_id": pid}, headers=h)
    assert r.status_code == 200 and r.json()["failure_kind"] == "network_error"
    r = await client.get(BASE + f"/runs/{ok.id}", params={"project_id": pid}, headers=h)
    assert r.json()["failure_kind"] is None


# --------------------------------------------------------------------------
# ⑪ 迁移 0092 的形状与纪律（裁定⑥）：链头 pin 已有 6 处，不重复；
#    这里钉「列可空 / 宽度与迁移同源 / 带索引 / 升级零回填」
# --------------------------------------------------------------------------

async def test_0092_column_shape_at_head_schema(session, sync_url) -> None:
    """head 之后的 testpilot_pytest 对 information_schema 验证迁移三要素。

    宽度不是抄来的：⑧ 的推导器同时喂「迁移声明」与「实际列」两路——
    列宽被手改（不写迁移）时，两路不再相等即红。
    """
    from sqlalchemy.engine import make_url

    from app.modules.execution.services import new_run

    width = _migration_column_width()
    schema = make_url(sync_url).database
    assert schema is not None and schema.startswith("testpilot_"), "DDL 只验测试库，别拿 dev 库当真身"
    row = (await session.execute(text(
        "SELECT IS_NULLABLE, DATA_TYPE, CHARACTER_MAXIMUM_LENGTH, COLUMN_DEFAULT "
        "FROM information_schema.columns "
        "WHERE TABLE_SCHEMA = :s AND TABLE_NAME = 'run_record' AND COLUMN_NAME = 'failure_kind'"
    ), {"s": schema})).one()
    nullable, data_type, char_len, default = row
    assert nullable == "YES", "存量行没有判定，列必须可空——NOT NULL 就是替历史编值"
    assert data_type == "varchar" and char_len == width, \
        f"实际列 varchar({char_len}) ≠ 迁移声明 String(length={width})"
    assert default is None, "没有 DEFAULT：不写就是不写，DEFAULT '' 会把「未判定」伪装成「判定为空」"

    idx = (await session.execute(text(
        "SELECT INDEX_NAME FROM information_schema.statistics "
        "WHERE TABLE_SCHEMA = :s AND TABLE_NAME = 'run_record' AND COLUMN_NAME = 'failure_kind'"
    ), {"s": schema})).all()
    assert idx, "failure_kind 没建索引——分布聚合就退化成项目全表扫"

    # 新写行的 NULL 语义在真列上成立（queued 出生不填 = NULL，不是空串）
    rec = await new_run(session, project_id="d422-0092", subject_type="scenario",
                        subject_id="s", subject_name="出生", env_id=None, env_name=None,
                        trigger="manual", created_by=None, request_snapshot_grade=None)
    await session.commit()
    val = (await session.execute(text(
        "SELECT failure_kind FROM run_record WHERE id = :i"), {"i": rec.id})).scalar_one()
    assert val is None


def test_0092_has_zero_backfill() -> None:
    """零回填是静态门：迁移 upgrade 里除 add_column/create_index 外一行 SQL 都不许有。

    回填 = 替历史编一个当时没做的判定（D368/D410 口径）；docstring 里
    「零回填」的承诺不能只靠人盯——有人补一条 UPDATE 这里即红。
    """
    import ast
    import re

    tree = ast.parse(MIG_0092.read_text(encoding="utf-8-sig"))
    fn = next(n for n in tree.body
              if isinstance(n, ast.FunctionDef) and n.name == "upgrade")
    # 只看 op.* 调用：sa.Column(...) 这类构造参数不算「回填动作」
    names = {c.func.attr for c in ast.walk(fn)
             if isinstance(c, ast.Call) and isinstance(c.func, ast.Attribute)
             and isinstance(c.func.value, ast.Name) and c.func.value.id == "op"}
    assert names == {"add_column", "create_index"}, \
        f"0092 upgrade 里出现了加列/建索引之外的 op 调用（回填嫌疑）：{sorted(names)}"
    # 列确实来自这条迁移：链头 pin 钉的是「head=0092」，这里钉「0092 造的是哪一列」
    src = MIG_0092.read_text(encoding="utf-8")
    assert re.search(r'add_column\(\s*"run_record",\s*sa\.Column\(\s*"failure_kind"', src, re.S), \
        "0092 加的不是 run_record.failure_kind——文件改名/换目标表，本门失去对象"


# --------------------------------------------------------------------------
# ⑫ 权限钥匙与注册表同源：403 卡的位 == 声明的位 == 授出去能转绿的位
# --------------------------------------------------------------------------

async def test_perm_bit_is_the_registry_declared_one_positive_control(
        client, session, make_user) -> None:
    """§D422 裁定④的钥匙腿：权限位从 REGISTRY 声明处读，不抄字符串。

    ⑤ 证了「没这枚位就 403」，这条补阳性对照——给一位普通成员只授
    REGISTRY 声明的那枚位，两个端点同时转绿。若有人改了注册表的 perm 而
    忘改角色配置（或反之），授位转绿这条腿会红，403 那条腿会指出卡在哪。
    """
    from app.core.registry import REGISTRY
    from app.modules.iam.models import RoleTemplate

    spec_dist = REGISTRY.get("run_failure_distribution")
    spec_flaky = REGISTRY.get("run_flaky")
    assert spec_dist is not None and spec_flaky is not None, "工具改名/注销——钥匙定位器失效"
    perm_dist = spec_dist.perm
    perm_flaky = spec_flaky.perm
    assert perm_dist == perm_flaky, "两端点同域同读，声明不一致就是鉴权口径分裂"

    boss, h = await make_user("d422s", admin=True)
    pid = await _proj(client, h, "D422钥匙")
    rid = await _run(session, pid, "锚", status="failed", failure_kind="timeout")

    role = RoleTemplate(code="D422_GRANT_RUN", name="看得见运行",
                        perms=[perm_dist], builtin=False)
    session.add(role)
    await session.commit()
    # 角色行存的正是注册表那枚位（对照物从库里读回来，不从测试回灌）
    got = (await session.execute(
        select(RoleTemplate).where(RoleTemplate.code == "D422_GRANT_RUN"))).scalar_one()
    assert got.perms == [perm_dist]

    member, hm = await make_user("d422t")
    put = await client.put(f"{BASE}/projects/{pid}/members/{member.id}",
                           json={"role_code": "D422_GRANT_RUN"}, headers=h)
    assert put.status_code == 200, put.text

    body = await _dist(client, hm, pid)
    assert body["total"] == 1 and _counts(body)["timeout"] == 1
    code, flaky = await _flaky(client, hm, pid, rid)
    assert code == 200 and flaky["run_id"] == rid


# --------------------------------------------------------------------------
# ⑬ 详情投影同源：报告详情必须回显归因列（D425 报告页归因段的数据源）
# --------------------------------------------------------------------------

async def test_report_get_echoes_failure_kind(client, session, make_user) -> None:
    """§D425 §2 的数据面：报告页 Pilot 草稿的「失败类型」段读的是详情列。

    列表端点（RunOut）从落地那天就带这一列并有腿钉着（⑩ 末尾），详情端点是后来补的
    （ReportGetOut 原本缺这字段）。缺的后果不是报错而是**静默降级**：前端传 undefined
    → buildRunPilotDraft 走「未分类」话术，同一个 run 在运行列表里写「超时」、
    在报告页写「未分类」＝同一字段两套口径，而且没有任何一处会红。
    所以这腿同时钉两侧：有值的必须逐字回显，NULL 的必须回 null（不是漏键）。
    """
    _, h = await make_user("d422u", admin=True)
    pid = await _proj(client, h, "D422详情投影")
    # 词表内具名值：详情与列表必须给同一个字符串（同源 = 同一列，不是两处各自推）
    named = await _run(session, pid, "有归因的报告", status="failed", failure_kind="timeout")
    # 存量形状：终态 + NULL。键必须在场且为 null——Pydantic 默认会省略 None 字段吗？
    # 不会（无 exclude_none），但**字段没声明**就会静默消失，正是本卡踩过的形状。
    null_row = await _run(session, pid, "未判定的存量报告", status="failed")

    d = await client.get(BASE + f"/reports/{named}", params={"project_id": pid}, headers=h)
    assert d.status_code == 200, d.text
    assert d.json()["failure_kind"] == "timeout"
    # 与列表端点逐字对表（对照物从另一个端点读，不从测试回灌字面量）
    r = await client.get(BASE + f"/runs/{named}", params={"project_id": pid}, headers=h)
    assert r.json()["failure_kind"] == d.json()["failure_kind"]

    dn = await client.get(BASE + f"/reports/{null_row}", params={"project_id": pid}, headers=h)
    assert dn.status_code == 200, dn.text
    body = dn.json()
    assert "failure_kind" in body, "详情投影漏了这个键：前端会把「列没投影」演成「未分类」"
    assert body["failure_kind"] is None
