// 场景变量/请求头/CSV 数据驱动弹窗（0133，对齐 MS VariableList / VariableImport / CsvFileUpload）。
//
// 三块能力都写进同一份 store 草稿（落库仍靠顶栏保存）：
// 1) 变量 Tab：逐行编辑（类型层沿用 PropsPanel 的 VAR_TYPE 词表：常量/列表/计数器/全局计数器/随机）、
//    批量添加（每行 key=value 或仅 key）、导出 JSON（本仓变量导出形状 {type,name,value}）、
//    从文件导入 JSON（数组或 key→value 对象，同名覆盖、新名追加）；
// 2) 请求头 Tab：场景级公共请求头（store.headers），逐行编辑 + 批量添加；
// 3) CSV 数据驱动 Tab：上传 CSV 文件 → 解析（可配分隔符/引号，见 csvUpload.ts）→
//    预览列/行 → 应用为场景级数据驱动 tree_dataset（清空 = 停用，回单趟）。
import { useMemo, useRef, useState } from "react";
import { Alert, Button, Input, Select, Space, Table, Tabs, Typography, message } from "antd";
import { DeleteOutlined, PlusOutlined } from "../ui/icons";
import ModalShell from "../ui/ModalShell";
import { useSceneStore } from "./store";
import { parseCsv, type CsvParseResult } from "./csvUpload";
import { downloadBlob } from "../api/ImportWizard";

const TYPE_OPTIONS = [
  { value: "", label: "常量" },
  { value: "list", label: "列表" },
  { value: "counter", label: "计数器" },
  { value: "counter_global", label: "全局计数器" },
  { value: "random", label: "随机" },
];
const TYPE_TO_MS: Record<string, string> = {
  "": "CONSTANT", list: "LIST", counter: "COUNTER",
  counter_global: "COUNTER", random: "RANDOM",
};
const MS_TO_TYPE: Record<string, string> = {
  CONSTANT: "", LIST: "list", COUNTER: "counter", RANDOM: "random",
};

