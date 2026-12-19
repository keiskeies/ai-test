// §11.4.12 展开区的参数表单（1C T16）：按命令 type 动态切字段。
// 字段口径 = 后端 execution/ui_core.py 真消费的字段（§7.2 协议里没有的字段一律不进表单
// ——表单能写出的东西必须被执行核读到）。共用件：ElementPicker（§11.4.13）与
// PairTable（api/RequestEditor 复用，不重写键值表）。
// 定位器互斥在这里做实：Segmented 二选一，切一侧清另一侧，**给不出两个都给**；
// 后端 both_locators 只是老数据防线。BLOCKED_1C 分支（disabled + 写明「要到哪个批次开放」）
// 是回滚保险：G05 起该表为空，五种曾拦的命令全部可选，但将来某条真要回炉时，
// 「看得见但选不了 + 说明原因」这段口径已经写好，不必现编一句「暂不支持」。
// PairTable 复用：计划点名「需要键值行的地方（如 js 的参数）复用 PairTable」，但 T7-T10
// 落地的执行核里 **没有任何命令消费键值参数**（js 只 evaluate(input) 整段表达式），
// 放一个写了也不生效的键值表就是假控件（§13 纪律 1）——本表单不放，差异记录上报。
import { Input, InputNumber, Segmented, Select, Space, Switch, Tooltip, Typography } from "antd";
import ElementPicker from "./ElementPicker";
import {
  BLOCKED_1C, COMMAND_TYPES, ELEMENT_TYPES, EXTRACT_LOCATOR_TYPES, EXTRACT_TYPES,
  INPUT_REQUIRED, LABELS, LOCATOR_REQUIRED, MAX_LOOP_COUNT, WAIT_STATES,
  type UiCommand,
} from "./commands";

const TYPE_OPTIONS = COMMAND_TYPES.map((t) => ({
  value: t,
  disabled: Boolean(BLOCKED_1C[t]),
  // 24 种的下拉靠搜索定位比滚动找快；label 可能是 JSX（disabled 项带 Tooltip），
  // 所以过滤走 searchText，不赌 optionFilterProp 量 JSX 的能力
  searchText: LABELS[t] + " " + t,
  label: BLOCKED_1C[t]
    // disabled 的选项必须说清为什么（计划：不给「选得到、存不了」的选项；这里是
    // 「看得见但选不了」分支，文案与 validateCommands 的 command_not_available 同口径）
    ? <Tooltip title={t + " 命令要到 " + BLOCKED_1C[t] + " 批次才开放（R101：文件选择/下载监听/"
        + "frame 与窗口句柄/原生弹窗各需独立机制，半做等于做假）"}>
        <span>{LABELS[t]}（要到 {BLOCKED_1C[t]} 批次才开放）</span>
      </Tooltip>
    : LABELS[t],
}));

const LOC_TYPE_OPTIONS = ELEMENT_TYPES.map((t) => ({ value: t, label: t }));

