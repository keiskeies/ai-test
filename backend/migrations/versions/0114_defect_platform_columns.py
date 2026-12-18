"""0114：defect 表加第三方缺陷平台三列（缺口⑧，设计 §4.4）。

## 为什么现在建这三列

defect/models.py 的 Defect docstring 早就点名：`platform` / `platform_bug_id` 不做第三方
同步就没人写（§一），所以 D187 步 1 有意不建。缺口⑧（第三方缺陷平台集成）把同步
接上线后，这三列有了明确的写入方与读取方：

- platform：同步时写入（defect_platform_sync 落 defect.platform），读取方 = 列表/详情的
  「来源平台」列与「按平台筛选」。空 = 本地缺陷（未同步）。
- external_key：平台侧缺陷单号（Jira 的 issue key / Tapd 的 issue id），同步时写入，
  读取方 = 详情回链平台 + 再次同步时按它定位本地行（幂等键）。
- platform_status：平台侧状态原样落库（本仓工作流状态与平台状态是两个轴，不互改），
  读取方 = 详情「平台状态」列 + sync 冲突提示。

于是 test_no_columns_without_a_writer 里「platform 不建」那条豁免随之失效——本迁移
与 D187 门同步更新（豁免清单移除 platform，models docstring 同步改写）。

## 类型选型

- platform：String(32) 可空。词表 = 适配器注册表键（jira/tapd/zentao/azure_devops），
  32 足够（最长 azure_devops=13）；不加索引——唯一读路径是「拿到行看来源」，全仓零反查
  （判法同 defect 的 source 列，它也没索引）。
- external_key：String(128) 可空。Jira key 最长 ~20、Tapd id 是数字串，128 是保守上限；
  不加唯一键——同一平台单号在不同项目可重复出现（跨项目引用同一外部单是真实场景），
  且外部系统改号时唯一键会卡同步。幂等靠应用层 (platform, external_key) 查询。
- platform_status：String(64) 可空。平台状态词表各异（MS 取证：Tapd 状态是自由文本），
  64 保守上限；不校验词表（那是平台的事，本仓只落库）。

## 零回填

纯加列，零 UPDATE。存量缺陷三列全 NULL = 「本地缺陷，未同步」，与加列前的事实一致。

## downgrade

逆序 drop 三列。同步信息是叠加在缺陷上的外部身份，drop 后 defect 回到加列前形状，
缺陷本体一行不动。
"""
import sqlalchemy as sa
from alembic import op

revision: str = "0114"
down_revision: str | None = "0113"


def upgrade() -> None:
    op.add_column("defect", sa.Column("platform", sa.String(length=32), nullable=True))
    op.add_column("defect", sa.Column("external_key", sa.String(length=128), nullable=True))
    op.add_column("defect", sa.Column("platform_status", sa.String(length=64), nullable=True))


def downgrade() -> None:
    op.drop_column("defect", "platform_status")
    op.drop_column("defect", "external_key")
    op.drop_column("defect", "platform")

