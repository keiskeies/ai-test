"""0073：订阅接收人词表 HANDLE_USER → PROCESSOR（D329 / 审计 §4-① B7）。

只改一个词。原裁定（审计 §4-①）说「换成 v2.10 五元含 MAINTAINER」，读消费方之后收窄，
取证与理由记在台账 §119.1，这里只留结论：`EXECUTOR` 的 UI 落点只有测试计划
（`TestPlanTaskNotification.vue:356,387`）、`MAINTAINER` 只有用例评审
（`TestReviewNotification.vue:188`），我们的订阅对象只有缺陷/功能用例/计划三类，
补进来就是「画得出来、解不出人」的死选项。`OPERATOR`（本次操作人）保留：v2.10 把操作人
只写进正文模板 `${operator}创建了xxx`（`TestCaseNotification.vue:57`），从不作为收件人选项，
所以这是有意分歧而不是漏抄。

为什么要动数据而不是只改代码：`subscription_hooks._resolve` 对认不出的 token 走
`else: _add(tok)`（`:197-198`）——把它当**用户 id**。所以代码改了、库里的旧值没改的话，
每行旧订阅都多出一个不存在的人，成员过滤（`:202-209`）把它落进 `skipped_not_member`，
后果是**静默少发**：界面显示订了，通知一条不到。这是最难查的一种坏法。

为什么逐行 json 改写而不是 `REPLACE(receivers, ...)`：带引号的模式在 MySQL 规范化后的
JSON 文本上确实能精确命中（元素内部的引号会转义成 `\\"`，不会被裸 `"HANDLE_USER"` 匹配到），
但那条式子正确与否取决于「驱动回读的是文本还是已解析值」这个我控制不了的细节；
逐行解析改写把语义写在明处（比的是 token 相等），且 downgrade 能原样反向换回。

这条 down 与 0021 同法在临时库真跑 upgrade → downgrade -1 → upgrade
（`scripts/check_migration_down.py 0073`）。⚠ 它是纯 DML：整库快照差集看不见它动了什么值，
所以它的真断言在 `tests/test_d329_inbox.py` 里（旧值 rewrite 完 `_resolve` 解得出人）。
demo 库禁跑（禁令）。

Revision ID: 0073
"""
from __future__ import annotations

import json
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0073"
down_revision: str | None = "0072"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_OLD = "HANDLE_USER"
_NEW = "PROCESSOR"
# 只在这三类的 receivers 里出现（models.RECEIVER_PLACEHOLDERS），所以整表按值替换即可，
# 不需要按 object_type 分支：值本身已经足够唯一。
_SQL_READ = sa.text("SELECT id, receivers FROM notify_subscription")
_SQL_WRITE = sa.text("UPDATE notify_subscription SET receivers = :v WHERE id = :i")


def _rewrite(bind, src: str, dst: str) -> int:
    """把 receivers 数组里等于 src 的元素换成 dst，返回改动的行数。

    驱动回读形状不保证（pymysql 对 JSON 列通常给 str，测试库可能给 list）：两种都吃，
    解析不了就跳过——**不猜**。真出现解析不了的值，测试那条「旧值必须解得出人」会红，
    而不是这里静默写回一个空数组。
    """
    changed = 0
    for rid, raw in bind.execute(_SQL_READ).fetchall():
        val = raw
        if isinstance(val, (bytes, bytearray)):
            val = val.decode("utf-8")
        if isinstance(val, str):
            try:
                val = json.loads(val)
            except ValueError:
                continue
        if not isinstance(val, list) or src not in val:
            continue
        out = [dst if tok == src else tok for tok in val]
        bind.execute(_SQL_WRITE, {"v": json.dumps(out, ensure_ascii=False), "i": rid})
        changed += 1
    return changed


def upgrade() -> None:
    _rewrite(op.get_bind(), _OLD, _NEW)


def downgrade() -> None:
    _rewrite(op.get_bind(), _NEW, _OLD)
