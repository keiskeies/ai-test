/**
 * D496 判据刀（前端那一半）：请求级「前置/后置脚本」必须**存进去、读得回、点在界面上**。
 *
 * 后端已经收口（`schemas.RequestScripts` 存 + `execution/core.run_api` 真执行），但前端
 * `req.ts` 的 `RequestObject` 镜像里没有 `scripts`——按本仓的字段纪律，这句话的意思不是
 * 「少个类型声明」，而是**填了保存静默消失**：pydantic 只丢未声明键，前端少一个编辑器则是
 * 这个能力在界面上压根不存在。MS 的 TEST 签有 `pane-preOperate` / `pane-postOperate`
 * 两个子签，我方此前整块缺席，于是「这条接口要在请求前算个签名」只能整环境地配。
 *
 * 钉的四条：
 * 1. **往返**：`toDraft` → `fromDraft` → `cleanRequest` 逐字一致，脚本正文一个字不丢。
 * 2. **没填过的形状不许漂**：两段都空 ⇒ 请求对象里连 `scripts` 键都不出现（每版快照凭白
 *    多一个空对象是 diff 噪声，与 D400 `path_params`/`timeouts` 同一条）。
 * 3. **关掉的脚本不丢正文**：`enabled:false` 但写了正文 ⇒ 照存。勾掉开关是「先别跑」，
 *    不是「把我写的几十行删了」。
 * 4. **公共脚本引用位不存在**：`run_api` 纯引擎不碰 DB，引用解析不了就是「勾了却不跑」
 *    （D378 那一族）。后端写入口 422，前端连控件都不画——画一个存不进去的下拉是假门。
 *
 * 与 `EnvPanel` 的环境脚本共用词表 `{setup, teardown}`、同一套说明口径与同一个
 * `Input.TextArea` 形态，但**前缀不同**：同一屏可能并存两个编辑器，`data-testid` 撞车会让
 * 定位随机命中（`testIdPrefix` 的既有理由）。
 */
import { beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import RequestEditor, { fromDraft, toDraft } from "./RequestEditor";
import { cleanRequest } from "./req";
import type { RequestObject } from "./req";

function openScriptsTab(): void {
  fireEvent.click(screen.getByRole("tab", { name: /^前后置脚本/ }));
}

/** 受控包装：真实页面（api.tsx / CaseList.tsx）都是 state 驱动，编辑器自己不改值。 */
function Harness({ initial, onChange, prefix, readOnly, showScripts = true }: {
  initial: Partial<RequestObject> | null; onChange?: (v: unknown) => void;
  prefix?: string; readOnly?: boolean; showScripts?: boolean;
}) {
  const [d, setD] = useState(toDraft(initial));
  return <RequestEditor value={d} testIdPrefix={prefix} readOnly={readOnly} showScripts={showScripts}
    onChange={(nd) => { setD(nd); onChange?.(nd); }} />;
}

describe("D496 scripts 序列化往返（§14 硬条款）", () => {
  it("前置脚本：存 → 载 → 存 逐字一致", () => {
    const r: RequestObject = { method: "GET", url: "/x",
      scripts: { setup: { enabled: true, code: "ctx.vars['t'] = sign(ctx.vars)" } } };
    const d = toDraft(r);
    expect(d.scripts.setup).toEqual({ enabled: true, code: "ctx.vars['t'] = sign(ctx.vars)" });
    // 后置那枝没填过 ⇒ 草稿里是干净的空段，不是 undefined（输入框直接绑定，不许判空）
    expect(d.scripts.teardown).toEqual({ enabled: false, code: "" });
    expect(cleanRequest(fromDraft(d)).scripts)
      .toEqual({ setup: { enabled: true, code: "ctx.vars['t'] = sign(ctx.vars)" } });
  });

  it("后置读响应快照那段：只给 teardown 也只落 teardown", () => {
    const src: RequestObject = { method: "POST", url: "/y",
      scripts: { teardown: { enabled: true, code: "ctx.vars['c'] = str(ctx.last_response['status'])" } } };
    const out = cleanRequest(fromDraft(toDraft(src)));
    expect(out.scripts).toEqual({ teardown: { enabled: true,
      code: "ctx.vars['c'] = str(ctx.last_response['status'])" } });
    expect("setup" in (out.scripts ?? {})).toBe(false);
  });

  it("没填脚本：请求对象里连 scripts 键都不出现", () => {
    const out = cleanRequest(fromDraft(toDraft({ method: "GET", url: "/x" })));
    expect("scripts" in out).toBe(false);
    // language 是后端的缺省，前端不替它写：每版请求快照多一个恒定键是 diff 噪声
    const one = cleanRequest(fromDraft(toDraft({ method: "GET", url: "/x",
      scripts: { setup: { enabled: true, code: "x = 1" } } }))).scripts;
    expect(Object.keys((one as unknown as { setup: Record<string, unknown> }).setup).sort())
      .toEqual(["code", "enabled"]);
  });

  it("勾掉开关但留着正文：照存——「先别跑」不等于「把我写的删了」", () => {
    const out = cleanRequest(fromDraft(toDraft({ method: "GET", url: "/x",
      scripts: { setup: { enabled: false, code: "# 暂时停用\nx = 1" } } })));
    expect(out.scripts).toEqual({ setup: { enabled: false, code: "# 暂时停用\nx = 1" } });
  });

  it("只勾启用没写字：这一枝不落（前端与后端写入口同一条门）", () => {
    const out = cleanRequest(fromDraft(toDraft({ method: "GET", url: "/x",
      scripts: { setup: { enabled: true, code: "   " } } })));
    expect("scripts" in out).toBe(false);
  });

  it("历史数据里的 script_id 读得进来，但前端不会再写回去", () => {
    const legacy = { method: "GET", url: "/x",
      scripts: { setup: { enabled: true, code: "", language: "python", script_id: "ps-9" } } };
    const out = cleanRequest(fromDraft(toDraft(legacy as unknown as Partial<RequestObject>)));
    // 引用位解析不了 ⇒ 不许回写（回写就是后端的 422）；正文为空 ⇒ 整枝不落
    expect("scripts" in out).toBe(false);
  });
});

describe("D496 前后置脚本页签", () => {
  beforeEach(() => cleanup());

  it("页签在用例（默认）与前缀不同的两处都画：scripts 挂 request 上，两边存得下", () => {
    const { unmount } = render(<Harness initial={null} />);
    openScriptsTab();
    expect(screen.getByTestId("req-script-setup")).toBeTruthy();
    expect(screen.getByTestId("req-script-teardown")).toBeTruthy();
    unmount();
    render(<Harness initial={null} prefix="case" />);
    openScriptsTab();
    expect(screen.getByTestId("case-script-enabled-setup")).toBeTruthy();
  });

  it("开关与正文写回草稿：前置开着敲正文 → scripts.setup 落地", () => {
    let last: unknown;
    render(<Harness initial={null} onChange={(v) => { last = v; }} />);
    openScriptsTab();
    fireEvent.click(screen.getByTestId("req-script-enabled-setup"));
    fireEvent.change(screen.getByTestId("req-script-code-setup"), { target: { value: "ctx.vars['n'] = '1'" } });
    const d = last as ReturnType<typeof toDraft>;
    expect(d.scripts.setup).toEqual({ enabled: true, code: "ctx.vars['n'] = '1'" });
    expect(cleanRequest(fromDraft(d)).scripts)
      .toEqual({ setup: { enabled: true, code: "ctx.vars['n'] = '1'" } });
  });

  it("计数只算真会跑的分段：勾了没写字不算，写完才算 1", () => {
    render(<Harness initial={null} />);
    expect(screen.getByRole("tab", { name: /^前后置脚本\(0\)/ })).toBeTruthy();
    openScriptsTab();
    fireEvent.click(screen.getByTestId("req-script-enabled-teardown"));
    expect(screen.getByRole("tab", { name: /^前后置脚本\(0\)/ })).toBeTruthy();
    fireEvent.change(screen.getByTestId("req-script-code-teardown"), { target: { value: "x = 1" } });
    expect(screen.getByRole("tab", { name: /^前后置脚本\(1\)/ })).toBeTruthy();
  });

  it("语义说明与后端同尺：前置说「不发请求」，后置说能读 last_response", () => {
    render(<Harness initial={null} />);
    openScriptsTab();
    expect(within(screen.getByTestId("req-script-setup")).getByText(/不发请求/)).toBeTruthy();
    expect(within(screen.getByTestId("req-script-teardown")).getByText(/last_response/)).toBeTruthy();
  });

  it("不传 showScripts 就不画：用例覆盖层（CaseOverlay 七个键）存不下它", () => {
    render(<Harness initial={{ method: "GET", url: "/x",
      scripts: { setup: { enabled: true, code: "x = 1" } } }} showScripts={false} />);
    expect(screen.queryByRole("tab", { name: /^前后置脚本/ })).toBeNull();
    // 序列化侧不受可见性影响：覆盖层本来就不带 scripts，这里只是不画那个存不进去的假页签
    expect(screen.queryByTestId("req-script-setup")).toBeNull();
  });

  it("不画公共脚本引用位：执行核不碰 DB，画了就是存不进去的假门", () => {
    render(<Harness initial={null} />);
    openScriptsTab();
    expect(screen.queryByTestId("req-script-ref-setup")).toBeNull();
    expect(screen.queryByTestId("req-script-ref-teardown")).toBeNull();
    // 反向钉：不许把环境面板那套 testid 抄过来（同屏两个编辑器会撞定位）
    expect(screen.queryByTestId("env-script-enabled-setup")).toBeNull();
  });

  it("只读态：正文与开关都不可改，正文仍看得见", () => {
    render(<Harness readOnly initial={{ method: "GET", url: "/x",
      scripts: { teardown: { enabled: true, code: "x = 1" } } }} />);
    openScriptsTab();
    expect((screen.getByTestId("req-script-enabled-teardown") as HTMLButtonElement)
      .classList.contains("ant-switch-disabled")).toBe(true);
    const box = screen.getByTestId("req-script-code-teardown") as HTMLTextAreaElement;
    expect(box.disabled).toBe(true);
    expect(box.value).toBe("x = 1");
  });
});
