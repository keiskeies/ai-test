"""workbench composition 包。

D39（§6.8 用量统计）：`model_usage` 的 @service 注册挂在这里——同包的
`workbench.services` 已在 main.py 的 _SERVICE_MODULES 在册，import 子模块必然先执行
本文件，注册即随之发生（importlib 幂等：mainline 日后把
"app.modules.workbench.model_usage" 正式补进 _SERVICE_MODULES 也不会二次注册）。
main.py 在并发期归主线独占，本行就是为绕开那次冲突而留的同效钩子。
"""
# D324（工作台面板清单）：第二个 @service 端点，同一个 import 副作用钩子。缺了这一行，
# panels 的 `/workbench-panels` 路由就不会被 build_router 投影出来——测试只会看到 404，
# 与上述 model_usage 同一症状。main.py 追加 _SERVICE_MODULES 属并发期的改写，这里不碰。
from app.modules.workbench import model_usage as model_usage  # noqa: F401  (@service 注册副作用)
from app.modules.workbench import panels as panels  # noqa: F401  (@service 注册副作用)