/** 每行 `key=value`（只写 key = 空值）；空行忽略。 */
function parsePairs(text: string): [string, string][] {
  const out: [string, string][] = [];
  for (const raw of (text ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const eq = line.indexOf("=");
    if (eq < 0) out.push([line, ""]);
    else out.push([line.slice(0, eq).trim(), line.slice(eq + 1)]);
  }
  return out.filter(([k]) => k !== "");
}

export default function SceneVariablesModal({ open, onClose }: {
  open: boolean;
  onClose: () => void;
}) {
  const readOnly = useSceneStore((s) => s.readOnly);
  const variables = useSceneStore((s) => s.variables);
  const varTypes = useSceneStore((s) => s.varTypes);
  const setVariables = useSceneStore((s) => s.setVariables);
  const setVarTypes = useSceneStore((s) => s.setVarTypes);
  const headers = useSceneStore((s) => s.headers);
  const setHeaders = useSceneStore((s) => s.setHeaders);
  const treeDataset = useSceneStore((s) => s.treeDataset);
  const setTreeDataset = useSceneStore((s) => s.setTreeDataset);
  const scenarioName = useSceneStore((s) => s.scenario?.name ?? "scenario");

  const [tab, setTab] = useState("vars");
  const [varBatch, setVarBatch] = useState("");
  const [hdrBatch, setHdrBatch] = useState("");
  const [importErr, setImportErr] = useState<string | null>(null);
  const varFileRef = useRef<HTMLInputElement | null>(null);

  // CSV 数据驱动：分隔符/引号/文件解析结果
  const [delimiter, setDelimiter] = useState(",");
  const [quote, setQuote] = useState("\"");
  const [csvText, setCsvText] = useState("");
  const [csvName, setCsvName] = useState("");
  const [csvErr, setCsvErr] = useState<string | null>(null);
  const csvRef = useRef<HTMLInputElement | null>(null);
  const parsed = useMemo<CsvParseResult | null>(() => {
    if (!csvText) return null;
    return parseCsv(csvText, { delimiter, quote });
  }, [csvText, delimiter, quote]);

  const entries = Object.entries(variables);

  const writeVar = (i: number, key: string, val: string) => {
    const st = useSceneStore.getState();
    const oldKey = Object.keys(st.variables)[i] ?? "";
    const next = Object.entries(st.variables);
    next[i] = [key, val];
    setVariables(Object.fromEntries(next));
    const t = { ...st.varTypes };
    if (t[oldKey] !== undefined) {
      delete t[oldKey];
      if (key !== "") t[key] = st.varTypes[oldKey];
    }
    setVarTypes(t);
  };
  const writeVarType = (i: number, type: string) => {
    const key = Object.keys(useSceneStore.getState().variables)[i] ?? "";
    const t = { ...useSceneStore.getState().varTypes };
    if (type === "" || type === "constant") delete t[key];
    else t[key] = type;
    setVarTypes(t);
  };
  const removeVar = (i: number) => {
    const st = useSceneStore.getState();
    const oldKey = Object.keys(st.variables)[i] ?? "";
    const next = Object.entries(st.variables);
    next.splice(i, 1);
    setVariables(Object.fromEntries(next));
    const t = { ...st.varTypes };
    delete t[oldKey];
    setVarTypes(t);
  };
  const addVar = () => {
    const st = useSceneStore.getState();
    const base = "var";
    let k = base; let n = 2;
    while (k in st.variables) k = base + n++;
    setVariables({ ...st.variables, [k]: "" });
  };
  const applyVarBatch = () => {
    const pairs = parsePairs(varBatch);
    if (pairs.length === 0) return;
    const st = useSceneStore.getState();
    const next = { ...st.variables };
    for (const [k, v] of pairs) next[k] = v;
    setVariables(next);
    setVarBatch("");
  };
  const exportVars = () => {
    const list = Object.entries(variables).map(([name, value]) => ({
      type: TYPE_TO_MS[varTypes[name] ?? ""] ?? "CONSTANT", name, value, description: "",
    }));
    downloadBlob(new Blob([JSON.stringify(list, null, 2)], { type: "application/json" }),
      scenarioName + ".variables.json");
  };
  const onVarFile = async (file: File | undefined) => {
    setImportErr(null);
    if (!file) return;
    try {
      const parsedJson = JSON.parse(await file.text()) as unknown;
      if (Array.isArray(parsedJson)) {
        const st = useSceneStore.getState();
        const nextVars = { ...st.variables };
        const nextTypes = { ...st.varTypes };
        for (const item of parsedJson) {
          if (!item || typeof item !== "object") continue;
          const row = item as { name?: unknown; value?: unknown; type?: unknown };
          if (typeof row.name !== "string" || row.name.trim() === "") continue;
          nextVars[row.name] = row.value === undefined || row.value === null ? "" : String(row.value);
          const t = MS_TO_TYPE[String(row.type ?? "CONSTANT").toUpperCase()] ?? "";
          if (t) nextTypes[row.name] = t; else delete nextTypes[row.name];
        }
        setVariables(nextVars);
        setVarTypes(nextTypes);
      } else if (parsedJson && typeof parsedJson === "object") {
        const st = useSceneStore.getState();
        const nextVars = { ...st.variables };
        for (const [k, v] of Object.entries(parsedJson as Record<string, unknown>)) {
          if (k.trim() === "") continue;
          nextVars[k] = v === undefined || v === null ? "" : String(v);
        }
        setVariables(nextVars);
      } else {
        setImportErr("变量文件格式不认识：应是 [{name,value,type}] 数组或 {name: value} 对象");
      }
    } catch (e) {
      setImportErr("变量文件解析失败：" + (e instanceof Error ? e.message : String(e)));
    }
  };

  // 请求头
  const hdrEntries = Object.entries(headers);
  const writeHeader = (oldKey: string, key: string, val: string) => {
    const st = useSceneStore.getState();
    const next: Record<string, string> = {};
    let placed = false;
    for (const [k, v] of Object.entries(st.headers)) {
      if (k === oldKey) { next[key] = val; placed = true; }
      else next[k] = v;
    }
    if (!placed) next[key] = val;
    setHeaders(next);
  };
  const removeHeader = (key: string) => {
    const next = { ...useSceneStore.getState().headers };
    delete next[key];
    setHeaders(next);
  };
  const addHeader = () => {
    const st = useSceneStore.getState();
    let k = "Header"; let n = 2;
    while (k in st.headers) k = "Header" + n++;
    setHeaders({ ...st.headers, [k]: "" });
  };
  const applyHdrBatch = () => {
    const pairs = parsePairs(hdrBatch);
    if (pairs.length === 0) return;
    const next = { ...useSceneStore.getState().headers };
    for (const [k, v] of pairs) next[k] = v;
    setHeaders(next);
    setHdrBatch("");
  };

  const onCsvFile = async (file: File | undefined) => {
    setCsvErr(null);
    if (!file) return;
    setCsvName(file.name);
    setCsvText(await file.text());
  };
  const applyCsv = () => {
    if (!parsed || parsed.error) return;
    if (parsed.duplicates.length > 0) {
      setCsvErr("列名重复：" + parsed.duplicates.join("、") + " —— 请先改列头再应用");
      return;
    }
    if (parsed.columns.length === 0) {
      setCsvErr("文件没有可用的列头");
      return;
    }
    setTreeDataset({ columns: parsed.columns, rows: parsed.rows });
    message.success("已应用 CSV 数据驱动：" + parsed.columns.length + " 列 / " + parsed.rows.length + " 行");
  };

  return (
    <ModalShell centered open={open} title="变量管理" size="lg" data-testid="scene-vars-modal"
      onCancel={onClose}
      footer={<Button data-testid="scene-vars-close" onClick={onClose}>关闭</Button>}>
      <Tabs activeKey={tab} onChange={setTab} items={[
        {
          key: "vars", label: <span data-testid="vars-tab-variables">变量</span>, children: (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div data-testid="scene-vars-list" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {entries.map(([k, v], i) => (
                  <Space key={i} size={4} wrap>
                    <Input data-testid={"vars-key-" + i} size="small" style={{ width: 150 }}
                      disabled={readOnly} value={k} placeholder="变量名"
                      onChange={(e) => writeVar(i, e.target.value, v)} />
                    <Input data-testid={"vars-val-" + i} size="small" style={{ width: 180 }}
                      disabled={readOnly} value={v} placeholder="值"
                      onChange={(e) => writeVar(i, k, e.target.value)} />
                    <Select data-testid={"vars-type-" + i} size="small" style={{ width: 110 }}
                      disabled={readOnly} value={varTypes[k] ?? ""} options={TYPE_OPTIONS}
                      onChange={(t) => writeVarType(i, String(t))} />
                    {!readOnly && (
                      <Button size="small" type="text" danger icon={<DeleteOutlined />}
                        data-testid={"vars-del-" + i} onClick={() => removeVar(i)} />
                    )}
                  </Space>
                ))}
                {!readOnly && (
                  <Button size="small" icon={<PlusOutlined />} data-testid="vars-add"
                    onClick={addVar}>加变量</Button>
                )}
              </div>
              {!readOnly && (
                <Space direction="vertical" size={4} style={{ width: "100%" }}>
                  <Typography.Text className="tp-text-sm" type="secondary">
                    批量添加：每行一条 key=value（或只写 key 建空值）
                  </Typography.Text>
                  <Input.TextArea data-testid="vars-batch-input" rows={3} value={varBatch}
                    placeholder={"token=abc\nenv=staging"}
                    onChange={(e) => setVarBatch(e.target.value)} />
                  <Button size="small" data-testid="vars-batch-apply" onClick={applyVarBatch}>批量添加</Button>
                </Space>
              )}
              <Space size={8}>
                <Button size="small" data-testid="vars-export" onClick={exportVars}>导出 JSON</Button>
                {!readOnly && (
                  <>
                    <input ref={varFileRef} type="file" accept=".json,application/json"
                      data-testid="vars-import-file" style={{ display: "none" }}
                      onChange={(e) => { void onVarFile(e.target.files?.[0]); e.target.value = ""; }} />
                    <Button size="small" data-testid="vars-import-btn"
                      onClick={() => varFileRef.current?.click()}>导入 JSON</Button>
                  </>
                )}
              </Space>
              {importErr && <Alert type="warning" showIcon data-testid="vars-import-error" message={importErr} />}
            </div>
          ),
        },
        {
          key: "headers", label: <span data-testid="vars-tab-headers">请求头</span>, children: (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <Typography.Text className="tp-text-sm" type="secondary">
                场景级公共请求头：随每个发出请求的步骤携带；环境级公共请求头在环境配置里。
              </Typography.Text>
              <div data-testid="scene-headers-list" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {hdrEntries.map(([k, v], i) => (
                  <Space key={i} size={4} wrap>
                    <Input data-testid={"hdr-key-" + i} size="small" style={{ width: 180 }}
                      disabled={readOnly} value={k} placeholder="Header 名"
                      onChange={(e) => writeHeader(k, e.target.value, v)} />
                    <Input data-testid={"hdr-val-" + i} size="small" style={{ width: 240 }}
                      disabled={readOnly} value={v} placeholder="值"
                      onChange={(e) => writeHeader(k, k, e.target.value)} />
                    {!readOnly && (
                      <Button size="small" type="text" danger icon={<DeleteOutlined />}
                        data-testid={"hdr-del-" + i} onClick={() => removeHeader(k)} />
                    )}
                  </Space>
                ))}
                {!readOnly && (
                  <Button size="small" icon={<PlusOutlined />} data-testid="hdr-add"
                    onClick={addHeader}>加请求头</Button>
                )}
              </div>
              {!readOnly && (
                <Space direction="vertical" size={4} style={{ width: "100%" }}>
                  <Input.TextArea data-testid="hdr-batch-input" rows={3} value={hdrBatch}
                    placeholder={"X-Trace=1\nX-Tenant=acme"}
                    onChange={(e) => setHdrBatch(e.target.value)} />
                  <Button size="small" data-testid="hdr-batch-apply" onClick={applyHdrBatch}>批量添加</Button>
                </Space>
              )}
            </div>
          ),
        },
        {
          key: "csv", label: <span data-testid="vars-tab-csv">CSV 数据驱动</span>, children: (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <Typography.Text className="tp-text-sm" type="secondary">
                上传 CSV 作为场景级数据驱动：首行=列头，每行=一趟循环（列名占 {"${列名}"}）。
              </Typography.Text>
              <Space wrap size={6}>
                <span className="tp-text-sm">分隔符</span>
                <Select data-testid="csv-delimiter" size="small" style={{ width: 110 }} value={delimiter}
                  disabled={readOnly}
                  options={[
                    { value: ",", label: "逗号 ," },
                    { value: "\t", label: "制表符 Tab" },
                    { value: ";", label: "分号 ;" },
                  ]} onChange={(v) => setDelimiter(String(v))} />
                <span className="tp-text-sm">引号</span>
                <Select data-testid="csv-quote" size="small" style={{ width: 120 }} value={quote}
                  disabled={readOnly}
                  options={[
                    { value: "\"", label: "双引号 \"" },
                    { value: "'", label: "单引号 '" },
                    { value: "", label: "不识别引号" },
                  ]} onChange={(v) => setQuote(String(v))} />
              </Space>
              {!readOnly && (
                <Space size={8}>
                  <input ref={csvRef} type="file" accept=".csv,.tsv,.txt,text/csv"
                    data-testid="csv-file-input" style={{ display: "none" }}
                    onChange={(e) => { void onCsvFile(e.target.files?.[0]); e.target.value = ""; }} />
                  <Button size="small" data-testid="csv-pick" onClick={() => csvRef.current?.click()}>
                    选择 CSV 文件
                  </Button>
                  {csvName && <Typography.Text className="tp-text-sm">{csvName}</Typography.Text>}
                </Space>
              )}
              {parsed?.error && <Alert type="error" showIcon data-testid="csv-error" message={parsed.error} />}
              {csvErr && <Alert type="warning" showIcon data-testid="csv-apply-error" message={csvErr} />}
              {parsed && !parsed.error && (
                <div data-testid="csv-preview">
                  <Typography.Text className="tp-text-sm" type="secondary">
                    {parsed.columns.length} 列 / {parsed.rows.length} 行
                    {parsed.droppedBlank > 0 ? ` · 跳过 ${parsed.droppedBlank} 个空行` : ""}
                    {parsed.padded.length > 0 ? ` · 第 ${parsed.padded.join(",")} 行已补空` : ""}
                    {parsed.overflow.length > 0 ? ` · 第 ${parsed.overflow.join(",")} 行已截断` : ""}
                    {parsed.capped ? " · 超过行数上限已截断" : ""}
                  </Typography.Text>
                  <Table size="small" pagination={false} scroll={{ x: true }}
                    data-testid="csv-preview-table"
                    rowKey={(_, idx) => String(idx)}
                    columns={parsed.columns.map((c, ci) => ({
                      title: c, key: "c" + ci, render: (_: unknown, r: string[]) => r[ci] ?? "",
                    }))}
                    dataSource={parsed.rows} />
                </div>
              )}
              {treeDataset && (
                <Typography.Text className="tp-text-sm" type="secondary" data-testid="csv-current">
                  当前已启用：{treeDataset.columns.length} 列 / {treeDataset.rows.length} 行
                </Typography.Text>
              )}
              {!readOnly && (
                <Space size={8}>
                  <Button size="small" type="primary" data-testid="csv-apply"
                    disabled={!parsed || !!parsed.error || parsed.columns.length === 0}
                    onClick={applyCsv}>应用为数据驱动</Button>
                  <Button size="small" danger data-testid="csv-clear" disabled={!treeDataset}
                    onClick={() => setTreeDataset(null)}>停用数据驱动</Button>
                </Space>
              )}
            </div>
          ),
        },
      ]} />
    </ModalShell>
  );
}
