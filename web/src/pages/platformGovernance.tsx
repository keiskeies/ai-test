// 平台治理（2026-12-10 业主：「这个页面可以做成内部 tabbar」→「可以做成左侧 tab」）。
//
// 左侧竖排 tab + 右侧内容。**切 tab 不动路由**（业主：「内部 tab 切换为何会影响路由
// 地址」）：这是页面内的状态，地址栏与浏览器前进后退都不该变。各页原有的独立路由
// （/models、/audit-logs …）仍然保留，用于从外部深链直接进入某一页。
//
// 为什么不是抽屉：模型配置有表单、资源池有表格、审计日志是长列表；抽屉宽度封顶，
// 表格一挤就要横向滚，弹窗还会在抽屉里再套一层。左侧 tab 让每页保持整页宽度。
//
// 为什么左侧而不是顶部：11 个中文标题横排要 700px 以上，会把内容挤窄；竖排还能写
// 一行说明，和侧栏「一级模块」的读法一致。
//
// 不做 keep-alive：配置页每次切进来重取一次数据，比让 11 个页面常驻（各自挂轮询、
// 各自占内存）干净。这里的数据本来也不像列表页那样有"填了一半的表单"要保。
import { useState } from "react";
import { Select } from "antd";
import { PageHead } from "../layout/ProjectGate";
import { PLATFORM_ENTRIES } from "../settings/platformEntries";

export default function PlatformGovernancePage() {
  const [activeKey, setActiveKey] = useState(PLATFORM_ENTRIES[0].key);
  const active = PLATFORM_ENTRIES.find((e) => e.key === activeKey) ?? PLATFORM_ENTRIES[0];

  return (
    <div data-testid="page-platform-governance" className="tp-fill-stack">
      <PageHead title="平台治理"
        desc="平台级配置与治理：模型、集成、资源池、插件、MCP / Skills、通知、系统参数、审计与仪表盘。" />
      <div className="tp-card tp-platform-card">
      <div className="tp-platform-split">
        {/* 窄屏（<900）下拉兜底：11 项竖排会吃掉内容宽度 */}
        <Select className="tp-platform-tabs-select" value={active.key}
          options={PLATFORM_ENTRIES.map((e) => ({ value: e.key, label: e.title }))}
          onChange={setActiveKey} />
        <nav className="tp-platform-tabs" role="tablist" aria-label="平台治理分区">
          {PLATFORM_ENTRIES.map((e) => {
            const Icon = e.icon;
            return (
              <button key={e.key} type="button" role="tab" className="tp-platform-tab"
                data-testid={`platform-tab-${e.key}`}
                aria-selected={e.key === active.key}
                onClick={() => setActiveKey(e.key)}>
                <Icon size={16} strokeWidth={1.9} aria-hidden className="tp-platform-tab-icon" />
                <span className="tp-platform-tab-text">
                  <span className="tp-platform-tab-title">{e.title}</span>
                  <span className="tp-platform-tab-desc">{e.desc}</span>
                </span>
              </button>
            );
          })}
        </nav>
        <div className="tp-platform-body" role="tabpanel" data-testid="platform-panel">
          {active.node}
        </div>
      </div>
      </div>
    </div>
  );
}