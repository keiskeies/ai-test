// G04 场景面板（计划 3.1「执行场景」半边；uiCaseDetail 只挂 ≤10 行，复杂度全在这）。
// 管四个字段的一份状态机：browser / performance_mode / variables / suite_id。
// 口径的唯一权威是 api/uiSuite.ts：BROWSER_VALUES 词表（执行器只起 Chromium 内核，
// **永远不许**长 firefox/safari——产品裁定 2）、diffScenePatch 的最小 PATCH 语义、
// VAR_NAME_RE 与后端 shared/vars.py 的词法。本组件只做三件事：把草稿摆出来、
// 用 diffScenePatch 算出「到底改没改」、把 null（未配置）与 {}（配置过又清空）
// 两态一路带到线（产品裁定 3）——同一条 PATCH 里 `variables: null + variables_set:true`
// 是「清回从未配置」，`variables: {} + variables_set:true` 是「配置过、暂时没变量」，
// 混成一态就是替用户篡改配置史。
// 为什么不随父级 meta 变化重置草稿：主编辑器的「保存」发的是 steps/名字那半边
// （不碰场景声明位），回显里场景字段原样回来——若面板跟 meta 身份走，用户攒了半天的
// 场景草稿会被一次无关的正文保存洗掉。换用例时详情页整树重挂（加载态换骨架），
// 面板随挂载重初始化，不需要额外的重置 effect。
import { useEffect, useMemo, useState } from "react";
import { Alert, Button, Input, Select, Space, Switch, Typography, message } from "antd";
import {
  BROWSER_LABELS, BROWSER_VALUES, DEFAULT_SCENE_STATE, VAR_NAME_RE,
  diffScenePatch, uiSuiteApi,
  type BrowserChoice, type CaseSceneState, type UiSuiteRow,
} from "../../api/uiSuite";
import type { UiCaseSceneFields } from "../../api/ui";

/** 「跟随系统默认」的下拉哨兵：antd Select 的 null 值会被当成「未选择」而显示
 *  placeholder，所以 UI 层用字符串占位，进状态机那一刻才落回 null（= 库里的 NULL，
 *  执行器读平台设置，不是「没有浏览器」）。 */
const FOLLOW_DEFAULT = "__follow__";
/** 套件下拉里的「未编组」哨兵（同上：null 在 Select 里活不住）。 */
const UNGROUPED = "__ungrouped__";

/** 详情快照 → 基线。生成物不知道场景字段的存在（Partial 叠加），「后端没带这个键」
 *  与「后端给了 null」在展示面上同形：都按未配置/跟随默认/未编组说话。 */
function sceneFromInitial(s: UiCaseSceneFields): CaseSceneState {
  return {
    ...DEFAULT_SCENE_STATE,
    browser: s.browser ?? null,
    performance_mode: s.performance_mode ?? false,
    variables: s.variables ?? null,
    suite_id: s.suite_id ?? null,
  };
}

const isBrowserChoice = (v: unknown): v is BrowserChoice =>
  (BROWSER_VALUES as readonly unknown[]).includes(v);

/** 变量行：草稿的表格形态。key 是行的身份（JSON 对象没有重名键，两行同名必须当场拦，
 *  否则 Object.fromEntries 静默后压前 = 界面显示的与存下去的不是同一份）。 */
interface VarRow { key: string; value: string }

/** 行 → 校验错误（null = 全过）。错误句子必须点名行号与肇事键——「变量名不合法」
 *  这种整屏话在 8 行表格里等于没说。 */
function varRowsError(rows: VarRow[]): string | null {
  const seen = new Map<string, number>();
  for (let i = 0; i < rows.length; i++) {
    const k = rows[i].key;
    if (!VAR_NAME_RE.test(k)) {
      return `第 ${i + 1} 行的变量名「${k || "（空）"}」不合法：字母或下划线开头，只含字母/数字/下划线`;
    }
    const first = seen.get(k);
    if (first !== undefined) return `第 ${i + 1} 行与第 ${first + 1} 行的变量名「${k}」重复`;
    seen.set(k, i);
  }
  return null;
}

