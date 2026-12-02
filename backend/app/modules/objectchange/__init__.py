"""对象变更时间线读面（D344 / 审计 A12 + B14，台账 §141）。

按对象取「谁在什么时候把什么从 A 改成 B」的 append-only 流水（表 `object_change`
住 shared，写腿由各域 handler 调 `record_change` 落）。本模块只是**读面**：
一条 `dynamic_perm` 端点，权限位随 object_type 在执行时定（缺陷 `defect:defect:read`、
环境 `env:config:read`），项目成员能看、跨项目挡住，**不碰 `system:audit:read`**
（审计表是 D23 身份硬门，是业主核查 Pilot 的镜子，不是给项目成员看的对象历史）。
"""
