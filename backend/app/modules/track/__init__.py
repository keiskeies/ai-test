"""测试管理首页统计（D388 / MS TrackController 只读投影面，§210.58）。

composition 层（与 analysis/workbench 同族）：三条只读 GET slice 正向读 defect /
testplan 领域模型，失败判定复用 testplan 步 3 那把尺（FAILING_STATUSES /
PERF_FAILING_STATUSES），词表不抄第三份（B4）。`@service` 注册走 main.py 的
_SERVICE_MODULES（importlib.import_module "app.modules.track.services"），本包只留
docstring。缺内容权限位逐段降级为空 + 点名（200 不 403），一块卡不拖垮整页。

诚实条款（§210.58.3 假缺口四条）：不画「每计划 bug 数」（defect_case_link 无
plan_id）、不画 failureTimes（无失败累计列）、内部 6 类 subject_type 只显 MS 那 4 类
（其余 2 类进 undisplayed 如实回显）、this_week 走项目全域（不带 created_by 过滤）。
"""
