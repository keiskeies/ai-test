// useServerList 的契约：页码模式的四条旧口径必须原样搬过来——
// ① 只有最新一次请求能落库（旧响应成功/失败都不许碰屏幕）；
// ② 失败清行清 total；
// ③ reload 同 query 重取，且要等新请求结算才 resolve（变更后 await 它再关弹窗）；
// ④ onLoaded 只在最新一次成功时调（树与行同批提交的挂点）。
//
// 注意 query 必须 memo 化（引用身份是唯一触发条件）——测试里用 useMemo/常量，
// 与页面用法一致；内联新对象会让 loading 的一次 setState 触发新请求，测试自己先违约。
import { describe, expect, it } from "vitest";
import { useMemo } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useServerList, type ServerListPayload } from "./useServerList";

interface Row { id: string }
type Q = { page: number };

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const p = (ids: string[], total: number | null = ids.length): ServerListPayload<Row> =>
  ({ items: ids.map((id) => ({ id })), total });

const Q1: Q = { page: 1 };

describe("useServerList", () => {
  it("成功落库：rows/total 来自响应，loading 收尾", async () => {
    const { result } = renderHook(() => useServerList<Row, Q>({
      query: Q1, load: async () => p(["a", "b"], 7),
    }));
    await waitFor(() => expect(result.current.rows.map((r) => r.id)).toEqual(["a", "b"]));
    expect(result.current.total).toBe(7);
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("旧响应晚到不许盖新响应（成功/失败两条腿都验）", async () => {
    const slow = deferred<ServerListPayload<Row>>();
    const fast = deferred<ServerListPayload<Row>>();
    const calls: number[] = [];
    const { result, rerender } = renderHook(
      ({ page }: { page: number }) => {
        const query = useMemo<Q>(() => ({ page }), [page]);
        return useServerList<Row, Q>({
          query,
          load: (q) => { calls.push(q.page); return q.page === 1 ? slow.promise : fast.promise; },
        });
      },
      { initialProps: { page: 1 } },
    );
    rerender({ page: 2 }); // 第二次请求在途
    await act(async () => { fast.resolve(p(["new"])); });
    await waitFor(() => expect(result.current.rows.map((r) => r.id)).toEqual(["new"]));
    // 第一次（旧）晚到：成功也一行不碰
    await act(async () => { slow.resolve(p(["old"], 99)); });
    expect(result.current.rows.map((r) => r.id)).toEqual(["new"]);
    expect(result.current.total).toBe(1);
    expect(calls).toEqual([1, 2]);
  });

  it("最新一次失败：清行清 total，error 用映射文案", async () => {
    const { result } = renderHook(() => useServerList<Row, Q>({
      query: Q1,
      load: async () => { throw new Error("boom"); },
      errorText: (e) => "元素列表加载失败：" + (e as Error).message,
    }));
    await waitFor(() => expect(result.current.error).toBe("元素列表加载失败：boom"));
    expect(result.current.rows).toEqual([]);
    expect(result.current.total).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it("reload 同 query 重取，且 resolve 于新请求落库之后", async () => {
    let n = 0;
    const second = deferred<ServerListPayload<Row>>();
    const { result } = renderHook(() => useServerList<Row, Q>({
      query: Q1,
      load: () => (++n === 1 ? Promise.resolve(p(["first"])) : second.promise),
    }));
    await waitFor(() => expect(result.current.rows.map((r) => r.id)).toEqual(["first"]));

    let settled = false;
    let reloadDone: Promise<void> | null = null;
    await act(async () => {
      reloadDone = result.current.reload().then(() => { settled = true; });
      await Promise.resolve();
    });
    expect(settled, "第二次请求还没回来，reload 不许先 resolve").toBe(false);
    await act(async () => { second.resolve(p(["second"])); await reloadDone; });
    expect(settled).toBe(true);
    expect(result.current.rows.map((r) => r.id)).toEqual(["second"]);
  });

  it("enabled=false 不发请求；转 true 后补发一次", async () => {
    let calls = 0;
    const { result, rerender } = renderHook(
      ({ on }: { on: boolean }) => useServerList<Row, Q>({
        query: Q1, enabled: on,
        load: async () => { calls += 1; return p(["a"]); },
      }),
      { initialProps: { on: false } },
    );
    await act(async () => { await Promise.resolve(); });
    expect(calls, "门禁未开时不许发请求").toBe(0);
    expect(result.current.loading).toBe(false);
    rerender({ on: true });
    await waitFor(() => expect(result.current.rows.map((r) => r.id)).toEqual(["a"]));
    expect(calls).toBe(1);
  });

  it("onLoaded 只对最新一次成功调用（旧响应晚到时不许提交树）", async () => {
    const slow = deferred<ServerListPayload<Row>>();
    const fast = deferred<ServerListPayload<Row>>();
    const loaded: number[] = [];
    const { rerender } = renderHook(
      ({ page }: { page: number }) => {
        const query = useMemo<Q>(() => ({ page }), [page]);
        return useServerList<Row, Q>({
          query,
          load: (q) => (q.page === 1 ? slow.promise : fast.promise),
          onLoaded: (q) => { loaded.push(q.page); },
        });
      },
      { initialProps: { page: 1 } },
    );
    rerender({ page: 2 });
    await act(async () => { fast.resolve(p(["new"])); });
    await act(async () => { slow.resolve(p(["old"])); });
    expect(loaded).toEqual([2]);
  });
});
