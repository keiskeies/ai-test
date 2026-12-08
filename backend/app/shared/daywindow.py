"""跨模块共用的「上海日历日」算术（展示日历的唯一一把尺）。

放 app/shared 的理由与 utcnow.py 同源：契约 1 的 independence 清单是**模块间的**独立性，
它不禁止领域模块读 workbench——但读 `workbench.services` 会把那个组合模块的整张依赖网
（ui_test / scenario / adb_test 的 models，follow_queries → defect，todo_queries →
testplan / functional / review）一并拖进调用方。`api_test.home_services` 只要一行
`window_start_utc` 就同时"依赖"了 7 个领域模块，契约 1 当场红 7 条。**要共享的是算术，
不是组合模块**，所以算术搬到这里，组合模块自己也从这里读。

顺带把两个原先带下划线的名字改成公开：它们早就被 analysis 跨模块 import，
「私有」只是个说谎的前缀。

口径本身（三条，都会被当成事实读）：
- **日历是 Asia/Shanghai 的，不是 UTC 的**（蓝图 §3.4-6）。近 N 天 = 上海日历的
  「今天 −(N−1)」00:00 起算。先换到上海、再归零、再回 UTC；顺序反了（UTC 先归零）
  就把东八区 00:00~08:00 那 8 小时的运行划给前一天——R68 的坑。
- **库里的 datetime 是 naive UTC**（`app/core/db.py:UtcDateTime` 写时 astimezone(UTC)
  再剥 tzinfo），所以比较前一律先 `utc_naive()` 归一：aware UTC 与 naive UTC 混比会抛。
- **naive 入参按 UTC 解读**，不按系统时区。`naive.astimezone()` 会按**系统时区**解释裸值，
  开发机（+8）与服务器（UTC）跑出两个结果——这是 R68 的变种，所以口径钉在函数里而不是
  每个调用方注释一遍。

audit / schedule / platform_ops 各有一份自己的 `DISPLAY_TZ`（同值不同源，注释写明不 import
composition 层是刻意的）。本模块是第四处同值常量，但它们重复的只是常量；本模块装的是
**算术**，而抄算术的代价与抄常量不是一回事——`platform_ops.dashboard_services._today_start_utc`
就是 `window_start_utc(days=1)` 的逐行抄本，它注释里"抄三行比牵一条跨模块依赖线便宜"的理由
在本模块出现后已经不成立（shared 是领域模块允许正向依赖的位置）。那是已知的下一处收敛点。
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta, tzinfo
from zoneinfo import ZoneInfo

DISPLAY_TZ: tzinfo = ZoneInfo("Asia/Shanghai")

# 默认窗口天数。依据是蓝图 §11.5.2 一期口径（工作台/追踪页的「近 7 天」是同一个承诺），
# 不是演示用的凑数：**改这个数等于改产品对用户的口径**，各处 window.days 的回执要同步。
DEFAULT_WINDOW_DAYS = 7


def utc_naive(dt: datetime) -> datetime:
    """列值归一：aware UTC 折成 naive UTC，本来就是 naive 的原样放行。"""
    return dt.astimezone(UTC).replace(tzinfo=None) if dt.tzinfo is not None else dt


def window_start_utc(now_utc: datetime, days: int = DEFAULT_WINDOW_DAYS) -> datetime:
    """近 N 天窗口起点（含今天）：上海日历的 (今天−(N−1)) 日 00:00 → naive UTC。"""
    if now_utc.tzinfo is None:
        now_utc = now_utc.replace(tzinfo=UTC)
    today_local = now_utc.astimezone(DISPLAY_TZ).date()
    start_local = datetime.combine(today_local - timedelta(days=days - 1),
                                   datetime.min.time(), tzinfo=DISPLAY_TZ)
    return start_local.astimezone(UTC).replace(tzinfo=None)


def day_local(dt_utc_naive: datetime) -> str:
    """naive UTC 时刻 → 上海日历日字符串（分桶唯一入口，测试钉边界）。"""
    return dt_utc_naive.replace(tzinfo=UTC).astimezone(DISPLAY_TZ).strftime("%Y-%m-%d")
