// D901 步骤展开区的高级设置（对齐 MS 场景步骤「高级设置」四页签 + 「追加页面」复选框）。
// 诚实边界：后端 execution/ui_core.py 今天只消费命令字段（id/type/input/element_id/
// inline_locator/timeout_ms/save_var/optional/enabled/wait_state/extract_type…），
// 没有 per-step 的前置/后置操作、截图配置、追加页面字段。表单能写出的东西必须被执行核
// 读到——所以这里只摆四页签与说明，给 disabled 的「追加页面」并写明原因，不放可以填了
// 不生效的假控件。错误处理有真实等价物（optional「失败继续」），文案里点出来不重复造。
import { Checkbox, Tabs, Tooltip, Typography } from "antd";

const ADV_TABS: { key: string; label: string; text: string }[] = [
  { key: "pre", label: "前置操作",
    text: "前置操作（脚本 / 等待 / 断言 / 数据提取 / 截图）：当前执行核尚未接入，写入不会被执行，因此不提供可写控件。" },
  { key: "post", label: "后置操作",
    text: "后置操作（脚本 / 等待 / 数据提取 / 截图）：当前执行核尚未接入，写入不会被执行，因此不提供可写控件。" },
  { key: "err", label: "错误处理",
    text: "错误处理：没有独立的步骤级策略字段；等价的「忽略异常并继续执行」由上方参数区的「失败继续」开关承载（optional），默认失败即停。" },
  { key: "misc", label: "其他设置",
    text: "其他设置（截图配置）：只有用例级的「性能模式」与显式 screenshot 命令控制截图，没有单步截图配置字段。" },
];

export default function StepAdvanced({ type }: { type: string }) {
  return (
    <div data-testid="ui-case-adv" style={{ marginTop: 8, borderTop: "1px solid var(--tp-split)", paddingTop: 6 }}>
      <Typography.Text strong className="tp-text-sm">高级设置</Typography.Text>
      {type === "open" && (
        <Tooltip title="追加页面：当前执行核每条用例只开一个 page（switch_window 可在已有窗口间切换），打开 URL 时另开新页尚未接入。">
          <span style={{ display: "inline-block", marginLeft: 12 }}>
            <Checkbox disabled data-testid="ui-case-adv-append-page">追加页面</Checkbox>
          </span>
        </Tooltip>
      )}
      <Tabs size="small" data-testid="ui-case-adv-tabs" items={ADV_TABS.map((t) => ({
        key: t.key, label: t.label,
        children: (
          <Typography.Text type="secondary" className="tp-text-xs" data-testid={"ui-case-adv-" + t.key}>
            {t.text}
          </Typography.Text>
        ),
      }))} />
    </div>
  );
}
