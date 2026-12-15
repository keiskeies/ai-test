// D682 ⑤「标记为已知问题」控件的**接线与三态**测试（jsdom：本文件是 *.test.tsx）。
//
// 该说哪句话、该不该画（纯口径）由 `knownIssueState.test.ts` 钉，这里只钉组件才有的四件事：
//   1. 三种人看到三种形状 —— 能写且没标 = 只有钮；能写且已标 = 说明 + 改/撤；
//      **只读且已标 = 一句没有按钮的结论**（写入口隐藏不是禁用，见本文件里那条数按钮的断言）；
//   2. 提交打的是什么载荷 —— 尤其撤销那条**带体的 DELETE**（后端 project_id 从 body 读，
//      写成不带体就是恒 422，而这种写法在界面上点起来一模一样）；
//   3. 写成功之后交回宿主的那一行，字段一个都不能在路上丢掉（左树徽标与右栏说明共用它换态）；
//   4. 点不动的时候要说得出为什么点不动（超长 = 「超了多少」，后端拒绝 = 原话上屏且表单不关）。
//
// 版式（420px 的详情卡里会不会竖排）不在这里测 —— jsdom 没有排版引擎，量不出列宽，
// 归真浏览器实测（口径纪律）。同理 `message.success` 里那句「通过率与执行状态不变」也**不在
// 这里断言**：本仓的测试环境把 antd 全局反馈关掉（`src/test.setup.ts`），它是看不见的，
// 那句话由真浏览器那趟走查确认。
//
// 断言走 `.textContent` 而不是 `toHaveTextContent`：本仓没装 jest-dom 的匹配器扩展。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ApiErr } from "../api/client";
import type { StepKnownIssue, StepKnownIssueResult } from "../api/report";

// antd 的 Grid.useBreakpoint 要 matchMedia，jsdom 不给（同 StepCompareModal.test.tsx:16）
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

const markKnownIssue = vi.fn();
const clearKnownIssue = vi.fn();
// 必须整模块替换：`api/report` 会自起 axios（`api/client.ts`），真实请求会挂在那里。
vi.mock("../api/report", () => ({
  reportApi: {
    markKnownIssue: (...a: unknown[]) => markKnownIssue(...a),
    clearKnownIssue: (...a: unknown[]) => clearKnownIssue(...a),
  },
}));

import StepKnownIssueToggle, { StepKnownIssueBadge } from "./StepKnownIssue";

const FAIL = { status: "fail" };
// 说明上限（NOTE_MAX_CHARS）。这条钉的是**这条链路**上没上限就被拦住，常量本身与后端的同值
// 由 knownIssueState.test.ts 钉（那边直接读后端源码比数值）。
const MAX = 2000;

function mark(over: Partial<StepKnownIssue> = {}): StepKnownIssue {
  return {
    step_key: "post", row_no: 0, note: "第三方网关偶发 500",
    marked_by: "u1", marked_by_name: "张三", marked_at: "2026-12-15T03:00:07", ...over,
  };
}

/** 后端 `KnownIssueOut` 的样子。写面比读面多一个 `marked`（两个模型，见 compare_services.py），
 *  所以这里单独造一份，不拿 `mark()` 凑 —— 凑出来的形状等于默认两端是同一个形状。 */
function out(over: Partial<StepKnownIssueResult> = {}): StepKnownIssueResult {
  return {
    ok: true, step_key: "post", row_no: 0, marked: true, note: "后端存下来的那句",
    marked_by: "u1", marked_by_name: "张三", marked_at: "2026-12-15T04:00:00", ...over,
  };
}

// 撤销成功的出参：后端那一行已经不在了，四个可空字段全 null（tests/test_d682_step_known_issue.py ⑤）
const CLEARED = out({ marked: false, note: null, marked_by: null, marked_by_name: null, marked_at: null });

type ToggleProps = React.ComponentProps<typeof StepKnownIssueToggle>;

/** 默认 props：能写 + 失败的某一步 + 没标过 —— 各条用例只改自己那一维。 */
function renderToggle(over: Partial<ToggleProps> = {}) {
  const onApplied = vi.fn();
  const props: ToggleProps = {
    projectId: "p1", runId: "r1", stepKey: "post", rowNo: 0,
    selected: FAIL, canWrite: true, mark: undefined, onApplied, ...over,
  };
  render(<StepKnownIssueToggle {...props} />);
  return onApplied;
}