/** 本表单能产出的命令形态（T17 的编辑器持有真命令；受控组件，改即回传）。 */
export default function CommandParams({ cmd, onChange, onElementNames, readOnly, testIdPrefix = "cmdp" }: {
  cmd: UiCommand;
  onChange: (next: UiCommand) => void;
  /** 选中/就地新建元素时把 {id: name} 交给宿主合并进行摘要表（§11.4.12 显示名）。 */
  onElementNames?: (name: string, id: string) => void;
  readOnly?: boolean;
  testIdPrefix?: string;
}) {
  const t = cmd.type;
  // D541：switch_frame 不在 LOCATOR_REQUIRED，但进 iframe 时要定位器（input=top 回主文档才不要）。
  // 2026-12：extract 的 text/value/attr/count 需要定位器，url/title/window_count 不需要。
  // 主定位器区块按这个条件渲染，避免「校验要定位器、界面不渲染」的死锁。
  const hasLocatorType = (LOCATOR_REQUIRED as readonly string[]).includes(t)
    || (t === "switch_frame" && !(cmd.input as string | null)?.trim().toLowerCase().startsWith("top"))
    || (t === "extract" && (EXTRACT_LOCATOR_TYPES as readonly string[])
      .includes(String(cmd.extract_type ?? "")));
  // 未给定位器时默认落在「元素库」一侧（空选择器比空表达式行更符合使用顺序）；
  // 给了 inline_locator（老数据）则如实显示就地定位态。
  const mode = cmd.inline_locator != null ? "inline" : "lib";

  const patch = (p: Partial<UiCommand>) => onChange({ ...cmd, ...p });

  return (
    <Space direction="vertical" size={8} style={{ width: "100%" }}>
      <Space wrap size={8} align="center">
        <span data-testid={testIdPrefix + "-id"} style={{ fontWeight: 600 }}>{cmd.id || "（未分配 id）"}</span>
        <Select data-testid={testIdPrefix + "-type"} style={{ width: 220 }} value={t} disabled={readOnly}
          showSearch optionFilterProp="searchText"
          options={TYPE_OPTIONS}
          onChange={(nt: string) => {
            // 切类型 = 换一套字段：清掉不兼容的定位器/input 占位，绝不带着旧值装新命令
            const needsInput = (INPUT_REQUIRED as readonly string[]).includes(nt);
            // D541：定位器/扩展字段按新类型是否消费来决定清不清（switch_frame 条件消费主定位器）。
            const keepLoc = (LOCATOR_REQUIRED as readonly string[]).includes(nt)
              || nt === "switch_frame" || nt === "extract";
            // 扩展字段只在目标类型消费时才写键（条件展开），不动其它类型的 toEqual 形状。
            const ext: Partial<UiCommand> =
              nt === "if" ? { if_skip: cmd.if_skip ?? null }
                : nt === "loop" ? { loop_body: cmd.loop_body ?? null }
                  : nt === "while" ? { loop_body: cmd.loop_body ?? null }
                    : nt === "foreach" ? { loop_body: cmd.loop_body ?? null, save_var: cmd.save_var ?? null }
                      : nt === "else" ? { else_skip: cmd.else_skip ?? null }
                        : nt === "wait_for" ? { wait_state: cmd.wait_state ?? null }
                          : nt === "extract" ? { extract_type: cmd.extract_type ?? null }
                            : nt === "drag" ? { target_element_id: cmd.target_element_id ?? null, target_locator: cmd.target_locator ?? null }
                              : {};
            onChange({
              ...cmd, ...ext, type: nt,
              element_id: keepLoc ? cmd.element_id : null,
              inline_locator: keepLoc ? cmd.inline_locator : null,
              input: needsInput ? (typeof cmd.input === "string" ? cmd.input : "")
                : (nt === "sleep" || nt === "scroll" || nt === "switch_window" || nt === "switch_frame"
                  || nt === "extract" ? cmd.input ?? null : null),
            });
          }} />
        {cmd.id && (
          <Tooltip title="从变量/其它来源改命令 id 会让历史步骤明细指向错的行（R102），这里只读">
            <Typography.Text className="tp-text-sm" type="secondary">id 不可改</Typography.Text>
          </Tooltip>
        )}
      </Space>

      {hasLocatorType && (
        <Space direction="vertical" size={6} style={{ width: "100%" }}>
          <Segmented data-testid={testIdPrefix + "-locator-mode"} disabled={readOnly}
            value={mode}
            options={[{ value: "lib", label: "元素库" }, { value: "inline", label: "就地定位" }]}
            onChange={(v) => {
              // 互斥做实：切一个清另一个，UI 状态里 both_locators 不可达
              if (v === "lib") patch({ element_id: cmd.element_id ?? null, inline_locator: null });
              else patch({ element_id: null, inline_locator: cmd.inline_locator ?? { type: "css", value: "" } });
            }}
          />
          {mode === "lib" ? (
            <ElementPicker value={cmd.element_id}
              onPick={(id, el) => { patch({ element_id: id, inline_locator: null }); onElementNames?.(el.name, id); }} />
          ) : (
            <Space.Compact style={{ width: "100%" }}>
              <Select data-testid={testIdPrefix + "-inline-type"} style={{ width: 120 }} disabled={readOnly}
                value={cmd.inline_locator?.type ?? "css"} options={LOC_TYPE_OPTIONS}
                onChange={(v: string) => patch({ inline_locator: { type: v, value: cmd.inline_locator?.value ?? "" },
                  element_id: null })} />
              <Input data-testid={testIdPrefix + "-inline-value"} style={{ width: "calc(100% - 120px)" }}
                disabled={readOnly} placeholder="定位表达式，如 #submit-btn 或 //button[text()='登录']"
                value={cmd.inline_locator?.value ?? ""}
                onChange={(e) => patch({ inline_locator: { type: cmd.inline_locator?.type ?? "css",
                  value: e.target.value }, element_id: null })} />
            </Space.Compact>
          )}
        </Space>
      )}

      {t === "open" && (
        <Input data-testid={testIdPrefix + "-input"} disabled={readOnly}
          placeholder="URL 或相对路径，支持 ${base_url}，如 ${base_url}/login"
          value={(cmd.input as string) ?? ""} onChange={(e) => patch({ input: e.target.value })} />
      )}
      {(t === "input" || t === "select" || t === "assert_text" || t === "assert_title" || t === "wait_text"
        || t === "assert_value" || t === "assert_in_text" || t === "assert_not_in_text" || t === "assert_not_text") && (
        <Input data-testid={testIdPrefix + "-input"} disabled={readOnly}
          placeholder={{ input: "填入的文本，支持 ${var}", select: "选项 value",
            assert_text: "期望出现的文本", assert_title: "期望的页面标题",
            wait_text: "等待出现的文本", assert_value: "期望的元素值（完全相等）",
            assert_in_text: "期望包含的文本", assert_not_in_text: "期望不包含的文本",
            assert_not_text: "期望不相等的文本" }[t]}
          value={(cmd.input as string) ?? ""} onChange={(e) => patch({ input: e.target.value })} />
      )}
      {t === "key" && (
        <Input data-testid={testIdPrefix + "-input"} disabled={readOnly} placeholder="按键名，如 Enter / Tab / Escape"
          value={(cmd.input as string) ?? ""} onChange={(e) => patch({ input: e.target.value })} />
      )}
      {t === "sleep" && (
        <InputNumber data-testid={testIdPrefix + "-input"} disabled={readOnly} min={0} step={100}
          addonAfter="ms" style={{ width: 180 }}
          value={cmd.input == null || cmd.input === "" ? null : Number(cmd.input)}
          onChange={(v) => patch({ input: v == null ? null : String(v) })} />
      )}
      {t === "scroll" && (
        <Tooltip title="给了定位目标时滚到元素；这里填的是无目标时的滚动像素（默认 300）">
          <InputNumber data-testid={testIdPrefix + "-input"} disabled={readOnly} step={100}
            placeholder="300" style={{ width: 180 }}
            value={cmd.input == null || cmd.input === "" ? null : Number(cmd.input)}
            onChange={(v) => patch({ input: v == null ? null : String(v) })} />
        </Tooltip>
      )}
      {t === "get_attr" && (
        <Input data-testid={testIdPrefix + "-input"} disabled={readOnly}
          placeholder="属性名，如 href / data-price（get_attr 读它）"
          value={(cmd.input as string) ?? ""} onChange={(e) => patch({ input: e.target.value })} />
      )}
      {t === "js" && (
        <div>
          <Input.TextArea data-testid={testIdPrefix + "-input"} disabled={readOnly} rows={3}
            placeholder="浏览器里执行的 JS 表达式，结果可存进变量"
            value={(cmd.input as string) ?? ""} onChange={(e) => patch({ input: e.target.value })} />
          {/* 执行核只吃一段表达式（page.evaluate(input)），没有键值参数注入位——
              所以这里**不放** PairTable：放了就是一个写了也不生效的假控件（§13 纪律 1）。
              需要变量就存进 save_var，下一步用 ${var} 引。 */}
          <Typography.Text className="tp-text-sm" type="secondary">
            执行核按整段表达式运行；要传值请先存变量再用 ${'{'}var{'}'} 引用。
          </Typography.Text>
        </div>
      )}
      {t === "screenshot" && (
        <Typography.Text className="tp-text-sm" type="secondary">
          截图命令无参数：制品会出现在运行详情的制品区（失败命令另有自动截图）。
        </Typography.Text>
      )}
      {t === "switch_frame" && (
        <Space wrap size={12} align="center">
          <Tooltip title="打开时回主文档（不需要定位器）；关闭时要在上方定位要进入的 iframe 元素">
            <Space size={6}>
              <Switch data-testid={testIdPrefix + "-frame-top"} disabled={readOnly} size="small"
                checked={(cmd.input as string | null)?.trim().toLowerCase() === "top"}
                onChange={(v) => patch({ input: v ? "top" : "" })} />
              <span>回主文档</span>
            </Space>
          </Tooltip>
          {!((cmd.input as string | null)?.trim().toLowerCase() === "top") && (
            <Typography.Text className="tp-text-sm" type="secondary">
              在上方定位要进入的 iframe 元素；切进去后元素动作都作用在 frame 内。
            </Typography.Text>
          )}
        </Space>
      )}
      {t === "switch_window" && (
        <Input data-testid={testIdPrefix + "-input"} disabled={readOnly}
          placeholder="窗口序号（0 起整数）或 last，留空同 last"
          value={(cmd.input as string) ?? ""} onChange={(e) => patch({ input: e.target.value })} />
      )}
      {t === "if" && (
        <Space direction="vertical" size={6} style={{ width: "100%" }}>
          <Tooltip title="条件成立才执行后续命令；不成立时跳过其后 if_skip 条">
            <Input data-testid={testIdPrefix + "-input"} disabled={readOnly}
              placeholder="条件表达式，如 {count{'}'} == 3"
              value={(cmd.input as string) ?? ""} onChange={(e) => patch({ input: e.target.value })} />
          </Tooltip>
          <Tooltip title="条件不成立时跳过其后多少条命令（扁平数组上的分支长度）">
            <InputNumber data-testid={testIdPrefix + "-if-skip"} disabled={readOnly} min={1} step={1}
              addonBefore="不成立时跳过" addonAfter="条" style={{ width: 240 }}
              value={cmd.if_skip ?? null}
              onChange={(v) => patch({ if_skip: v == null ? null : Math.trunc(v) })} />
          </Tooltip>
        </Space>
      )}
      {t === "loop" && (
        <Space direction="vertical" size={6} style={{ width: "100%" }}>
          <Tooltip title={"循环轮数：1-" + MAX_LOOP_COUNT + " 的整数，防死循环写进库"}>
            <Input data-testid={testIdPrefix + "-input"} disabled={readOnly}
              placeholder={"轮数 1-" + MAX_LOOP_COUNT}
              value={(cmd.input as string) ?? ""} onChange={(e) => patch({ input: e.target.value })} />
          </Tooltip>
          <Tooltip title="其后多少条命令构成循环体，每轮顺序执行一遍">
            <InputNumber data-testid={testIdPrefix + "-loop-body"} disabled={readOnly} min={1} step={1}
              addonBefore="循环体" addonAfter="条" style={{ width: 240 }}
              value={cmd.loop_body ?? null}
              onChange={(v) => patch({ loop_body: v == null ? null : Math.trunc(v) })} />
          </Tooltip>
        </Space>
      )}
      {t === "wait_for" && (
        <Select data-testid={testIdPrefix + "-wait-state"} style={{ width: 220 }} disabled={readOnly}
          placeholder="等待状态" value={cmd.wait_state ?? undefined}
          options={WAIT_STATES.map((s) => ({ value: s, label: s }))}
          onChange={(v: string) => patch({ wait_state: v })} />
      )}
      {t === "wait_url" && (
        <Input data-testid={testIdPrefix + "-input"} disabled={readOnly}
          placeholder="期望页面 URL 包含的子串，如 /home"
          value={(cmd.input as string) ?? ""} onChange={(e) => patch({ input: e.target.value })} />
      )}
      {t === "set_window_size" && (
        <Input data-testid={testIdPrefix + "-input"} disabled={readOnly}
          placeholder="窗口大小：宽x高（像素），如 1280x720"
          value={(cmd.input as string) ?? ""} onChange={(e) => patch({ input: e.target.value })} />
      )}
      {t === "extract" && (
        <Space direction="vertical" size={6} style={{ width: "100%" }}>
          <Select data-testid={testIdPrefix + "-extract-type"} style={{ width: 220 }} disabled={readOnly}
            placeholder="提取类型" value={cmd.extract_type ?? undefined}
            options={EXTRACT_TYPES.map((s) => ({ value: s, label: s }))}
            onChange={(v: string) => patch({ extract_type: v })} />
          {cmd.extract_type === "attr" && (
            <Input data-testid={testIdPrefix + "-input"} disabled={readOnly}
              placeholder="属性名，如 href / data-id"
              value={(cmd.input as string) ?? ""} onChange={(e) => patch({ input: e.target.value })} />
          )}
        </Space>
      )}
      {t === "else" && (
        <Tooltip title="否则分支长度：if 条件不成立时执行其后多少条命令（必须紧跟在某个 if 分支之后）">
          <InputNumber data-testid={testIdPrefix + "-else-skip"} disabled={readOnly} min={1} step={1}
            addonBefore="否则分支" addonAfter="条" style={{ width: 240 }}
            value={cmd.else_skip ?? null}
            onChange={(v) => patch({ else_skip: v == null ? null : Math.trunc(v) })} />
        </Tooltip>
      )}
      {t === "while" && (
        <Space direction="vertical" size={6} style={{ width: "100%" }}>
          <Tooltip title="条件成立时重复执行循环体；每轮开始前重新求值">
            <Input data-testid={testIdPrefix + "-input"} disabled={readOnly}
              placeholder="循环条件表达式，如 {count{'}'} == 3"
              value={(cmd.input as string) ?? ""} onChange={(e) => patch({ input: e.target.value })} />
          </Tooltip>
          <Tooltip title="其后多少条命令构成循环体，每轮顺序执行一遍（上限 100 轮防死循环）">
            <InputNumber data-testid={testIdPrefix + "-loop-body"} disabled={readOnly} min={1} step={1}
              addonBefore="循环体" addonAfter="条" style={{ width: 240 }}
              value={cmd.loop_body ?? null}
              onChange={(v) => patch({ loop_body: v == null ? null : Math.trunc(v) })} />
          </Tooltip>
        </Space>
      )}
      {t === "foreach" && (
        <Space direction="vertical" size={6} style={{ width: "100%" }}>
          <Tooltip title="数据源：${var}、JSON 数组或逗号分隔串（最多 100 项）">
            <Input data-testid={testIdPrefix + "-input"} disabled={readOnly}
              placeholder="数据源，如 {items{'}'} 或 a,b,c"
              value={(cmd.input as string) ?? ""} onChange={(e) => patch({ input: e.target.value })} />
          </Tooltip>
          <Input data-testid={testIdPrefix + "-item-var"} disabled={readOnly} style={{ width: 220 }}
            placeholder="当前项变量名（循环体内 ${变量名} 引用）" addonBefore="$"
            value={cmd.save_var ?? ""} onChange={(e) => patch({ save_var: e.target.value || null })} />
          <InputNumber data-testid={testIdPrefix + "-loop-body"} disabled={readOnly} min={1} step={1}
            addonBefore="循环体" addonAfter="条" style={{ width: 240 }}
            value={cmd.loop_body ?? null}
            onChange={(v) => patch({ loop_body: v == null ? null : Math.trunc(v) })} />
        </Space>
      )}
      {t === "upload" && (
        <Input data-testid={testIdPrefix + "-input"} disabled={readOnly}
          placeholder="执行机本地文件路径（远程 worker 须在 worker 机器上存在）"
          value={(cmd.input as string) ?? ""} onChange={(e) => patch({ input: e.target.value })} />
      )}
      {t === "drag" && (
        <Space direction="vertical" size={6} style={{ width: "100%" }}>
          <Typography.Text className="tp-text-sm" type="secondary">拖拽目标（拖到哪）</Typography.Text>
          <Segmented data-testid={testIdPrefix + "-target-locator-mode"} disabled={readOnly}
            value={cmd.target_locator != null ? "inline" : "lib"}
            options={[{ value: "lib", label: "元素库" }, { value: "inline", label: "就地定位" }]}
            onChange={(v) => {
              if (v === "lib") patch({ target_element_id: cmd.target_element_id ?? null, target_locator: null });
              else patch({ target_element_id: null, target_locator: cmd.target_locator ?? { type: "css", value: "" } });
            }}
          />
          {cmd.target_locator != null ? (
            <Space.Compact style={{ width: "100%" }}>
              <Select data-testid={testIdPrefix + "-target-inline-type"} style={{ width: 120 }} disabled={readOnly}
                value={cmd.target_locator.type} options={LOC_TYPE_OPTIONS}
                onChange={(v: string) => patch({ target_locator: { type: v, value: cmd.target_locator?.value ?? "" },
                  target_element_id: null })} />
              <Input data-testid={testIdPrefix + "-target-inline-value"} style={{ width: "calc(100% - 120px)" }}
                disabled={readOnly} placeholder="目标定位表达式，如 #drop-zone"
                value={cmd.target_locator.value ?? ""}
                onChange={(e) => patch({ target_locator: { type: cmd.target_locator?.type ?? "css",
                  value: e.target.value }, target_element_id: null })} />
            </Space.Compact>
          ) : (
            <ElementPicker value={cmd.target_element_id}
              onPick={(id, el) => { patch({ target_element_id: id, target_locator: null }); onElementNames?.(el.name, id); }} />
          )}
        </Space>
      )}

      <Space wrap size={12} align="center">
        <Tooltip title="本命令超时（毫秒），留空用执行默认">
          <InputNumber data-testid={testIdPrefix + "-timeout"} disabled={readOnly} min={1} step={500}
            placeholder="默认" addonAfter="ms" style={{ width: 170 }}
            value={cmd.timeout_ms ?? null}
            onChange={(v) => patch({ timeout_ms: v == null ? null : Math.trunc(v) })} />
        </Tooltip>
        {(["get_text", "get_attr", "js", "download", "extract"] as const).includes(t as "get_text" | "get_attr" | "js" | "download" | "extract") && (
          <Tooltip title={t === "download" ? "把下载到的文件名存进变量，后续命令用 ${var} 引用"
            : t === "extract" ? "提取结果存进变量（必填），后续命令用 ${var} 引用"
              : "把结果存进变量，后续命令用 ${var} 引用"}>
            <Input data-testid={testIdPrefix + "-save-var"} disabled={readOnly} style={{ width: 200 }}
              placeholder={t === "extract" ? "提取结果存变量（必填）" : "结果存变量（变量名）"} addonBefore="$"
              value={cmd.save_var ?? ""} onChange={(e) => patch({ save_var: e.target.value || null })} />
          </Tooltip>
        )}
        <Tooltip title="失败不中断后续命令（默认失败即停）">
          <Space size={6}>
            <Switch data-testid={testIdPrefix + "-optional"} disabled={readOnly} size="small"
              checked={Boolean(cmd.optional)} onChange={(v) => patch({ optional: v })} />
            <span>失败继续</span>
          </Space>
        </Tooltip>
      </Space>
    </Space>
  );
}
