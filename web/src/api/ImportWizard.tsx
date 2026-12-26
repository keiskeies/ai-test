// 导入向导（§11.4.6，1E T4）：960 模态三步 Steps——①来源（三选一 + 文本/URL/选文件）→
// ②预览（新增/冲突计数 + 逐条策略 跳过/覆盖）→ ③结果（成功n·失败n + 下载错误报告）。
// D26：一期只有 跳过/覆盖 两策略，「新版本」按钮不出现（与版本历史二期打架）。
// 「下载错误报告」= 前端把 errors[] 存 blob，无后端端点。
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Alert, Button, Checkbox, Input, Radio, Select, Space, Steps, Table, Tag, Typography, message,
} from "antd";
import { post } from "./client";
import { METHOD_TAG } from "../theme";
import ModalShell from "../ui/ModalShell";

// 六源与后端 schemas.IMPORT_SOURCES 同源（P0 Phase 2.4 把 jmeter/metersphere 放进来）。
// 这里少一个，后端就多一条永远点不到的路；这里多一个，用户选了就是 422。
export type ImportSource = "openapi3" | "swagger2" | "postman" | "har" | "jmeter" | "metersphere";

export interface PreviewItem {
  name: string;
  method: string;
  path: string;
  request: Record<string, unknown>;
  source_ref: string;
  exists: boolean;
  definition_id: string | null;
}
export interface PreviewOut {
  new_count: number;
  conflict_count: number;
  items: PreviewItem[];
  errors: string[];
}
export interface ImportFailure { name: string; reason: string }
export interface CommitOut {
  ok: boolean; created: number; updated: number; skipped: number;
  failed: number; removed?: number; failures: ImportFailure[];
}

/** 落盘公共手法：任意 blob → <a download> 点击一次即走（api.tsx 的 OpenAPI3 导出共用这份）。 */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** 错误报告落盘：errors + failures 拼文本存 blob 下载（无后端端点）。 */
export function downloadErrorReport(lines: string[], filename = "导入错误报告.txt"): void {
  downloadBlob(new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" }), filename);
}

/** 选文件入口（§11.4.6 的 [拖拽文件] 落成点选）：原生 <input type=file> 真读文本灌进
 *  调用方的 text state——解析/预览/提交流水一行不改，后端零改动。诚实三件：
 *  ①空文件/二进制给一句人话提示，不静默不崩；②maxChars 只对齐后端 schema 已有的约束
 *  （ImportPreviewIn.text 无长度限制故不传；UserImportPreviewIn.text 是 2_000_000 故传它），
 *  不自己发明上限；③选文件覆盖当前文本框——写在按钮旁边的说明里，不静默覆盖。 */
export function FileTextPicker({ testId, maxChars, accept, onText }: {
  testId: string;
  maxChars?: number;
  /** 文件选择器的扩展名过滤。默认是"文本类导入"那一组；接口导入要额外放行 .jmx
   *  （JMX 是 XML，扩展名不在通用组里），但环境/用户导入不该在对话框里看见它。 */
  accept?: string;
  onText: (text: string, filename: string) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);

  async function pick(file: File) {
    const label = "「" + file.name + "」";
    if (file.type.startsWith("image/") || file.type.startsWith("application/pdf")) {
      message.warning(label + "不是文本文件，读不了"); return;
    }
    const content = await file.text();
    // 二进制兜底：浏览器给不出 MIME 时（旧内核/未知扩展名），NUL 字节即二进制
    if (content.includes("\u0000")) { message.warning(label + "看着是二进制，读不了"); return; }
    if (content.trim() === "") { message.warning(label + "是空文件，没读进来"); return; }
    if (maxChars !== undefined && content.length > maxChars) {
      message.error(label + content.length + " 字符，超过后端上限 " + maxChars + "，没读进来"); return;
    }
    onText(content, file.name);
    message.success("已读入 " + label + "，覆盖当前文本框");
  }

  return (
    <Space size={8} wrap data-testid={testId}>
      <Button onClick={() => ref.current?.click()}>选择文件</Button>
      <input ref={ref} type="file" data-testid={testId + "-input"} style={{ display: "none" }}
        accept={accept ?? ".json,.yaml,.yml,.csv,.tsv,.txt"}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void pick(f);
          e.target.value = ""; // 同一个文件连选两次也要触发
        }} />
      <Typography.Text type="secondary" data-testid={testId + "-hint"} className="tp-text-sm">
        选文件会覆盖当前文本框内容
        {maxChars === undefined ? "" : "（上限 " + maxChars + " 字符，与后端一致）"}
      </Typography.Text>
    </Space>
  );
}

