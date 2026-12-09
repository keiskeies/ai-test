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


def window_until_naive(now_utc: datetime) -> datetime:
    """「截至此刻」窗口的上界（naive UTC，秒精度），所有 `time_field <= 此刻` 谓词的唯一出处。

    为什么不能直接拿 `utc_naive(now)` 当上界：created_at 那批列是 DATETIME(**0**)，MySQL
    写入把微秒**四舍五入**（information_schema 实测 precision=0；探针复现：`…:00.600`
    落成 `…:01`；先例勘误见 test_d183_plan_links.py 的 `_backdate`）。于是「这一秒的后半
    秒」写进去的行会落在**下一秒**——比此刻更大。带着微秒的上界就把这些刚创建的资产判成
    「未来的」，报表静默漏数（实测症状：报表构建器 seed 一条 run 后取数 rows 直接为空，
    单跑偶发、整文件连跑必红）。

    口径推导（+1s 是算出来的，不是凑的）：查询能看到的行都在 SELECT 前提交，其落库值
    = 四舍五入(创建时刻) ≤ 此刻 + 0.5s；上界必须落在列的秒刻度上，能盖住此刻+0.5s 的最小
    秒刻度就是 floor(此刻)+1s。多出的不足一秒只可能吞进「同一瞬间并发落库」的行——那本来
    就该算进"截至此刻"；刻意倒拨到 +1s 之后的行（测试里造未来数据）照旧被挡。
    """
    return utc_naive(now_utc).replace(microsecond=0) + timedelta(seconds=1)