/** 打开表单（新建那一支）。 */
function openForm(): void {
  fireEvent.click(screen.getByTestId("report-step-known-issue-open"));
}

function typeNote(text: string): void {
  fireEvent.change(screen.getByTestId("report-step-known-issue-note-input"), { target: { value: text } });
}

const valueOf = (testId: string) => (screen.getByTestId(testId) as HTMLTextAreaElement).value;
const disabledOf = (testId: string) => (screen.getByTestId(testId) as HTMLButtonElement).disabled;

beforeEach(() => {
  cleanup();
  markKnownIssue.mockReset();
  clearKnownIssue.mockReset();
  markKnownIssue.mockResolvedValue(out());
  clearKnownIssue.mockResolvedValue(CLEARED);
});

describe("三种人 / 三种状态看到三种形状", () => {
  it("能写 + 没标：只有那颗钮，没有说明块", () => {
    renderToggle();
    expect(screen.getByTestId("report-step-known-issue-open")).not.toBeNull();
    expect(screen.queryByTestId("report-step-known-issue-note")).toBeNull();
  });

  it("能写 + 已标：说明 + 操作人 + 改说明 / 撤销，且那颗钮不再出现（两个入口替代它，不是并存）", () => {
    renderToggle({ mark: mark() });
    expect(screen.getByTestId("report-step-known-issue-note").textContent).toContain("第三方网关偶发 500");
    expect(screen.getByTestId("report-step-known-issue-by").textContent).toContain("张三");
    expect(screen.getByTestId("report-step-known-issue-edit")).not.toBeNull();
    expect(screen.getByTestId("report-step-known-issue-clear")).not.toBeNull();
    expect(screen.queryByTestId("report-step-known-issue-open")).toBeNull();
  });

  it("只读 + 已标：结论照旧画出来，两个写入口一个都不在 DOM —— 是隐藏，不是留两颗点不动的钮", () => {
    renderToggle({ mark: mark(), canWrite: false });
    expect(screen.getByTestId("report-step-known-issue-note").textContent).toContain("第三方网关偶发 500");
    // 数整棵子树里的 <button>：连 disabled 的残壳都不许有（三态纪律「无权限的按钮不渲染」）
    expect(screen.getByTestId("report-step-known-issue").querySelectorAll("button")).toHaveLength(0);
  });

  it("只读 + 没标：整块不渲染，一句「没人标过」都不说（没权限与没这回事是两句话）", () => {
    renderToggle({ canWrite: false });
    expect(screen.queryByTestId("report-step-known-issue")).toBeNull();
  });

  it("能写 + 这一步是通过 + 没标：也不渲染 —— 没有失败可认，挂一颗点不动的钮更吵", () => {
    renderToggle({ selected: { status: "pass" } });
    expect(screen.queryByTestId("report-step-known-issue")).toBeNull();
  });

  it("标记还挂在现在显示为通过的步骤上：说明照旧可见，而且改 / 撤仍然给", () => {
    // 这条是「别留一条谁也去不掉的标记」的防线。折叠后的节点显示的是归并状态，而标记可以
    // 打在数据集的某一行上（那个坐标与缺陷指针同形），所以「节点显示通过」与「这一行被标过」
    // 本来就能同时成立；后端两条腿都不校验步骤状态，界面不许比它更严。
    renderToggle({ mark: mark(), selected: { status: "pass" } });
    expect(screen.getByTestId("report-step-known-issue-note")).not.toBeNull();
    expect(screen.getByTestId("report-step-known-issue-edit")).not.toBeNull();
    expect(screen.getByTestId("report-step-known-issue-clear")).not.toBeNull();
  });

  it("没选中步骤 + 没标：不渲染", () => {
    renderToggle({ selected: null });
    expect(screen.queryByTestId("report-step-known-issue")).toBeNull();
  });

  it("标过但没写备注：明说「没写说明」，不编一句原因", () => {
    renderToggle({ mark: mark({ note: null }) });
    expect(screen.getByTestId("report-step-known-issue-note").textContent).toContain("没写说明");
  });

  it("操作人被删了：说「操作人已不在」，不把 id 顶成名字", () => {
    renderToggle({ mark: mark({ marked_by: "u-deleted", marked_by_name: null }) });
    const by = screen.getByTestId("report-step-known-issue-by").textContent ?? "";
    expect(by).toContain("操作人已不在");
    expect(by).not.toContain("u-deleted");
  });

  it("时间走 shared/timefmt（裸串按 UTC 读、按展示时区说），不是把后端原串贴上去", () => {
    // 载荷里的 marked_at 是裸串（无偏移），这一句同时钉住两端形状没漂：后端写裸 UTC、
    // 前端读的时候认它是 UTC。哪天某一侧改成带 +00:00 或本地串，这里必然先红。
    renderToggle({ mark: mark({ marked_at: "2026-12-15T03:00:07" }) });
    expect(screen.getByTestId("report-step-known-issue-by").textContent).toContain("2026-12-15 11:00:07");
  });

  it("整块带 data-marked 与坐标：宿主换态时右栏说明与左树徽标读的是同一份", () => {
    renderToggle({ mark: mark() });
    const root = screen.getByTestId("report-step-known-issue");
    expect(root.getAttribute("data-marked")).toBe("true");
    expect(root.getAttribute("data-key")).toBe("post:0");
  });

  it("换一步就丢掉没提交的那段话：否则 A 步打一半会跟着人到 B 步，被当成 B 步的说明标上去", () => {
    const { rerender } = render(
      <StepKnownIssueToggle projectId="p1" runId="r1" stepKey="a" selected={FAIL} canWrite
        onApplied={() => {}} />,
    );
    openForm();
    typeNote("这句是 a 步的");
    rerender(
      <StepKnownIssueToggle projectId="p1" runId="r1" stepKey="b" selected={FAIL} canWrite
        onApplied={() => {}} />,
    );
    expect(screen.queryByTestId("report-step-known-issue-modal")).toBeNull();
    openForm();
    expect(valueOf("report-step-known-issue-note-input")).toBe("");
  });
});