export default function ImportWizard({ projectId, open, onClose, onImported, versions }: {
  projectId: string;
  open: boolean;
  onClose: () => void;
  onImported: () => void;
  /** D295：项目 open 版本候选。传了才画「导入到版本」；不传 = 后端落默认版本
   *  （core/versioning.resolve_version_id：open+latest），与「不选也能导」是同一口径。 */
  versions?: { id: string; name: string; latest?: boolean }[];
}) {
  const [step, setStep] = useState(0);
  // 默认选中项目最新版本：导入的 231 条 KBook 接口当初全成了 version_id=NULL 的孤儿，
  // 「全部版本」筛选对它们等于不存在——默认值必须是真版本，不是「无版本」。
  // 版本候选没到（还在取/没权限）时留 undefined，提交不传该键，后端仍落默认版本。
  const [versionId, setVersionId] = useState<string | undefined>(undefined);
  const [source, setSource] = useState<ImportSource>("openapi3");
  const [text, setText] = useState("");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<PreviewOut | null>(null);
  // 冲突条目的策略：索引 -> 是否跳过（缺省 = 覆盖）
  const [skipMap, setSkipMap] = useState<Record<number, boolean>>({});
  const [receipt, setReceipt] = useState<CommitOut | null>(null);
  // 0127 P0-5：导入模式 / 覆盖模块 / 覆盖更新版本 / URL 认证
  const [importMode, setImportMode] = useState<"incrementalMerge" | "fullCoverage">("incrementalMerge");
  const [coverModule, setCoverModule] = useState(false);
  const [updateVersionId, setUpdateVersionId] = useState<string | undefined>(undefined);
  const [urlAuthType, setUrlAuthType] = useState<"none" | "basic" | "bearer">("none");
  const [urlAuthUser, setUrlAuthUser] = useState("");
  const [urlAuthPass, setUrlAuthPass] = useState("");
  const [urlAuthToken, setUrlAuthToken] = useState("");
  const [urlAuthHeaders, setUrlAuthHeaders] = useState("");
  const [urlAuthQuery, setUrlAuthQuery] = useState("");

  const reset = () => {
    setStep(0); setPreview(null); setSkipMap({}); setReceipt(null); setText(""); setUrl("");
    setVersionId((versions ?? []).find((v) => v.latest)?.id);
    setImportMode("incrementalMerge"); setCoverModule(false); setUpdateVersionId(undefined);
    setUrlAuthType("none"); setUrlAuthUser(""); setUrlAuthPass(""); setUrlAuthToken("");
    setUrlAuthHeaders(""); setUrlAuthQuery("");
  };

  // 候选到手（或换项目）就把默认版本落进 state：此前只在 reset 里设，首次打开时
  // versions 还是空数组，选择器会画成「不选」——看着像又一批无版本孤儿。
  useEffect(() => {
    if (!open) return;
    setVersionId((versions ?? []).find((v) => v.latest)?.id);
  }, [open, versions]);

  const counts = useMemo(() => {
    if (!preview) return { fresh: 0, overwrite: 0, skip: 0 };
    let overwrite = 0; let skip = 0;
    preview.items.forEach((it, i) => {
      if (!it.exists) return;
      if (importMode === "incrementalMerge" && skipMap[i]) skip += 1; else overwrite += 1;
    });
    return { fresh: preview.new_count, overwrite, skip };
  }, [preview, skipMap, importMode]);

  function parseJsonMap(raw: string, label: string): Record<string, string> | null | "bad" {
    if (!raw.trim()) return null;
    try {
      const v = JSON.parse(raw) as unknown;
      if (!v || typeof v !== "object" || Array.isArray(v)) {
        message.warning(label + "必须是 JSON 对象（键值都是字符串）");
        return "bad";
      }
      const out: Record<string, string> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = String(val);
      return out;
    } catch {
      message.warning(label + "不是合法 JSON");
      return "bad";
    }
  }

  async function parse() {
    if (!text && !url) { message.warning("先粘贴文本或填 URL"); return; }
    // 「与 URL 二选一」得是真的二选一：两处都填时后端 import_services.py:69 是
    // `text if text is not None else fetch(url)`——静默优先文本。让业主填了 URL 却被
    // 解析了旧文本，等于把口径藏在实现里；当场说清楚比猜他要哪个便宜。
    if (text.trim() && url.trim()) {
      message.warning("文本框和 URL 二选一：两处都填了，请先清空其中一个");
      return;
    }
    // URL 认证配置（文本源不发送；只有填了 URL 才带上）
    let urlAuth: Record<string, unknown> | undefined;
    if (url.trim()) {
      const headers = parseJsonMap(urlAuthHeaders, "附加请求头");
      if (headers === "bad") return;
      const query = parseJsonMap(urlAuthQuery, "附加查询参数");
      if (query === "bad") return;
      if (urlAuthType === "basic" && (!urlAuthUser.trim() || !urlAuthPass)) {
        message.warning("Basic 认证需要填写用户名和密码"); return;
      }
      if (urlAuthType === "bearer" && !urlAuthToken.trim()) {
        message.warning("Bearer 认证需要填写 Token"); return;
      }
      const hasAny = urlAuthType !== "none" || headers !== null || query !== null;
      if (hasAny) {
        urlAuth = {
          headers, query, auth_type: urlAuthType,
          ...(urlAuthType === "basic" ? { username: urlAuthUser, password: urlAuthPass } : {}),
          ...(urlAuthType === "bearer" ? { token: urlAuthToken } : {}),
        };
      }
    }
    setBusy(true);
    try {
      const p = await post<PreviewOut>("/api-import-preview", {
        project_id: projectId, source, ...(text ? { text } : { url }),
        ...(urlAuth ? { url_auth: urlAuth } : {}),
      });
      setPreview(p); setSkipMap({}); setStep(1);
    } catch { /* toast 在 client */ } finally { setBusy(false); }
  }

  async function commit() {
    if (!preview) return;
    setBusy(true);
    try {
      const items = preview.items.map((it, i) => ({
        name: it.name, method: it.method, path: it.path, request: it.request,
        // 新条目恒建（skip 只属于冲突条目）；冲突条目按逐条勾选（D26：无「新版本」）
        // fullCoverage：忽略逐条 skip，命中键一律覆盖（与后端一致）。
        strategy: it.exists && importMode === "incrementalMerge" && skipMap[i] ? "skip" : "overwrite",
        ...(it.definition_id ? { definition_id: it.definition_id } : {}),
      }));
      const r = await post<CommitOut>("/api-import-commit", {
        project_id: projectId, items,
        // 不选就不传：后端 resolve_version_id 会落项目默认版本，与新建接口同一口径。
        ...(versionId ? { version_id: versionId } : {}),
        mode: importMode,
        cover_module: importMode === "fullCoverage" && coverModule,
        ...(updateVersionId ? { update_version_id: updateVersionId } : {}),
      });
      setReceipt(r); setStep(2);
      if (r.ok) message.success("导入成功 " + (r.created + r.updated) + " 条");
      // 成功刷列表；失败（整批回滚）也刷一次——让界面与「一行没动」的口径当面对得上
      onImported();
    } catch { /* toast 在 client */ } finally { setBusy(false); }
  }

  const reportLines = useMemo(() => {
    const out: string[] = [];
    if (preview) out.push(...preview.errors);
    if (receipt) out.push(...receipt.failures.map((f) => f.name + "：" + f.reason));
    return out;
  }, [preview, receipt]);

  // P0-6「未保存离开」拦截。口径只有一条：**有没有一份已经做好、却还没落库的决定**。
  //
  // 脏 = step === 1（已解析出预览、还没点导入）。这一屏上摆着的是真决定：逐条冲突的
  // 跳过/覆盖勾选（skipMap）与导入到哪个版本（versionId），点一次导入就写进库；没点就
  // 关，这份名单整个没了，而 200 条冲突里手工勾出来的那十几条尤其贵，重做要重走一遍
  // 「解析 → 逐条看 → 勾」。
  //
  // step === 2 不拦：那里 receipt 已经落库（:180 `setReceipt(r); setStep(2)`），
  // 关它丢不了任何东西。拦一个「已经保存完了」的界面是骗人，比不拦更糟——
  // 用户点了「放弃修改」会以为自己把刚导入的又撤回了。
  //
  // step === 0 也不算，包括「粘了一大段文本」那一种。三条理由：
  // ① 成本不对称。step 0 的文本有两个来路：选文件（FileTextPicker，重选一次 = 一次点击）
  //    与从别处粘（原文还在那儿，Ctrl+V 一次）。这一屏上没有任何 step 1 那种「只有点过
  //    导入才存在」的判断，重做的代价是秒级。
  // ② 离开确认的文案是**冻结**的公共件那一句：「关闭后这次编辑不会保存，重新打开会回到
  //    上次保存的内容」（ui/ModalShell.tsx:74）。step 0 上它是假的——文本框本来就没有
  //    「上次保存的内容」，只选了个协议源、填了个 URL 的人更是没做过任何他称之为「编辑」
  //    的事。给一个说谎的确认框，成本是让这个确认框整体贬值：被没改过的界面拦过一次的人，
  //    下次真丢东西时同样直接点「放弃修改」。
  // ③ 于是判据落在「有没有结构化结果 + 未落库的决策」上，而不是「有没有敲过字」：
  //    preview / skipMap / versionId 三者只在 step >= 1 同时成立，与 step === 1 等价。
  const dirty = step === 1;

  return (
    <ModalShell title="导入" open={open} size="xl" centered onCancel={() => { reset(); onClose(); }}
      dirty={dirty}
      data-testid="import-wizard"
      footer={step === 2 ? [
        <Button key="dl" data-testid="iw-download" disabled={reportLines.length === 0}
          onClick={() => downloadErrorReport(reportLines)}>下载错误报告</Button>,
        <Button key="close" type="primary" data-testid="iw-close" onClick={() => { reset(); onClose(); }}>关闭</Button>,
      ] : step === 1 ? [
        <Button key="back" data-testid="iw-back" onClick={() => setStep(0)}>上一步</Button>,
        <Button key="go" type="primary" data-testid="iw-commit" loading={busy}
          disabled={!preview || preview.items.length === 0} onClick={() => void commit()}>导入</Button>,
      ] : [
        <Button key="parse" type="primary" data-testid="iw-parse" loading={busy} onClick={() => void parse()}>解析</Button>,
      ]}
    >
      <Steps current={step} items={[{ title: "来源" }, { title: "预览" }, { title: "结果" }]}
        style={{ marginBottom: 16 }} />

      {step === 0 && (
        <Space direction="vertical" style={{ width: "100%" }} size={12}>
          {/* 六个 Radio 在 960 模态里会顶满一行，让它换行而不是挤成两行高的截断标签。 */}
          <Radio.Group data-testid="iw-source" value={source} onChange={(e) => setSource(e.target.value)}>
            <Space wrap size={12}>
              <Radio value="openapi3">OpenAPI3</Radio>
              <Radio value="swagger2">Swagger2</Radio>
              <Radio value="postman">Postman</Radio>
              <Radio value="har">HAR（浏览器录制）</Radio>
              <Radio value="jmeter">JMeter（JMX）</Radio>
              <Radio value="metersphere">MeterSphere（导出包）</Radio>
            </Space>
          </Radio.Group>
          <Input.TextArea data-testid="iw-text" rows={10} value={text} className="tp-mono"
            placeholder="粘贴文档文本（OpenAPI3/Swagger2/Postman/HAR/MeterSphere 是 JSON，JMeter 是 XML；与 URL 二选一）" onChange={(e) => setText(e.target.value)} />
          {/* 后端 ImportPreviewIn.text 无长度限制——前端照实不设限 */}
          <FileTextPicker testId="iw-file" accept=".json,.yaml,.yml,.jmx,.txt" onText={(t) => setText(t)} />
          <Input data-testid="iw-url" value={url} placeholder="或填文档 URL（后端代拉：5s 超时 / 2MB 上限）"
            onChange={(e) => setUrl(e.target.value)} />
          {(versions?.length ?? 0) > 0 && (
            <Space size={8} data-testid="iw-version-row">
              <Typography.Text>导入到版本</Typography.Text>
              <Select data-testid="iw-version" style={{ minWidth: 200 }} allowClear
                placeholder="项目默认版本"
                value={versionId}
                onChange={(v) => setVersionId(v)}
                options={versions!.map((v) => ({
                  value: v.id, label: v.latest ? v.name + "（最新）" : v.name,
                }))} />
              <Typography.Text type="secondary" className="tp-text-sm">
                新增接口挂到这个版本；{importMode === "fullCoverage" ? "覆盖既有接口并改挂到该版本" : "覆盖既有接口不改它的版本"}
              </Typography.Text>
            </Space>
          )}
          <Space direction="vertical" size={4} data-testid="iw-mode-row">
            <Radio.Group data-testid="iw-mode" value={importMode}
              onChange={(e) => setImportMode(e.target.value)}>
              <Space wrap size={12}>
                <Radio value="incrementalMerge">增量合并</Radio>
                <Radio value="fullCoverage">全量覆盖</Radio>
              </Space>
            </Radio.Group>
            <Typography.Text type="secondary" className="tp-text-sm">
              {importMode === "incrementalMerge"
                ? "冲突条目按下方逐条勾选（默认覆盖，可勾选跳过）。"
                : "忽略逐条跳过，命中的既有接口一律覆盖。"}
            </Typography.Text>
            {importMode === "fullCoverage" && (
              <Space direction="vertical" size={2}>
                <Checkbox data-testid="iw-cover-module" checked={coverModule}
                  onChange={(e) => setCoverModule(e.target.checked)}>
                  覆盖模块（本次未出现的接口移入回收站）
                </Checkbox>
                <Typography.Text type="secondary" className="tp-text-sm">
                  作用范围是归属模块；本向导未选模块时为根 / 未分类。
                </Typography.Text>
              </Space>
            )}
            {(versions?.length ?? 0) > 0 && (
              <Space size={8} data-testid="iw-version-update-row">
                <Typography.Text>覆盖更新版本</Typography.Text>
                <Select data-testid="iw-version-update" style={{ minWidth: 200 }} allowClear
                  placeholder="保持既有接口原版本"
                  value={updateVersionId}
                  onChange={(v) => setUpdateVersionId(v ?? undefined)}
                  options={versions!.map((v) => ({
                    value: v.id, label: v.latest ? v.name + "（最新）" : v.name,
                  }))} />
              </Space>
            )}
          </Space>
          <Space direction="vertical" size={4} data-testid="iw-url-auth">
            <Typography.Text>URL 认证（仅填 URL 时生效）</Typography.Text>
            <Space wrap size={8}>
              <Select data-testid="iw-url-auth-type" style={{ width: 150 }} value={urlAuthType}
                onChange={(v) => setUrlAuthType(v)}
                options={[
                  { value: "none", label: "无认证" },
                  { value: "basic", label: "Basic" },
                  { value: "bearer", label: "Bearer Token" },
                ]} />
              {urlAuthType === "basic" && (
                <>
                  <Input data-testid="iw-url-auth-user" style={{ width: 150 }} placeholder="用户名"
                    value={urlAuthUser} onChange={(e) => setUrlAuthUser(e.target.value)} />
                  <Input data-testid="iw-url-auth-pass" style={{ width: 150 }} placeholder="密码"
                    type="password" value={urlAuthPass} onChange={(e) => setUrlAuthPass(e.target.value)} />
                </>
              )}
              {urlAuthType === "bearer" && (
                <Input data-testid="iw-url-auth-token" style={{ width: 260 }} placeholder="Token"
                  type="password" value={urlAuthToken} onChange={(e) => setUrlAuthToken(e.target.value)} />
              )}
            </Space>
            <Input data-testid="iw-url-auth-headers" placeholder='附加请求头 JSON，如 {"X-Key":"abc"}'
              value={urlAuthHeaders} onChange={(e) => setUrlAuthHeaders(e.target.value)} />
            <Input data-testid="iw-url-auth-query" placeholder='附加查询参数 JSON，如 {"env":"dev"}'
              value={urlAuthQuery} onChange={(e) => setUrlAuthQuery(e.target.value)} />
          </Space>
        </Space>
      )}

      {step === 1 && preview && (
        <>
          <Space style={{ marginBottom: 8 }} wrap>
            <Typography.Text data-testid="iw-counts">
              新增 {counts.fresh} · 覆盖 {counts.overwrite} · 跳过 {counts.skip}
            </Typography.Text>
            <Button size="small" data-testid="iw-skip-all"
              onClick={() => setSkipMap(Object.fromEntries(preview.items.map((it, i) => [i, it.exists])))}>全跳过</Button>
            <Button size="small" data-testid="iw-overwrite-all" onClick={() => setSkipMap({})}>全覆盖</Button>
          </Space>
          {/* preview 判重不含回收站行，commit 门槛含（import_services name_taken 连回收站一并算）：
              占名条目预览报「新增」提交却被拒，任一失败整批回滚——门槛差异要在提交前说清。 */}
          <Typography.Text type="secondary" data-testid="iw-recycle-note" className="tp-text-sm"
            style={{ display: "block", marginBottom: 8 }}>
            「新增」以现有接口判重：回收站里的接口同样占名，占名条目提交会被拒且整批回滚，请先清理回收站同名接口。
          </Typography.Text>
          {preview.errors.length > 0 && (
            <Alert type="warning" showIcon style={{ marginBottom: 8 }} data-testid="iw-errors"
              message={"解析告警 " + preview.errors.length + " 条（字段被忽略/降级，或整条丢弃，逐条见明细）"}
              description={<ul style={{ margin: 0, paddingLeft: 18 }}>
                {preview.errors.map((e, i) => <li key={i}>{e}</li>)}
              </ul>} />
          )}
          <Table<PreviewItem> size="small" rowKey={(_r, i) => String(i)} dataSource={preview.items}
            pagination={false} scroll={{ y: 320 }}
            columns={[
              { title: "名称", dataIndex: "name", ellipsis: true },
              { title: "方法", dataIndex: "method", width: 90,
                render: (v: string) => <Tag className="tp-method-tag" color={METHOD_TAG[v] ?? "default"}>{v}</Tag> },
              { title: "路径", dataIndex: "path", ellipsis: true, className: "tp-mono" },
              // 176 = 最坏内容「跳过（不勾 = 覆盖）」：8 全角字 ×14 = 112 + " = " ≈ 15，
              // 加勾选框 16 + 标签左右 padding 8×2、格子 padding 8×2 ≈ 175 → 8 倍数取 176。
              { title: "冲突", width: 176, render: (_v, _r, i) => (
                _r.exists
                  ? <Checkbox data-testid={"iw-skip-" + i} checked={!!skipMap[i]}
                      disabled={importMode === "fullCoverage"}
                      onChange={(e) => setSkipMap({ ...skipMap, [i]: e.target.checked })}>
                      跳过（不勾 = 覆盖）
                    </Checkbox>
                  : <Typography.Text type="secondary">无 → 新增</Typography.Text>
              ) },
            ]} />
        </>
      )}

      {step === 2 && receipt && (
        <Space direction="vertical" style={{ width: "100%" }} size={12}>
          <Typography.Text data-testid="iw-receipt" className="tp-text-lg">
            {receipt.ok
              ? <>成功 {receipt.created + receipt.updated} · 失败 {receipt.failed}
                  （新增 {receipt.created} · 覆盖 {receipt.updated} · 跳过 {receipt.skipped}
                  {(receipt.removed ?? 0) > 0 ? " · 移入回收站 " + receipt.removed : ""}）</>
              : <>成功 0 · 失败 {receipt.failed}——整批已回滚，现有接口一行未动</>}
          </Typography.Text>
          {reportLines.length > 0 && (
            <Alert type={receipt.ok ? "warning" : "error"} showIcon data-testid="iw-report"
              message={reportLines.length + " 条问题明细（可用左下角按钮下载）"}
              description={<ul style={{ margin: 0, paddingLeft: 18, maxHeight: 240, overflow: "auto" }}>
                {reportLines.map((l, i) => <li key={i}>{l}</li>)}
              </ul>} />
          )}
        </Space>
      )}
    </ModalShell>
  );
}
