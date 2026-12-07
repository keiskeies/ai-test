// D422.8.1 失败类型列单元格的单测：判定的真身是 failureKindCellText/Tip（纯函数），
// 渲染壳只钉「文本进了 DOM、testid 在位、悬停句挂得上/挂不上」。
// 四条腿对着 failureVocab 的口径一一钉死（词表本身由 failureVocab.contract.test.ts
// 对后端源码契约，这里只钉「本模块没有私藏第二套口径」）：
// - null → 未分类话术逐字（不得画空、不得画「—」暗示无失败）；
// - 词表键 → 中文标签（**正对照**：兜底分支活着不等于主路径死了——
//   没有这条，把 failureKindLabel 换成恒返回未分类也全绿）；
// - 词表外字符串 → 原文透传（宁可生码，不可撒谎）；
// - 空串 → 空串（兜底不是吞空值，口径同 fakeErrorVocab.test.ts 正对照）。
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Tag } from "antd";
import { FailureKindCell, failureKindCellText, failureKindCellTip } from "./failureKindCell";
import StatusDot from "../ui/StatusDot";
import {
  FAILURE_KIND_LABELS, FAILURE_KIND_SUGGESTIONS, FAILURE_UNKNOWN_LABEL,
  FAILURE_UNKNOWN_SUGGESTION,
} from "./failureVocab";

// cleanup 挂钩子而不是散在每条腿最后一行：中途抛红的腿走不到行尾的 cleanup()，
// 于是它的 DOM（含 antd 往 body 里挂的浮层）串进下一例——本文件一度因一处断言
// 写错连带让下一例「getByTestId 匹配到多个元素」，一个真错长成一真一假两个错。
afterEach(cleanup);

describe("failureKindCellText：值 → 展示文本", () => {
  it("null（列值 NULL = 未判定）→ 未分类话术逐字，不是空、不是「—」", () => {
    expect(failureKindCellText(null)).toBe(FAILURE_UNKNOWN_LABEL);
    expect(failureKindCellText(undefined)).toBe(FAILURE_UNKNOWN_LABEL);
  });

  it("正对照：词表内键走中文标签主路径（防「恒回落未分类」的假绿）", () => {
    expect(failureKindCellText("assertion_failed")).toBe(FAILURE_KIND_LABELS.assertion_failed);
    expect(failureKindCellText("timeout")).toBe("超时");
  });

  it("词表外字符串 → 原文透传（后端加键前端没跟上的窗口不撒谎）", () => {
    expect(failureKindCellText("brand_new_kind")).toBe("brand_new_kind");
  });

  it("空串照实空串：兜底不是吞空值", () => {
    expect(failureKindCellText("")).toBe("");
  });
});

describe("failureKindCellTip：值 → 悬停建议", () => {
  it("词表内键 → 该键的建议逐字（正对照：主路径活着）", () => {
    expect(failureKindCellTip("assertion_failed")).toBe(FAILURE_KIND_SUGGESTIONS.assertion_failed);
  });

  it("null → 未分类建议逐字（NULL 桶也要有下一步，不能一片空白）", () => {
    expect(failureKindCellTip(null)).toBe(FAILURE_UNKNOWN_SUGGESTION);
    expect(failureKindCellTip(undefined)).toBe(FAILURE_UNKNOWN_SUGGESTION);
  });

  it("词表外键 → null：没见过这个类型就编不出处置建议（宁缺不编）", () => {
    expect(failureKindCellTip("brand_new_kind")).toBeNull();
  });
});

describe("FailureKindCell：渲染壳", () => {
  it("文本进 DOM、testid 在位；null 值也画出未分类话术（不画空单元格）", () => {
    const { container } = render(<FailureKindCell value="assertion_failed" />);
    expect(screen.getByTestId("run-failure-kind").textContent).toBe(FAILURE_KIND_LABELS.assertion_failed);
    // 「本列不指定色」的结构性证据：整棵子树就是那个 span + 文本，一个部件都不多。
    // 数节点在这里不是偷懒而是最严的口径——Tag/StatusDot/任何包装一旦长出必然多节点；
    // antd Tooltip 收起态**不挂载**任何 DOM（本条跑绿即为证），所以它不影响这个分母。
    // 分母可信度由下一条正对照兜：先证明这把尺子量得到被禁的部件。
    expect(container.querySelectorAll("*")).toHaveLength(1);

    // 两次 render 之间必须 cleanup：render 是往 body 追加，不 cleanup 就有第二个
    // 同 testid 的节点，getByTestId 直接歧义（不是断言失败而是查询失败）。
    cleanup();
    render(<FailureKindCell value={null} />);
    expect(screen.getByTestId("run-failure-kind").textContent).toBe(FAILURE_UNKNOWN_LABEL);
  });

  it("阳性对照：上面那把「零部件」的尺子确实量得到本列禁用的染色部件", () => {
    // 「0 发现」在植入正对照打红之前只是对尺子的假设（本仓常驻教训）。这里把本列
    // 明确禁用的两种染色部件各渲一份，证明 querySelector 的谓词抓得住它们——
    // 否则上一条可能只是「选择器写错」换来的恒绿。
    const { container } = render(
      <div>
        <Tag>断言未通过</Tag>
        <StatusDot tone="error" testId="probe-dot">断言未通过</StatusDot>
      </div>,
    );
    expect(container.querySelector(".ant-tag")).not.toBeNull();
    expect(container.querySelector(".tp-dot")).not.toBeNull();
    expect(container.querySelectorAll("*").length).toBeGreaterThan(1);
  });

  it("悬停 = 「下一步：<建议>」逐字：列上放不下的信息才进 Tooltip", async () => {
    render(<FailureKindCell value="assertion_failed" />);
    fireEvent.mouseEnter(screen.getByTestId("run-failure-kind"));
    await waitFor(() => expect(document.querySelector(".ant-tooltip:not(.ant-tooltip-hidden)")).toBeTruthy());
    // 逐字相等，而不是「包含建议 + 不含标签」：后者是会误伤的断言——timeout 的建议原文
    // 里就带「超时」两字（「…上调步骤/运行的超时上限」），包含式断言会把合法文案判成
    // 「重复列上标签」。相等式一次同时钉住三件事：没重复 label、没塞英文键、没夹私货。
    expect(document.querySelector(".ant-tooltip-inner")?.textContent)
      .toBe("下一步：" + FAILURE_KIND_SUGGESTIONS.assertion_failed);
  });

  it("null 值悬停也有下一步：未分类桶同样给指引（不是只有具名类型才配建议）", async () => {
    render(<FailureKindCell value={null} />);
    fireEvent.mouseEnter(screen.getByTestId("run-failure-kind"));
    await waitFor(() => expect(document.querySelector(".ant-tooltip:not(.ant-tooltip-hidden)")).toBeTruthy());
    expect(document.querySelector(".ant-tooltip-inner")?.textContent)
      .toBe("下一步：" + FAILURE_UNKNOWN_SUGGESTION);
  });

  it("词表外键没有建议 ⇒ 不套 Tooltip：编一句不如没有", () => {
    render(<FailureKindCell value="brand_new_kind" />);
    expect(screen.getByTestId("run-failure-kind").textContent).toBe("brand_new_kind");
    fireEvent.mouseEnter(screen.getByTestId("run-failure-kind"));
    // 上面两条证明这个谓词在同样的挂载方式下抓得到浮层，所以这里的零才是结论。
    expect(document.querySelector(".ant-tooltip")).toBeNull();
  });
});