describe("说明块的槽位（不是版式，是「节点落在哪个槽」）", () => {
  // 版式量不了（下面第 11 行那段），但「正文进了哪个槽」是纯 DOM 事实，这里能量。
  // 这条存在的理由是一次实测打脸：本组件的注释曾断言 antd 5.29.3 有个
  // `.ant-alert-title` 且它是 flex，会把正文挤成竖排 —— 实际上这个类**根本不存在**
  // （`node_modules/antd/es/alert/Alert.js:202` 发的是 `${prefixCls}-message`），
  // 该槽算出来是 `display:block`，把不限长的备注挪进去是上下堆叠而不是竖排。
  // 结论（正文进 description）没变，但结论不能再挂在一个没量过的机制上；
  // 所以这里钉的是**可证的形状**，竖排与否交给真浏览器。
  it("标题进 message 槽、正文与署名进 description 槽 —— 两个槽各自只装该装的东西", () => {
    renderToggle({ mark: mark() });
    const alert = screen.getByTestId("report-step-known-issue-note");
    const msg = alert.querySelector(".ant-alert-message");
    const desc = alert.querySelector(".ant-alert-description");
    expect(msg?.textContent).toBe("已知问题");
    expect(desc?.textContent).toContain("第三方网关偶发 500");
    expect(desc?.textContent).toContain("张三");
    // 语义错位的那一半：正文不许同时出现在标题槽里
    expect(msg?.textContent).not.toContain("网关");
  });

  it("带 description 时 antd 给块加 ant-alert-with-description —— 换行与留白由它负责", () => {
    renderToggle({ mark: mark() });
    expect(screen.getByTestId("report-step-known-issue-note").className).toContain("ant-alert-with-description");
  });
});

