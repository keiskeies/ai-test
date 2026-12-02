"""0067：把「供应商化」之前登记的模型归集到供应商卡片里。

0066 加了 provider 层，但老数据（每行自带 base_url + 密钥）在界面上会凭空消失——
它们没有 provider_id，新的模型配置页是按供应商渲染的。这里按 base_url 分组补一个供应商：
网关地址相同的就是同一家，密钥直接搬那一行已经加密过的密文（不解密、不重加密）。

只处理 provider_id 为空的行；已经是供应商名下的不动。名字取主机名（fake:// 走「演示网关」），
撞名再拼序号——provider.name 上有唯一约束，撞了会整条迁移失败。

Revision ID: 0067
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0067"
down_revision: str | None = "0066"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _host(base_url: str) -> str:
    b = (base_url or "").strip()
    if not b:
        return "未分组"
    if b.startswith("fake://"):
        return "演示网关"
    rest = b.split("://", 1)[-1]
    host = rest.split("/", 1)[0]
    return host or "未分组"


def upgrade() -> None:
    conn = op.get_bind()
    rows = conn.execute(sa.text(
        "SELECT id, base_url, api_key_enc, protocol FROM model_config "
        "WHERE provider_id IS NULL ORDER BY base_url, id"
    )).fetchall()
    if not rows:
        return

    groups: dict[str, list] = {}
    for r in rows:
        groups.setdefault(r.base_url or "", []).append(r)

    used: set[str] = set(conn.execute(sa.text("SELECT name FROM model_provider")).scalars().all())
    for base, items in groups.items():
        label = _host(base)
        name, n = label, 2
        while name in used:
            name = label + " (" + str(n) + ")"
            n += 1
        used.add(name)
        pid = str(uuid.uuid4())
        protocol = "anthropic" if (items[0].protocol or "") == "ANTHROPIC" else "openai_chat"
        conn.execute(sa.text(
            "INSERT INTO model_provider (id, name, provider_type, api_base, api_key_enc, protocol, "
            "retry_policy, enabled, sort_order, created_at, updated_at) "
            "VALUES (:id, :name, 'custom', :base, :key, :proto, 'default', 1, 0, NOW(), NOW())"
        ), {"id": pid, "name": name, "base": base, "key": items[0].api_key_enc, "proto": protocol})
        conn.execute(sa.text(
            "UPDATE model_config SET provider_id = :pid WHERE base_url = :base AND provider_id IS NULL"
        ), {"pid": pid, "base": base})


def downgrade() -> None:
    conn = op.get_bind()
    conn.execute(sa.text("UPDATE model_config SET provider_id = NULL"))
    conn.execute(sa.text("DELETE FROM model_provider"))