interface ScenePanelProps {
  projectId: string;
  caseId: string;
  /** 详情接口的场景字段快照（叠加类型：可能整块缺键，缺 = 从未配置形状）。 */
  initial: UiCaseSceneFields;
  /** ui:case:update：无权限时保存入口整个不在 DOM（隐藏不是禁用，settings.spec 手感）。 */
  canUpdate: boolean;
  /** D900：把「当前草稿里的场景变量条数」上抛给宿主（MS 场景编辑页顶部统计条
   *  「场景变量: N」）。只报个数、不带键值——值可能含密钥，宿主没理由看见。
   *  未配置（null）= 0 条、配置过但为空（{}）= 0 条：两种写法都是「0 个变量」。 */
  onVariablesCount?: (count: number) => void;
}

export default function ScenePanel({ projectId, caseId, initial, canUpdate, onVariablesCount }: ScenePanelProps) {
  const [base, setBase] = useState<CaseSceneState>(() => sceneFromInitial(initial));
  const [draft, setDraft] = useState<CaseSceneState>(base);
  // variables 的草稿拆成「配置态 + 行」两份：直接改 Record 没法表达「加一行空的」，
  // 而 varConfigured 就是 null vs {} 那把分叉的 UI 化身，不许被行的增删顺带翻掉。
  const [varConfigured, setVarConfigured] = useState(base.variables !== null);
  const [varRows, setVarRows] = useState<VarRow[]>(
    base.variables ? Object.entries(base.variables).map(([key, value]) => ({ key, value })) : [],
  );
  const [saving, setSaving] = useState(false);

  // 套件候选（面板自拉，不靠父页面喂——详情与列表两页共用这块，各页拉各页的）。
  // silent：拉挂了不许把编辑页拖成错误态；「当前值不在候选里」的降级见 suiteOptions。
  const [suites, setSuites] = useState<UiSuiteRow[]>([]);
  const [recycledSuites, setRecycledSuites] = useState<UiSuiteRow[]>([]);
  useEffect(() => {
    let dead = false;
    void (async () => {
      try {
        const r = await uiSuiteApi.list(projectId, true);
        if (!dead) { setSuites(r.items ?? []); setRecycledSuites(r.recycled ?? []); }
      } catch {
        if (!dead) { setSuites([]); setRecycledSuites([]); }
      }
    })();
    return () => { dead = true; };
  }, [projectId]);

  // D900：条数跟着草稿走（行增删立刻反映到统计条），不是只报库里已保存的。
  useEffect(() => {
    onVariablesCount?.(varConfigured ? varRows.length : 0);
  }, [onVariablesCount, varConfigured, varRows]);

  const nextVars = (): Record<string, string> | null =>
    varConfigured ? Object.fromEntries(varRows.map((r) => [r.key, r.value])) : null;
  const nextState = (): CaseSceneState => ({ ...draft, variables: nextVars() });
  const rowError = varConfigured ? varRowsError(varRows) : null;
  const diff = diffScenePatch(base, nextState());
  const dirty = diff !== null;

  async function save(): Promise<void> {
    // 三道闸，顺序即口径：先变量校验（脏数据不出前端），再 diff（没改就一个字节都不发），
    // 最后才是网络。diff===null 不发请求是硬约束——steps 半边住在另一个编辑器，
    // 空 PATCH 或误带声明位都会写出「请求收了、字段没动」的静默谎话。
    if (rowError) { message.warning(rowError); return; }
    const patch = diffScenePatch(base, nextState());
    if (!patch) { message.info("场景字段没有改动，未发送任何请求"); return; }
    setSaving(true);
    try {
      await uiSuiteApi.patchCaseScene({ project_id: projectId, case_id: caseId, ...patch });
      // 基线追平草稿 = 「已保存」的唯一记账方式；服务端回执不参与基线
      // （patchCaseScene 返回 unknown，PATCH 写回什么由声明位语义钉死，无需再信一次回显）。
      setBase(nextState());
      message.success("执行场景已保存");
    } catch { /* client 已 toast；草稿保持——保存失败就是没保存 */ }
    finally { setSaving(false); }
  }

  // 套件下拉的选项：正常套件 + 「未编组」；当前值指向的套件若不在正常摞里
  // （已被回收/被彻底删除名字摘掉），如实补一条带真实出处的选项——回收的补「（回收站里）」，
  // 查无此套件（名字两摞都没有）截断 id，永不现编名字（apiSyncSources 降级先例）。
  const suiteOptions = useMemo(() => {
    const opts = suites.map((s) => ({ value: s.id, label: s.name }));
    if (draft.suite_id && !suites.some((s) => s.id === draft.suite_id)) {
      const inRec = recycledSuites.find((s) => s.id === draft.suite_id);
      const label = inRec ? inRec.name + "（回收站里）"
        : initial.suite_id === draft.suite_id && initial.suite_name
          ? initial.suite_name + "（名字未取到）"
          : draft.suite_id.slice(0, 8) + "…";
      opts.push({ value: draft.suite_id, label });
    }
    opts.push({ value: UNGROUPED, label: "未编组" });
    return opts;
  }, [suites, recycledSuites, draft.suite_id, initial.suite_id, initial.suite_name]);

  const browserValue = draft.browser ?? FOLLOW_DEFAULT;
  const suiteValue = draft.suite_id ?? UNGROUPED;

  return (
    <div className="tp-card tp-cardfoot-strip" style={{ marginTop: 10 }} data-testid="ui-case-scene">
      <Space direction="vertical" size={10} style={{ width: "100%" }}>
        <Typography.Text className="tp-text-sm" strong>执行场景</Typography.Text>

        {/* ── 浏览器 ─────────────────────────────────────────────────────── */}
        <Space wrap size={8} data-testid="scene-field-browser">
          <Typography.Text className="tp-text-sm">浏览器</Typography.Text>
          <Select data-testid="scene-browser" style={{ width: 200 }} disabled={!canUpdate}
            value={browserValue}
            onChange={(v: string) => setDraft((d) => ({ ...d, browser: isBrowserChoice(v) ? v : null }))}
            options={[{ value: FOLLOW_DEFAULT, label: "跟随系统默认" },
              ...BROWSER_VALUES.map((v) => ({ value: v, label: BROWSER_LABELS[v] }))]} />
          <Typography.Text type="secondary" className="tp-text-sm">
            「跟随系统默认」= 用平台设置里的默认内核；执行器只起 Chromium 内核的浏览器。
          </Typography.Text>
        </Space>

        {/* ── 性能模式（L15 裁定 A：只关自动取证，不承诺「提速」）──────────── */}
        <Space wrap size={8} data-testid="scene-field-perf">
          <Typography.Text className="tp-text-sm">性能模式</Typography.Text>
          <Switch size="small" data-testid="scene-performance" disabled={!canUpdate}
            checked={draft.performance_mode}
            onChange={(on) => setDraft((d) => ({ ...d, performance_mode: on }))} />
          <Typography.Text type="secondary" className="tp-text-sm" data-testid="scene-performance-note">
            跳过自动截图/DOM 取证（你自己写的 screenshot 命令不受影响）
          </Typography.Text>
        </Space>

        {/* ── 场景变量（null 与 {} 两态一路可分辨）─────────────────────────── */}
        <div data-testid="scene-field-variables">
          <Space wrap size={8} style={{ marginBottom: 6 }}>
            <Typography.Text className="tp-text-sm">场景变量</Typography.Text>
            {canUpdate && !varConfigured && (
              <Button size="small" data-testid="scene-vars-configure"
                onClick={() => { setVarConfigured(true); if (varRows.length === 0) setVarRows([{ key: "", value: "" }]); }}>
                配置变量
              </Button>
            )}
            {canUpdate && varConfigured && (
              <Button size="small" data-testid="scene-vars-clear-all"
                onClick={() => { setVarConfigured(false); setVarRows([]); }}>
                清回「从未配置」
              </Button>
            )}
          </Space>
          {!varConfigured ? (
            // 未配置态：一句话说清这不是「配置过且清空了」——两态在库里就是两个值。
            <Typography.Text type="secondary" className="tp-text-sm" data-testid="scene-vars-never">
              尚未配置变量（不是「配置过又清空」——后者会保留配置状态，两态在保存时是不同写法）
            </Typography.Text>
          ) : (
            <>
              {varRows.map((row, i) => (
                <Space key={i} wrap size={6} style={{ marginBottom: 4 }} data-testid={"scene-var-row-" + i}>
                  <Input data-testid={"scene-var-key-" + i} style={{ width: 180 }} placeholder="变量名"
                    disabled={!canUpdate} value={row.key}
                    onChange={(e) => setVarRows((rs) => rs.map((r, j) => (j === i ? { ...r, key: e.target.value } : r)))} />
                  <Input data-testid={"scene-var-value-" + i} style={{ width: 220 }} placeholder="值"
                    disabled={!canUpdate} value={row.value}
                    onChange={(e) => setVarRows((rs) => rs.map((r, j) => (j === i ? { ...r, value: e.target.value } : r)))} />
                  {canUpdate && (
                    <Button size="small" type="text" data-testid={"scene-var-remove-" + i}
                      onClick={() => setVarRows((rs) => rs.filter((_, j) => j !== i))}>删除行</Button>
                  )}
                </Space>
              ))}
              {canUpdate && (
                <div>
                  <Button size="small" type="link" style={{ paddingLeft: 0 }} data-testid="scene-var-add"
                    onClick={() => setVarRows((rs) => [...rs, { key: "", value: "" }])}>加一行</Button>
                </div>
              )}
              {varConfigured && varRows.length === 0 && (
                // {} 态的自述：配置过、当前没有变量——与上面「尚未配置」两句话互斥出现。
                <Typography.Text type="secondary" className="tp-text-sm" data-testid="scene-vars-empty">
                  已配置，当前没有变量（这与「尚未配置」是两种保存写法）
                </Typography.Text>
              )}
              {rowError && (
                <Alert type="error" showIcon data-testid="scene-vars-error" message={rowError} />
              )}
            </>
          )}
        </div>

        {/* ── 套件编组（详情侧的手动档；批量档在列表页 BulkBar）─────────────── */}
        <Space wrap size={8} data-testid="scene-field-suite">
          <Typography.Text className="tp-text-sm">所属套件</Typography.Text>
          <Select data-testid="scene-suite" style={{ width: 220 }} disabled={!canUpdate}
            showSearch optionFilterProp="label" value={suiteValue} options={suiteOptions}
            onChange={(v: string) => setDraft((d) => ({ ...d, suite_id: v === UNGROUPED ? null : v }))} />
          <Typography.Text type="secondary" className="tp-text-sm">
            「未编组」只是摘掉分组，用例不会被删除。
          </Typography.Text>
        </Space>

        {/* ── 保存（diff===null 时不发请求；无权限时整块不在 DOM）──────────── */}
        {canUpdate && (
          <Space size={8}>
            <Button type="primary" size="small" data-testid="scene-save" loading={saving}
              disabled={!dirty} onClick={() => void save()}>保存场景字段</Button>
            <Button size="small" data-testid="scene-reset" disabled={!dirty}
              onClick={() => { setDraft(base); setVarConfigured(base.variables !== null);
                setVarRows(base.variables ? Object.entries(base.variables).map(([key, value]) => ({ key, value })) : []); }}>
              放弃改动
            </Button>
            {dirty && <Typography.Text type="secondary" className="tp-text-sm">只发送改过的字段</Typography.Text>}
          </Space>
        )}
      </Space>
    </div>
  );
}