describe("标记与改说明：表单 → 请求 → 交回宿主", () => {
  it("点开关只是开表单，不发请求（提交才是写）", () => {
    renderToggle();
    openForm();
    expect(screen.getByTestId("report-step-known-issue-modal")).not.toBeNull();
    expect(markKnownIssue).not.toHaveBeenCalled();
  });

  it("提交带 project_id / run_id / step_key / row_no / note（谁进路径谁进体由 api 层分）", async () => {
    const onApplied = renderToggle();
    openForm();
    typeNote("网关偶发 500");
    fireEvent.click(screen.getByTestId("report-step-known-issue-ok"));
    await waitFor(() => expect(markKnownIssue).toHaveBeenCalledTimes(1));
    expect(markKnownIssue).toHaveBeenCalledWith({
      project_id: "p1", run_id: "r1", step_key: "post", row_no: 0, note: "网关偶发 500",
    });
    await waitFor(() => expect(onApplied).toHaveBeenCalledTimes(1));
  });

  it("空备注提交 null：标记这个动作本身已经说完主事实，这不是「没填」", async () => {
    renderToggle();
    openForm();
    fireEvent.click(screen.getByTestId("report-step-known-issue-ok"));
    await waitFor(() => expect(markKnownIssue).toHaveBeenCalledTimes(1));
    expect(markKnownIssue.mock.calls[0][0].note).toBeNull();
  });

  it("只空格的备注也提交 null（不把三个空格存成一句说明）", async () => {
    renderToggle();
    openForm();
    typeNote("   ");
    fireEvent.click(screen.getByTestId("report-step-known-issue-ok"));
    await waitFor(() => expect(markKnownIssue).toHaveBeenCalledTimes(1));
    expect(markKnownIssue.mock.calls[0][0].note).toBeNull();
  });

  it("交回宿主的那一行把姓名与时间带全（左树徽标的悬停说明要用它们，丢了就只剩「操作人已不在」）", async () => {
    markKnownIssue.mockResolvedValue(out({
      note: "已提工单 OPS-77", marked_by_name: "李四", marked_at: "2026-12-15T09:30:00",
    }));
    const onApplied = renderToggle();
    openForm();
    typeNote("已提工单");
    fireEvent.click(screen.getByTestId("report-step-known-issue-ok"));
    await waitFor(() => expect(onApplied).toHaveBeenCalledWith("post", 0, {
      step_key: "post", row_no: 0, note: "已提工单 OPS-77",
      marked_by: "u1", marked_by_name: "李四", marked_at: "2026-12-15T09:30:00",
    }));
  });

  it("成功之后表单关掉（表单是手段，留着只会让人再点一次）", async () => {
    renderToggle();
    openForm();
    typeNote("好了");
    fireEvent.click(screen.getByTestId("report-step-known-issue-ok"));
    await waitFor(() => expect(screen.queryByTestId("report-step-known-issue-modal")).toBeNull());
  });

  it("改说明预填已有那句，而不是空着让人重打一遍", () => {
    renderToggle({ mark: mark({ note: "网关抖动" }) });
    fireEvent.click(screen.getByTestId("report-step-known-issue-edit"));
    expect(valueOf("report-step-known-issue-note-input")).toBe("网关抖动");
  });

  it("后端拒绝：表单留在原地、把后端原话贴出来（关掉等于让人重打一遍）", async () => {
    markKnownIssue.mockRejectedValue(new ApiErr("conflict", "这一步不在执行报告里", 404));
    const onApplied = renderToggle();
    openForm();
    typeNote("还是要标");
    fireEvent.click(screen.getByTestId("report-step-known-issue-ok"));
    await waitFor(() => expect(screen.getByTestId("report-step-known-issue-error")).not.toBeNull());
    expect(screen.getByTestId("report-step-known-issue-error").textContent).toContain("这一步不在执行报告里");
    expect(valueOf("report-step-known-issue-note-input")).toBe("还是要标");
    expect(onApplied).not.toHaveBeenCalled();
  });

  it("明细已过保留期：说成「这一步标不了了」，不照抄后端那句讲内部机制的话", async () => {
    markKnownIssue.mockRejectedValue(new ApiErr("archived", "热层明细已过报告保留期", 409));
    renderToggle();
    openForm();
    typeNote("还是要标");
    fireEvent.click(screen.getByTestId("report-step-known-issue-ok"));
    await waitFor(() => expect(screen.getByTestId("report-step-known-issue-error")).not.toBeNull());
    const line = screen.getByTestId("report-step-known-issue-error").textContent ?? "";
    expect(line).toContain("保留期");
    expect(line).not.toContain("热层");
  });

  it("超过上限：说得出「超了多少」，确定钮点不动，且一个字都不发出去", () => {
    renderToggle();
    openForm();
    typeNote("x".repeat(MAX + 1));
    expect(screen.getByTestId("report-step-known-issue-overflow").textContent).toContain(String(MAX));
    expect(disabledOf("report-step-known-issue-ok")).toBe(true);
    fireEvent.click(screen.getByTestId("report-step-known-issue-ok"));
    expect(markKnownIssue).not.toHaveBeenCalled();
  });

  it("输入框不给 maxLength：截断会把「你超了 37 字」这条信息藏起来", () => {
    renderToggle();
    openForm();
    expect(screen.getByTestId("report-step-known-issue-note-input").hasAttribute("maxlength")).toBe(false);
  });
});

