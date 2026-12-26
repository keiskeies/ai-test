// 快捷调试台（D514）：对位 MeterSphere「测试」视图里那张可随时新建的调试页——先试通，再建接口。
//
// 为什么要独立页，而不是只在接口编辑器里调试：本仓的调试此前只有一条来路——先有接口档案
// （或先点「新建接口」），调试住在编辑抽屉里。想验一个外部地址通不通，得先起一份会进列表的
// 档案，试废了就留在库里当垃圾。这一页把顺序反过来：请求只活在内存里，切走就没了，
// 点「调试」才发真实请求，**只有「另存为接口」才会新增接口定义**。
//
// 为什么是「同一页反复跑」而不是 MS 的「并列开多张」：外壳页签按 pathname 归并
// （layout/shellTabsStore.ts:147-150），同一个路径物理上只能有一张。所以这页的口径是
// 「一次进来可以反复改、反复跑」，页面上不承诺、也不画任何「新开一张」的样子。
//
// 权限口径（§13.0）：整页读的是 api:debug:run 这一枚位，后端调试服务逐请求复核同一枚；
// 缺位整页 locked、一条请求都不打。「另存为接口」另走 api:def:create，缺位不渲染这枚钮
// （无权限的按钮不渲染，不是置灰）。
//
// 落库口径：调试是一次真执行，落的是运行记录（后端不带 subject_definition_id 的调试同样
// save_run，主题记作「临时请求」），**不落接口档案**。所以这一页只有「调试」和「另存为
// 接口」两个动作，页面上不会出现「已保存」这类暗示档案已写的话。
import { useEffect, useRef, useState } from "react";
import { Button, Input, Select, Switch, Typography, message } from "antd";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import EmptyState from "../ui/EmptyState";
import EditorField from "../ui/EditorField";
import ModalShell from "../ui/ModalShell";
import EnvSelect from "../api/EnvPanel";
import RequestEditor, { fromDraft, toDraft } from "../api/RequestEditor";
import type { Draft } from "../api/RequestEditor";
import ProtocolRequestEditor from "../api/ProtocolRequestEditor";
import { protocolIdentity, useProtocols } from "../api/protocols";
import DebugPanel from "../api/DebugPanel";
import type { DebugResult } from "../api/DebugPanel";
import { cleanRequest } from "../api/req";
import { get, post } from "../api/client";
import type { ApiDef } from "../api/api";
import type { ModNode } from "../api/ModuleTree";
import { flatten } from "../shared/moduleTree";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";

/**
 * 「另存为接口」要往档案的 path 列写什么：库里那一列是接口的身份（列表按 method + path 展示），
 * 而调试台手上只有用户敲的完整 URL。口径：剥掉协议与主机（那是环境变量的事，写进 path 会把
 * 同一个接口按域名存成一堆互不相干的档案）、剥掉 ?query 与 #fragment（query 住在请求的参数
 * 表里），保留路径段。只有主机没有路径时是 "/"（后端 path 的 min_length=1，空串会被拒，
 * 而 http://host 这个地址真正的路径本来就是根）。
 */
