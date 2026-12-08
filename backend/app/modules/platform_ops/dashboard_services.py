"""系统仪表盘 @service（G3 / 计划 §2.2「系统仪表盘：用户/工作空间/项目计数」）。

口径纪律（全部指标从本文件的 `_datasets()` 一个出处出，前端不重算）：

- **计数谓词写在这里一次**：用户 = `app_user` 全量（表上没有软删列，禁用位是
  `status='disabled'`，单独一列透出而不是从总数里悄悄减掉）；组织/工作空间同表口径
  （无软删列）；项目只数活行 `deleted_at IS NULL`——软删项目还在表里，混进总数就是
  把删掉的东西算成资产。
- **执行数按 Shanghai 日历日**，不是 UTC 日：与 workbench 同一条口径
  （先换 Shanghai 日历、再归零、再回 UTC naive；顺序反了会把东八区 00:00~08:00
  的运行划到前一天）。排序/窗口键用 COALESCE(started_at, created_at)——1A 老行与
  还没起跑的行 started_at 为 NULL，按 created_at 兜底，与 workbench 同法。
- **取不到就是 None，不是 0**：0 是「查过了，确实没有」；None 是「这次没查到」，
  前端拿 None 渲染「未加载」说明条，拿 0 渲染零位——两者不许互相冒充。
  本服务在活请求里查得到就是数字；None 留给未来数据源缺位的字段，不预先编值。
- 跨域读全部走**表名 SQL**（`text()`），与 notify 订阅校验、workbench 统计同法：
  platform_ops 今天对 iam/execution/notify 零 import，import-linter 契约一也不含
  platform_ops——但表名 SQL 让这条新读面保持零新增依赖，读的是迁移里的真实表名。
"""
from __future__ import annotations

from datetime import UTC, datetime, tzinfo
from zoneinfo import ZoneInfo

from pydantic import BaseModel
from sqlalchemy import text

from app.core.service import service
from app.shared.utcnow import utc_now_iso

# 与 shared/daywindow.DISPLAY_TZ 同值：展示日历固定东八区，跟服务器系统时区无关。
DISPLAY_TZ: tzinfo = ZoneInfo("Asia/Shanghai")


def _today_start_utc(now_utc: datetime) -> datetime:
    """今天（Asia/Shanghai 日历日 00:00）→ UTC naive。

    与 `shared/daywindow.window_start_utc(days=1)` 同一步序（换日历→归零→回 UTC），
    是本函数的一份抄本。抄它的历史理由（"workbench 不在 platform_ops 允许依赖的位置"）
    在日历算术搬进 shared 后已不成立——shared 正是领域模块允许正向依赖的位置。
    留抄本只为不在这发无关改动里动一个没坏的东西；收敛成一行 import 是下一处的活，
    shared/daywindow 的文件头记着这笔。
    """
    if now_utc.tzinfo is None:
        now_utc = now_utc.replace(tzinfo=UTC)
    today_local = now_utc.astimezone(DISPLAY_TZ).date()
    start_local = datetime.combine(today_local, datetime.min.time(), tzinfo=DISPLAY_TZ)
    return start_local.astimezone(UTC).replace(tzinfo=None)


class DashboardIn(BaseModel):
    pass


class DashboardOut(BaseModel):
    # —— 计数位：None = 本次没查到（前端渲染「未加载」），数字 = 查过了 ——
    users: int | None = None
    users_disabled: int | None = None
    orgs: int | None = None
    workspaces: int | None = None
    projects: int | None = None
    projects_archived: int | None = None
    runs_today: int | None = None
    runs_today_failed: int | None = None
    notify_sent_today: int | None = None
    # 渠道健康：只统计**有发送历史**（last_send 非空）的渠道，从未测过的渠道
    # 不算成功也不算失败——把「没发过」混进失败率是编数字。
    channels: int | None = None
    channels_last_send_ok: int | None = None
    channels_last_send_failed: int | None = None
    # 口径自述：让读数的人不用翻代码就知道「今日」是哪个时区的今日。
    day_timezone: str = "Asia/Shanghai"
    generated_at: str = ""


async def _count(db, sql: str) -> int:
    return int((await db.execute(text(sql))).scalar_one())


async def _datasets(db) -> dict:
    """全部指标的唯一点：每条 SQL 一个谓词，读出的都是迁移里的真实表名。"""
    today_start = _today_start_utc(datetime.now(UTC))
    # 绑定参数传窗口起点，不做字符串拼接日期。
    # 排序/窗口键 COALESCE(started_at, created_at)：NULL started_at（1A 老行、
    # 未起跑行）按出生时间兜底，与 workbench 同法。
    run_window = "COALESCE(started_at, created_at) >= :today_start"
    runs_today = int((await db.execute(
        text(f"SELECT COUNT(*) FROM run_record WHERE {run_window}"),  # noqa: S608 — 常量拼接，无用户输入
        {"today_start": today_start},
    )).scalar_one())
    runs_today_failed = int((await db.execute(
        text(f"SELECT COUNT(*) FROM run_record WHERE {run_window} AND status IN ('failed','error')"),
        {"today_start": today_start},
    )).scalar_one())
    sent_today = int((await db.execute(
        text("SELECT COUNT(*) FROM notify_inbox WHERE created_at >= :today_start"),
        {"today_start": today_start},
    )).scalar_one())
    # last_send 是 JSON 列，ok 位的分布按行取回后在 Python 侧数：渠道是平台级小表
    # （量级 = 平台管理员手配的通道数），SQL 里对 JSON 做布尔聚合在 MySQL/SQLite
    # 两边写法不同，为一个小表写两套方言不值。
    last_sends = (await db.execute(text("SELECT last_send FROM notify_channel"))).scalars().all()
    ok = sum(1 for ls in last_sends if isinstance(ls, dict) and ls.get("ok") is True)
    bad = sum(1 for ls in last_sends if isinstance(ls, dict) and ls.get("ok") is False)
    return {
        "users": await _count(db, "SELECT COUNT(*) FROM app_user"),
        "users_disabled": await _count(db, "SELECT COUNT(*) FROM app_user WHERE status = 'disabled'"),
        "orgs": await _count(db, "SELECT COUNT(*) FROM org"),
        "workspaces": await _count(db, "SELECT COUNT(*) FROM workspace"),
        # 活项目：软删（deleted_at 非空）不进总数。
        "projects": await _count(db, "SELECT COUNT(*) FROM project WHERE deleted_at IS NULL"),
        "projects_archived": await _count(
            db, "SELECT COUNT(*) FROM project WHERE deleted_at IS NULL AND archived = 1"),
        "runs_today": runs_today,
        "runs_today_failed": runs_today_failed,
        "notify_sent_today": sent_today,
        "channels": len(last_sends),
        "channels_last_send_ok": ok,
        "channels_last_send_failed": bad,
    }


@service(
    perm="system:info:read", effect="read", name="system_dashboard",
    description="系统仪表盘：用户/组织/工作空间/项目计数 + 今日执行 + 今日通知发出量（平台级，只读）",
    http={"method": "GET", "path": "/system/dashboard", "tags": ["platform_ops"]},
    tool=False,
)
async def system_dashboard(payload: DashboardIn, ctx) -> DashboardOut:
    ctx.require("system:info:read")
    assert ctx.db is not None
    data = await _datasets(ctx.db)
    return DashboardOut(**data, generated_at=utc_now_iso())