describe("撤销：那条带体的 DELETE", () => {
  it("载荷带 project_id / run_id / step_key / row_no，成功交回 null（= 这一行没了）", async () => {
    const onApplied = renderToggle({ mark: mark() });
    fireEvent.click(screen.getByTestId("report-step-known-issue-clear"));
    await waitFor(() => expect(clearKnownIssue).toHaveBeenCalledTimes(1));
    expect(clearKnownIssue).toHaveBeenCalledWith({
      project_id: "p1", run_id: "r1", step_key: "post", row_no: 0,
    });
    await waitFor(() => expect(onApplied).toHaveBeenCalledWith("post", 0, null));
  });

  it("撤销失败：不交回宿主（说明块必须留在原地，否则界面说没了、库里还在）", async () => {
    clearKnownIssue.mockRejectedValue(new ApiErr("network", "网络异常", 0));
    const onApplied = renderToggle({ mark: mark() });
    fireEvent.click(screen.getByTestId("report-step-known-issue-clear"));
    await waitFor(() => expect(clearKnownIssue).toHaveBeenCalledTimes(1));
    expect(onApplied).not.toHaveBeenCalled();
    expect(screen.getByTestId("report-step-known-issue-note")).not.toBeNull();
  });

  it("没做二次确认：这条认定随时能反悔，也随时能重标（插一道确认是把成本摊给每一次正确使用）", () => {
    renderToggle({ mark: mark() });
    fireEvent.click(screen.getByTestId("report-step-known-issue-clear"));
    expect(clearKnownIssue).toHaveBeenCalledTimes(1);
  });
});

describe("左树那枚徽标", () => {
  it("没有标记：什么都不画", () => {
    render(<StepKnownIssueBadge rows={[]} stepKey="post" />);
    expect(screen.queryByTestId("report-step-known-badge")).toBeNull();
  });

  it("标过：画一枚「已知」", () => {
    render(<StepKnownIssueBadge rows={[mark()]} stepKey="post" />);
    expect(screen.getByTestId("report-step-known-badge").textContent).toContain("已知");
  });

  it("这一步有多行被标：树里仍只有一枚（每步一行），但 Tooltip 把每一行都列出来", async () => {
    render(
      <StepKnownIssueBadge
        rows={[mark(), mark({ row_no: 1, note: "这一行也认了" }), mark({ step_key: "other" })]}
        stepKey="post" />,
    );
    const tags = screen.getAllByTestId("report-step-known-badge");
    expect(tags).toHaveLength(1);
    // Tooltip 的标题走 portal，悬停之后才进 DOM（antd 的 tooltip 不预渲染）
    fireEvent.mouseEnter(tags[0]);
    await waitFor(() => expect(document.body.textContent).toContain("这一行也认了"));
    expect(document.body.textContent).toContain("第三方网关偶发 500");
    // 行级的那条也在：节点行显示的是归并状态，行级标记不许在导航里隐身
    expect(document.body.textContent).toContain("这一步有 2 行被认成已知问题");
  });

  it("别的步骤的标记不算到这棵树这一行上", () => {
    render(<StepKnownIssueBadge rows={[mark({ step_key: "other" })]} stepKey="post" />);
    expect(screen.queryByTestId("report-step-known-badge")).toBeNull();
  });
});