function pathFromUrl(raw: string): string {
  const u = String(raw ?? "").trim();
  if (!u) return "/";
  const noScheme = u.replace(/^[a-zA-Z][a-zA-Z\d+\-.]*:\/\//, "");
  const slash = noScheme.indexOf("/");
  if (slash < 0) return "/";
  const p = noScheme.slice(slash).split("#")[0].split("?")[0];
  return p === "" ? "/" : p;
}

function QuickDebug() {
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  // 「另存为接口」是写档案，跟调试位是两枚位；模块下拉读的是模块树，第三枚位。
  const canCreate = can(perms, "api:def:create");
  const canModuleRead = can(perms, "api:module:read");

  const { items: protocolItems } = useProtocols(pid);
  const [protocol, setProtocol] = useState("http");
  const isHttp = protocol === "http";
  const [draft, setDraft] = useState<Draft>(() => toDraft());
  const [rawReq, setRawReq] = useState<Record<string, unknown>>({});
  const [envId, setEnvId] = useState<string | null>(null);
  const [result, setResult] = useState<DebugResult | null>(null);
  const [debugging, setDebugging] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  // 另存为接口的三格：名字、归属模块、是否项目内公开。模块表单项只在读得到模块树时画——
  // 画一个空下拉等于说「这项目没有模块」，而真相是我没权限看，两件事不能演成一件。
  const [saveOpen, setSaveOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveName, setSaveName] = useState("");
  const [saveModule, setSaveModule] = useState<string | null>(null);
  const [savePublic, setSavePublic] = useState(true);
  const [moduleOpts, setModuleOpts] = useState<{ value: string; label: string }[]>([]);

  useEffect(() => {
    if (!canModuleRead) return;
    let cancelled = false;
    void (async () => {
      try {
        const out = await get<{ tree: ModNode[]; recycled: ModNode[] }>(
          "/api-modules?project_id=" + encodeURIComponent(pid) + "&include_recycled=true",
          { silent: true });
        // 只吃 tree：recycled 是回收站里的模块，把新建接口挂进回收站是坏数据。
        if (!cancelled) setModuleOpts(flatten(out.tree));
      } catch { /* 取不到就不画这一格（见上面的 state 注释），不谎报「没有模块」 */ }
    })();
    return () => { cancelled = true; };
  }, [pid, canModuleRead]);

  // 换协议时这份草稿对另一条协议没有意义，结果也不该继续挂在屏幕上冒充这次的结果。
  function switchProtocol(next: string): void {
    setProtocol(next);
    setRawReq({});
    setResult(null);
  }

  /** 缺了就发不出去的字段拦在前面：后端只会回一句「配置不合法」，说不出缺的是哪一格。
   *  句子与接口编辑器 persistDefinition 逐字同源——两处问的是同一件事，不该两种说法。 */
  function missingTarget(): string | null {
    if (isHttp) return String(draft.url ?? "").trim() ? null : "URL 必填";
    if (protocolIdentity(protocol, rawReq)) return null;
    return protocol === "tcp" ? "主机与端口必填"
      : protocol === "websocket" ? "地址必填（ws:// 或 wss://）"
      : protocol === "ssh" ? "连接必填（环境「SSH 连接」里的 id）"
      : protocol === "mqtt" ? "连接与主题必填（连接是环境「MQTT 连接」里的 id）"
      : protocol === "amqp" ? "连接必填（环境「AMQP 连接」里的 id）"
      : "数据源必填";
  }

  function requestForRun(): Record<string, unknown> {
    return isHttp
      ? cleanRequest(fromDraft(draft)) as unknown as Record<string, unknown>
      : rawReq;
  }

  async function debug(): Promise<void> {
    const miss = missingTarget();
    if (miss) { message.warning(miss); return; }
    // 一次只许一条在飞：换请求重跑时先把上一条的等待掐掉，否则两条结果会互相覆盖、
    // 而慢的那条后到，屏幕上留下的是过期结论。
    abortRef.current?.abort();
    const ac = new AbortController(); abortRef.current = ac;
    setDebugging(true);
    try {
      const r = await post<DebugResult>("/api-debug", {
        project_id: pid, protocol, request: requestForRun(), env_id: envId,
        // 不带 subject_definition_id：这一页没有宿主接口可挂。后端把这种调试的主题记作
        // 「临时请求」，照样落一条运行记录，所以结果区那枚「查看运行记录」是真链接。
      }, { signal: ac.signal });
      setResult(r);
    } catch (e) {
      // 只认中止这一种：其余异常由 client 统一 toast，这里再报一遍就是同一件事说两遍。
      if (e instanceof DOMException && e.name === "AbortError") {
        message.info("已停止等待：调试请求已中止，后台若仍在执行会继续留在运行记录里");
      }
    } finally {
      if (abortRef.current === ac) abortRef.current = null;
      setDebugging(false);
    }
  }

  function openSave(): void {
    setSaveName("");
    setSaveModule(null);
    setSavePublic(true);
    setSaveOpen(true);
  }

  async function submitSave(): Promise<void> {
    const name = saveName.trim();
    if (!name) { message.warning("接口名必填"); return; }
    const miss = missingTarget();
    if (miss) { message.warning(miss); return; }
    setSaving(true);
    try {
      const request = requestForRun();
      await post<ApiDef>("/api-definitions", {
        project_id: pid, name, protocol,
        method: isHttp ? String(request.method ?? "GET") : "",
        path: isHttp ? pathFromUrl(draft.url) : "",
        request,
        // 没选模块 = 不发这个键，交给后端按默认归属处理（同接口编辑器新建的口径）。
        ...(saveModule ? { module_id: saveModule } : {}),
        project_public: savePublic,
        description: null,
        tags: [],
      });
      message.success("接口已创建");
      setSaveOpen(false);
    } catch { /* client 已 toast */ }
    finally { setSaving(false); }
  }

  return (
    /* D1041：三节纵排对齐 MS 快捷调试——基础信息（URL 行）/ 请求参数（页签区）
       / 响应内容（结果区）。--page 让三枚章节标题都带上 MS 的紫色竖条。 */
    <div className="tp-fill tp-record-editor__main tp-record-editor--page" data-testid="page-api-quick-debug-body">
      {/* 工具条：环境 + 协议 + 两个动作。这一条是固定高，请求编辑器吃剩下的满高。 */}
      <div style={{ flex: "0 0 auto", display: "flex", alignItems: "center",
        gap: "var(--tp-gap-sm)", marginBottom: "var(--tp-gap-md)" }}>
        <Typography.Text className="tp-text-sm" type="secondary">环境</Typography.Text>
        {/* 环境必须在这里可见可改：调试用的就是这一份 envId，看不见等于让人盲调。
            testId 与接口编辑器那两枚分开（同屏可能出现两枚 EnvSelect）。 */}
        <EnvSelect projectId={pid} value={envId} onChange={setEnvId} width={200}
          canManage={can(perms, "env:config:update")}
          canCreate={can(perms, "env:config:create")}
          testId="qd-env-select" manageTestId="qd-env-manage" />
        <Select data-testid="qd-protocol" style={{ width: 160 }} value={protocol}
          onChange={switchProtocol}
          // 未上线的协议照后端下发画出来但点不动（括号里带批次号），不悄悄抹掉。
          options={protocolItems.map((x) => ({
            value: x.value,
            label: x.enabled ? x.label : x.label + "（" + x.batch + "）",
            disabled: !x.enabled,
          }))} />
        <Button type="primary" data-testid="qd-debug" loading={debugging}
          onClick={() => void debug()}>调试</Button>
        {debugging && (
          <Button danger data-testid="qd-debug-stop"
            onClick={() => abortRef.current?.abort()}>停止等待</Button>
        )}
        {/* 写档案的另一枚位：缺 api:def:create 就一个钮都不画（不是置灰）。 */}
        {canCreate && (
          <Button data-testid="qd-save-as" onClick={openSave}>另存为接口</Button>
        )}
      </div>

      <section className="tp-record-editor__pane tp-record-editor__pane--fill">
        <header className="tp-record-editor__pane-head">
          <div>
            <div className="tp-record-editor__pane-title">基础信息</div>
            <div className="tp-record-editor__pane-sub">
              {"URL 与参数里可以写 ${var} 引用环境变量；超时单位毫秒。这一页的内容不入库。"}
            </div>
          </div>
        </header>
        <div className="tp-fill-body tp-record-editor__fill" data-testid="qd-req">
          {isHttp ? (
            <RequestEditor value={draft} onChange={setDraft} fill showScripts
              testIdPrefix="qd"
              tabsHeading="请求参数"
              projectId={pid} canGenerateSample={can(perms, "api:def:read")}
              assertHint="断言为空时调试只发请求、不做校验；建议至少加一条状态码断言。" />
          ) : (
            <>
              <div className="tp-record-editor__pane-title tp-request-editor__tabs-heading"
                data-testid="qd-tabs-heading">请求参数</div>
              <ProtocolRequestEditor protocol={protocol} value={rawReq}
                onChange={setRawReq} testIdPrefix="qd" />
            </>
          )}
        </div>
      </section>

      {/* 钉在下方：结果区自己内部限高滚动，不参与吃满高度那条链，否则会把请求表单压没。 */}
      <section className="tp-record-editor__pane tp-quickdebug__resp" data-testid="qd-resp"
        style={{ flex: "0 0 auto" }}>
        <header className="tp-record-editor__pane-head">
          <div className="tp-record-editor__pane-title">响应内容</div>
        </header>
        <div className="tp-quickdebug__resp-body" data-testid="qd-resp-body">
        {/* 不传 subject：这一页的请求还没挂上任何接口档案名，给 DebugPanel 一个编出来的
            名字就等于是让「让 Pilot 分析」指向一个不存在的对象——所以这里一枚那种钮都不画。
            draftAssertions/onApplyAssertions 只对 HTTP 给：补出来的断言写回的是这份内存草稿。 */}
        <DebugPanel result={result}
          draftAssertions={isHttp ? draft.assertions : undefined}
          onApplyAssertions={isHttp
            ? (rows) => setDraft((d) => ({ ...d, assertions: rows })) : undefined} />
        </div>
      </section>

      <ModalShell centered open={saveOpen} destroyOnHidden size="md"
        title="另存为接口" desc="把眼前这份请求存成一条接口档案；调试本身从不写档案。"
        okText="创建" confirmLoading={saving}
        onOk={() => void submitSave()} onCancel={() => setSaveOpen(false)}>
        <EditorField label="接口名" required>
          <Input data-testid="qd-save-name" maxLength={200} value={saveName}
            // 200 与后端 ApiDefCreateIn.name 的 max_length 同值，超了后端会拒在这里先拒。
            placeholder="列表与详情里显示的名字"
            onChange={(e) => setSaveName(e.target.value)} />
        </EditorField>
        {moduleOpts.length > 0 && (
          <EditorField label="归属模块" hint="留空 = 交给后端按默认归属处理。">
            <Select data-testid="qd-save-module" allowClear style={{ width: "100%" }}
              value={saveModule ?? undefined} placeholder="不选"
              options={moduleOpts}
              onChange={(v: string | undefined) => setSaveModule(v ?? null)} />
          </EditorField>
        )}
        {/* 结构照接口编辑器新建那一行（api.tsx:2054-2061）：左标签 + 说明、右开关，
            这条 CSS 是 space-between，三个并列子体会把它挤成三列（真浏览器实测「项目内公
            开」被竖排折行）。「调试从不写档案」这句已在窗头 desc 说过，这里不再重复一遍。 */}
        <div className="tp-record-editor__switch">
          <div>
            <div className="tp-field-label">项目内公开</div>
            <div className="tp-field-hint">关闭后仅自己与项目管理员可见</div>
          </div>
          <Switch data-testid="qd-save-public" checked={savePublic} onChange={setSavePublic} />
        </div>
      </ModalShell>
    </div>
  );
}

function GatedQuickDebug() {
  const { project, user } = useAuth();
  const perms = patternsForProject(project, user?.is_system_admin);
  if (!can(perms, "api:debug:run")) {
    return (
      <div className="tp-fill" style={{ padding: "var(--tp-gap-lg)" }} data-testid="quickdebug-no-gate">
        <EmptyState variant="locked" testId="quickdebug-no-gate-body"
          title="缺少 api:debug:run 权限，快捷调试不可用"
          desc="快捷调试用的就是这一枚位（后端逐请求复核同一枚），没有旁路；刷新不会改变结论。" />
      </div>
    );
  }
  return <QuickDebug />;
}

export default function ApiQuickDebugPage() {
  return (
    <div data-testid="page-api-quick-debug" className="tp-fill-stack">
      <PageHead title="快捷调试"
        desc="先试通再建接口：这一页的请求只活在内存里，调试只写运行记录，只有「另存为接口」才会新增接口定义。" />
      <ProjectGate><GatedQuickDebug /></ProjectGate>
    </div>
  );
}
