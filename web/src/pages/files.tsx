// 文件管理（D195）：项目文件库。目录树复用 ModuleTree；文件上传/下载走 /files/* 独立路由。
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert, Button, Card, Drawer, Input, Modal, Select, Space, Switch, Tag, Tooltip, Typography,
  message,
} from "antd";
import DrawerShell from "../ui/DrawerShell";
import MasterDetailRow from "../ui/MasterDetail";
import { useNarrowLayout } from "../ui/useNarrowLayout";
import {
  DeleteOutlined, DownloadOutlined, EditOutlined, FileTextOutlined, LayoutGridOutlined, PlusOutlined,
  ReloadOutlined, UndoOutlined, UnorderedListOutlined, UserOutlined,
} from "../ui/icons";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import AdminTable from "../ui/AdminTable";
import type { AdminTableProps } from "../ui/AdminTable";
import ListPanel from "../ui/ListPanel";
import EmptyState from "../ui/EmptyState";
import RowActions from "../ui/RowActions";
import type { RowActionItem, RowOperatorItem } from "../ui/RowActions";
import { rowSelBatch } from "../ui/batchMenu";
import { useRowSelect } from "../ui/useRowSelect";
import { announceBatch, exportRowsCsv, runEach } from "../shared/batchRun";
import ModuleTree, { type ModNode } from "../api/ModuleTree";
import { useAuth } from "../auth/store";
import { useNavigate } from "react-router-dom";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr } from "../api/client";
import {
  fileApi, fmtSize, type FileEntry, type FileRelevanceCase, type FileVersion, type FolderNode,
  type RepositoryCommit,
} from "../api/filelib";
import { fmtTime } from "../shared/timefmt";
import { ListPager } from "../shared/listPagination";
import { ListToolbar, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import { applyColumnPrefs, emptyFilter, isFilterEmpty } from "../shared/listFilters";
import type { ColumnChoice, FilterDoc } from "../shared/listFilters";
import ModalShell from "../ui/ModalShell";

// D222：列设置面板（列表七列，操作列不在内）。「目录」列是左树的镜像展示，可以藏。
// D728：对齐 MeterSphere 文件管理的 10 列（AUDIT-DOM §2.7：文件名 / 文件类型 / 文件路径 /
// 描述 / 标签 / 创建人 / 更新人 / 创建时间 / 更新时间 / 操作）。首屏只留 5 个数据列
// （文件名 / 文件类型 / 文件路径 / 更新时间 + 操作），其余 5 个 P2 字段进列设置默认收起：
// 勾选 72 + 170 + 88 + 130 + 118 + 130 = 708 ≤ 1280 档 .ant-table-content 实测 724px。
const FILE_COL_CHOICES: ColumnChoice[] = [
  { key: "name", label: "文件名" },
  { key: "mime", label: "文件类型" },
  { key: "path", label: "文件路径" },
  { key: "desc", label: "描述", defaultHidden: true },
  { key: "tags", label: "标签", defaultHidden: true },
  { key: "creator", label: "创建人", defaultHidden: true },
  { key: "updater", label: "更新人", defaultHidden: true },
  { key: "created", label: "创建时间", defaultHidden: true },
  { key: "upd", label: "更新时间" },
];

function toModNodes(nodes: FolderNode[]): ModNode[] {
  return nodes.map((n) => ({
    id: n.id, parent_id: n.parent_id, name: n.name, sort: n.sort, status: n.status,
    count: n.file_count, children: toModNodes(n.children),
  }));
}

function flattenFolders(nodes: FolderNode[], depth = 0): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = [];
  for (const n of nodes) {
    out.push({ value: n.id, label: "　".repeat(depth) + n.name });
    out.push(...flattenFolders(n.children, depth + 1));
  }
  return out;
}

function folderNameMap(nodes: FolderNode[], acc: Record<string, string> = {}): Record<string, string> {
  for (const n of nodes) {
    acc[n.id] = n.name;
    folderNameMap(n.children, acc);
  }
  return acc;
}

/** 批量「移动到」里「未分类」这一条选项的**前端哨兵值**：Select 只能装 string，
 *  而真正发给后端的是 null（`folder_id: null` + `folder_set: true`）。不直接把 null 当
 *  option value 是因为 rc-select 对 null/undefined 的处理不作为契约（升级即坏），
 *  而这个区分是数据安全相关的：混成「没选」就会一次误点搬走整批。 */
const UNFILED_TARGET = "__unfiled__";
// 对位 MeterSphere FileMetadataList：操作列 fixed right width 130（三枚圆形图标）。
const FILES_OPS_WIDTH = 130;

// 跨用例类型的引用对象中文名（与后端 filelib.TARGET_TYPES 逐字一致）；词表外的值原样显示。
const RELEVANCE_TARGET_LABEL: Record<string, string> = {
  functional_case: "功能用例",
  bug: "缺陷",
  api_definition: "接口定义",
  api_case: "接口用例",
  scenario: "场景",
  perf_case: "性能用例",
};
const RELEVANCE_TARGET_PATH: Record<string, string> = {
  functional_case: "/functional/cases/",
  bug: "/defects/",
};
const relevanceLabel = (t: string | undefined) => RELEVANCE_TARGET_LABEL[t ?? "functional_case"]
  ?? t ?? "功能用例";

function EditModal({ open, projectId, row, folders, onClose, onSaved }: {
  open: boolean;
  projectId: string;
  row: FileEntry | null;
  folders: FolderNode[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [folderId, setFolderId] = useState<string | null>(null);
  const [loadJar, setLoadJar] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !row) return;
    setName(row.name); setDescription(row.description ?? "");
    setTags(row.tags); setFolderId(row.folder_id);
    setLoadJar(Boolean(row.load_jar)); setErr(null);
  }, [open, row]);

  async function submit(): Promise<void> {
    if (!row || !name.trim()) { message.warning("文件名必填"); return; }
    setBusy(true); setErr(null);
    try {
      await fileApi.update(row.id, {
        project_id: projectId, name: name.trim(), description, tags,
        folder_id: folderId, folder_set: true, load_jar: loadJar,
      });
      message.success("已保存");
      onSaved(); onClose();
    } catch (e) {
      if (e instanceof ApiErr) setErr(e.message);
    } finally { setBusy(false); }
  }

  return (
    <ModalShell open={open} onCancel={onClose} centered size="md" destroyOnHidden
      title="编辑文件" okText="保存" cancelText="取消"
      okButtonProps={{ loading: busy, "data-testid": "file-save" }} onOk={() => void submit()}>
      <Space direction="vertical" size={10} style={{ width: "100%" }}>
        <div>
          <Typography.Text strong>名称</Typography.Text>
          <Input maxLength={255} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <Typography.Text strong>目录</Typography.Text>
          <Select allowClear style={{ width: "100%" }} value={folderId ?? undefined}
            placeholder="未分类" onChange={(v) => setFolderId(v ?? null)} options={flattenFolders(folders)} />
        </div>
        <div>
          <Typography.Text strong>描述</Typography.Text>
          <Input.TextArea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div>
          <Typography.Text strong>标签</Typography.Text>
          <Select mode="tags" style={{ width: "100%" }} value={tags} onChange={setTags}
            tokenSeparators={[",", "，"]} placeholder="回车创建标签" />
        </div>
        <Space size={8}>
          <Typography.Text strong>加载 JAR</Typography.Text>
          <Switch data-testid="file-load-jar" checked={loadJar} onChange={setLoadJar} />
          <Typography.Text type="secondary" className="tp-text-sm">
            对齐 MS loadJar：标记为 JAR 依赖文件（供脚本/插件引用）
          </Typography.Text>
        </Space>
        {err && <Alert type="error" showIcon message={err} />}
      </Space>
    </ModalShell>
  );
}

export function FilesList() {
  const { project, user } = useAuth();
  const nav = useNavigate();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canUpload = can(perms, "file:file:create");
  const canUpdate = can(perms, "file:file:update");
  const canDelete = can(perms, "file:file:delete");
  const canFolderCreate = can(perms, "file:folder:create");
  const canFolderDelete = can(perms, "file:folder:delete");
  // D733：≤1200px 左树收成抽屉入口（口径同 api / scenes / functionalCases）。
  const narrow = useNarrowLayout();
  const [treeDrawerOpen, setTreeDrawerOpen] = useState(false);

  const [tree, setTree] = useState<FolderNode[]>([]);
  const [recycledFolders, setRecycledFolders] = useState<FolderNode[]>([]);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [inRecycled, setInRecycled] = useState(false);
  // D1101：列表 / 缩略图两种画法共用同一份 rows、筛选与页码（切换不重新取数）。
  const [viewMode, setViewMode] = useState<"list" | "grid">("list");
  const [shownRecycled, setShownRecycled] = useState(false);
  const [rows, setRows] = useState<FileEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [current, setCurrent] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState<number | null>(null);
  const [kwDraft, setKwDraft] = useState("");
  const [keyword, setKeyword] = useState("");
  // D222：高级搜索条件 + 列偏好（键 file，与后端 view_type 同字）。条件与目录树、
  // 关键词、回收站开关并行（后端同一个 WHERE），不是替代关系。
  const [advFilter, setAdvFilter] = useState<FilterDoc>(emptyFilter());
  /** D417：空态要说「是被筛空的还是真没有」，判据只能有一套——轴与列表请求逐条对齐，
   *  读**已提交**值（kwDraft 是草稿）。目录不在里面：它是位置，标题本来就说「这个目录」。 */
  const isFiltered = Boolean(keyword) || !isFilterEmpty(advFilter);
  const [colPref, setColPref] = useColumnPrefs("file", FILE_COL_CHOICES.map((c) => c.key));
  // 勾选列全站统一（2026-12-11）：resetKey 只收筛选与视图，**不收页码**——翻页不该丢勾选。
  const sel = useRowSelect<FileEntry>({
    rows, getId: (r) => r.id, testIdPrefix: "file",
    resetKey: [pid, selected ?? "", keyword, inRecycled ? "recycled" : "normal",
      JSON.stringify(advFilter)].join("|"),
  });
  const [batchBusy, setBatchBusy] = useState(false);
  const [edit, setEdit] = useState<FileEntry | null>(null);
  const [purge, setPurge] = useState<FileEntry | null>(null);
  const [purgeName, setPurgeName] = useState("");
  const [purging, setPurging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  // D639 ⑥：版本历史 + 用例反向引用。列宽预算已顶格（892≤894），两个入口都走抽屉，
  // 不加列。versionTarget/relevanceTarget 同一时间只开一个（都从行操作进）。
  const [versionTarget, setVersionTarget] = useState<FileEntry | null>(null);
  const [versions, setVersions] = useState<FileVersion[] | null>(null);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [versionsError, setVersionsError] = useState<string | null>(null);
  const [relevanceTarget, setRelevanceTarget] = useState<FileEntry | null>(null);
  const [relevance, setRelevance] = useState<FileRelevanceCase[] | null>(null);
  const [relevanceLoading, setRelevanceLoading] = useState(false);
  const [relevanceError, setRelevanceError] = useState<string | null>(null);
  const versionInputRef = useRef<HTMLInputElement>(null);
  // 0132：我的文件过滤 / 详情抽屉（缩略图 + 前后切换）/ Git 仓库模块面板
  const [mineOnly, setMineOnly] = useState(false);
  const [detailTarget, setDetailTarget] = useState<FileEntry | null>(null);
  const [thumbUrl, setThumbUrl] = useState<string | null>(null);
  const [thumbErr, setThumbErr] = useState<string | null>(null);
  const [detailJarBusy, setDetailJarBusy] = useState(false);
  const [repoOpen, setRepoOpen] = useState(false);
  const [repoMode, setRepoMode] = useState<"folder" | "new">("folder");
  const [repoFolderId, setRepoFolderId] = useState<string | null>(null);
  const [repoName, setRepoName] = useState("");
  const [repoPath, setRepoPath] = useState("");
  const [repoUser, setRepoUser] = useState("");
  const [repoToken, setRepoToken] = useState("");
  const [repoDesc, setRepoDesc] = useState("");
  const [repoBusy, setRepoBusy] = useState(false);
  const [repoErr, setRepoErr] = useState<string | null>(null);
  const [repoBranches, setRepoBranches] = useState<string[]>([]);
  const [repoMsg, setRepoMsg] = useState<string | null>(null);
  const [repoBranch, setRepoBranch] = useState<string>("");
  const [repoGitPath, setRepoGitPath] = useState("");
  const [repoCommits, setRepoCommits] = useState<RepositoryCommit[] | null>(null);
  const [repoCommitsErr, setRepoCommitsErr] = useState<string | null>(null);

  const openVersions = useCallback(async (row: FileEntry) => {
    setVersionTarget(row); setVersions(null); setVersionsError(null); setVersionsLoading(true);
    try { setVersions((await fileApi.versions(pid, row.id)).items); }
    catch (e) { setVersionsError(e instanceof ApiErr ? e.message : "版本历史加载失败"); }
    finally { setVersionsLoading(false); }
  }, [pid]);

  const openRelevance = useCallback(async (row: FileEntry) => {
    setRelevanceTarget(row); setRelevance(null); setRelevanceError(null); setRelevanceLoading(true);
    try { setRelevance((await fileApi.relevance(pid, row.id)).items); }
    catch (e) { setRelevanceError(e instanceof ApiErr ? e.message : "用例引用加载失败"); }
    finally { setRelevanceLoading(false); }
  }, [pid]);

  // 上传新版本：同根插新条目（version+1），成功后刷新列表并重开版本抽屉看新链。
  async function onPickVersion(e: React.ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !versionTarget) return;
    try {
      await fileApi.uploadVersion(pid, versionTarget.id, file);
      message.success("已上传新版本");
      await load();
      void openVersions(versionTarget);
    } catch (err) {
      message.error(err instanceof Error ? err.message : "上传新版本失败");
    }
  }

  // 详情抽屉：打开即拉缩略图（仅 image/*）；切前后行时旧对象 URL 必须 revoke，防泄漏。
  const thumbRef = useRef<string | null>(null);
  const openDetail = useCallback(async (row: FileEntry) => {
    setDetailTarget(row); setThumbErr(null); setThumbUrl(null);
    if (thumbRef.current) { URL.revokeObjectURL(thumbRef.current); thumbRef.current = null; }
    if (!(row.blob.mime ?? "").startsWith("image/")) return;
    try {
      const url = await fileApi.blobUrl(pid, row.blob.id);
      thumbRef.current = url;
      setThumbUrl(url);
    } catch (e) {
      setThumbErr(e instanceof Error ? e.message : "缩略图加载失败");
    }
  }, [pid]);
  useEffect(() => () => {
    if (thumbRef.current) URL.revokeObjectURL(thumbRef.current);
  }, []);
  function stepDetail(dir: -1 | 1): void {
    if (!detailTarget) return;
    const idx = rows.findIndex((r) => r.id === detailTarget.id);
    const next = rows[idx + dir];
    if (next) void openDetail(next);
  }

  // Git 仓库模块：配置在目录上（folder），连接/拉取/提交历史都按 folder_id 走。
  async function openRepoModal(): Promise<void> {
    setRepoErr(null); setRepoMsg(null); setRepoBranches([]); setRepoCommits(null);
    setRepoCommitsErr(null);
    const flat = flattenFolders(tree);
    const firstRepo = (() => {
      const walk = (ns: FolderNode[]): FolderNode | null => {
        for (const n of ns) {
          if (n.module_type === "repository") return n;
          const c = walk(n.children ?? []);
          if (c) return c;
        }
        return null;
      };
      return walk(tree);
    })();
    const target = firstRepo ?? null;
    setRepoMode(target ? "folder" : "new");
    setRepoFolderId(target?.id ?? (flat[0]?.value ?? null));
    setRepoPath(target?.repository_path ?? "");
    setRepoUser(target?.repository_username ?? "");
    setRepoToken("");
    setRepoDesc(target?.repository_desc ?? "");
    setRepoName("");
    setRepoBranch("");
    setRepoGitPath("");
    setRepoOpen(true);
  }

  async function saveRepoConfig(thenPull: boolean): Promise<void> {
    if (!repoPath.trim()) { setRepoErr("仓库地址必填（http(s) 或 file:///）"); return; }
    setRepoBusy(true); setRepoErr(null); setRepoMsg(null);
    try {
      let fid = repoFolderId;
      if (repoMode === "new") {
        if (!repoName.trim()) { setRepoErr("新仓库模块名称必填"); setRepoBusy(false); return; }
        const created = await fileApi.createFolder({
          project_id: pid, parent_id: selected, name: repoName.trim(), module_type: "repository",
          repository_path: repoPath.trim(),
          repository_username: repoUser.trim() || null,
          repository_token: repoToken || null,
          repository_desc: repoDesc.trim() || null,
        });
        fid = created.id;
        setRepoFolderId(fid); setRepoMode("folder");
        await loadTree();
      } else {
        if (!fid) { setRepoErr("先选择要配置的仓库模块目录"); setRepoBusy(false); return; }
        await fileApi.updateFolder(fid, {
          project_id: pid, module_type: "repository",
          repository_path: repoPath.trim(), repository_path_set: true,
          repository_username: repoUser.trim() || null, repository_username_set: true,
          ...(repoToken ? { repository_token: repoToken, repository_token_set: true } : {}),
          repository_desc: repoDesc.trim() || null, repository_desc_set: true,
        });
        await loadTree();
      }
      message.success("仓库配置已保存");
      if (thenPull && fid) await runRepoPull(fid);
    } catch (e) {
      setRepoErr(e instanceof ApiErr ? e.message : "仓库配置保存失败");
    } finally { setRepoBusy(false); }
  }

  async function runRepoConnect(): Promise<void> {
    if (!repoPath.trim()) { setRepoErr("仓库地址必填"); return; }
    setRepoBusy(true); setRepoErr(null); setRepoMsg(null); setRepoBranches([]);
    try {
      const out = await fileApi.repoConnect({
        project_id: pid, folder_id: repoFolderId ?? undefined,
        repository_path: repoPath.trim(), repository_username: repoUser.trim() || null,
        repository_token: repoToken || null,
      });
      setRepoBranches(out.branches ?? []);
      setRepoMsg(out.ok
        ? "连接成功，可读分支 " + (out.branches ?? []).length + " 个"
        : (out.message ?? "连接失败"));
    } catch (e) {
      setRepoErr(e instanceof ApiErr ? e.message : "连接测试失败");
    } finally { setRepoBusy(false); }
  }

  async function runRepoPull(fidArg?: string): Promise<void> {
    const fid = fidArg ?? repoFolderId;
    if (!fid) { setRepoErr("先选择要拉取的仓库模块目录"); return; }
    setRepoBusy(true); setRepoErr(null); setRepoMsg(null);
    try {
      const out = await fileApi.repoPull({
        project_id: pid, folder_id: fid, branch: repoBranch || null,
        git_path: repoGitPath.trim() || null,
      });
      setRepoMsg("拉取完成：新导入 " + out.imported + " 个，更新 " + out.updated
        + " 个" + (out.commit_id ? "，提交 " + out.commit_id.slice(0, 12) : ""));
      message.success("仓库已拉取");
      await load(); await loadTree();
      await runRepoCommits(fid);
    } catch (e) {
      setRepoErr(e instanceof ApiErr ? e.message : "拉取失败");
    } finally { setRepoBusy(false); }
  }

  async function runRepoCommits(fidArg?: string): Promise<void> {
    const fid = fidArg ?? repoFolderId;
    if (!fid) { setRepoErr("先选择仓库模块目录"); return; }
    setRepoCommitsErr(null);
    try { setRepoCommits((await fileApi.repoCommits(pid, fid)).items ?? []); }
    catch (e) {
      setRepoCommits(null);
      setRepoCommitsErr(e instanceof ApiErr ? e.message : "提交历史加载失败");
    }
  }

  const loadTree = useCallback(async () => {
    setTreeError(null);
    try {
      const t = await fileApi.folders(pid, inRecycled);
      setTree(t.tree); setRecycledFolders(t.recycled);
    } catch (e) {
      setTree([]); setRecycledFolders([]);
      setTreeError(e instanceof ApiErr ? e.message : "目录树加载失败");
    }
  }, [pid, inRecycled]);
  useEffect(() => { void loadTree(); }, [loadTree]);

  const load = useCallback(async () => {
    setLoading(true); setLoadError(null);
    try {
      const r = await fileApi.list({
        project_id: pid, folder_id: selected ?? undefined, keyword: keyword || undefined,
        recycled: inRecycled, current, size: pageSize, mine: mineOnly || undefined,
        // D222：空条件整个参数不上线（后端把空串读成「没筛选」只是兜底）
        filter: isFilterEmpty(advFilter) ? undefined : JSON.stringify(advFilter),
      });
      setRows(r.items); setTotal(r.total); setShownRecycled(inRecycled);
    } catch (e) {
      setRows([]); setTotal(null);
      setLoadError(e instanceof ApiErr ? e.message : "文件列表加载失败");
    } finally { setLoading(false); }
  }, [pid, selected, keyword, inRecycled, mineOnly, current, pageSize, advFilter]);
  useEffect(() => { void load(); }, [load]);

  // ── 拖拽排序（2026-12-11）：把 fromId 挪到 toId 的位置，整批提交（只传本次可见的行）──
  async function moveTo(fromId: string, toId: string): Promise<void> {
    const ids = rows.map((r) => r.id);
    const from = ids.indexOf(fromId);
    const to = ids.indexOf(toId);
    if (from < 0 || to < 0 || from === to) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    try {
      await fileApi.sort({ project_id: pid, ids });
      await load(); // 以服务端返回的权威序重画
      message.success("顺序已保存");
    } catch { /* toast 已在 client 弹 */ }
  }

  async function onPick(e: React.ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setUploading(true);
    try {
      await fileApi.upload(pid, file, selected);
      message.success("已上传");
      await load(); await loadTree();
    } catch (err) {
      message.error(err instanceof Error ? err.message : "上传失败");
    } finally { setUploading(false); }
  }

  async function download(row: FileEntry): Promise<void> {
    try { await fileApi.download(pid, row.blob); }
    catch (err) { message.error(err instanceof Error ? err.message : "下载失败"); }
  }

  // 行操作收进 RowActions 后，回收/恢复这两个「改状态」的动作各封一个函数，
  // 菜单项只留一行 onClick，渲染处不再摆两枚按钮。
  async function restoreOne(row: FileEntry): Promise<void> {
    await fileApi.restore(pid, row.id); message.success("已恢复");
    await load(); await loadTree();
  }

  async function removeOne(row: FileEntry): Promise<void> {
    await fileApi.remove(pid, row.id); message.success("已放入回收站");
    await load();
  }

  async function submitPurge(): Promise<void> {
    if (!purge) return;
    setPurging(true);
    try {
      await fileApi.purge(pid, purge.id, purgeName);
      message.success("已彻底删除");
      setPurge(null); setPurgeName("");
      await load(); await loadTree();
    } catch { /* toast */ } finally { setPurging(false); }
  }

  const folderNames = folderNameMap(tree);

  /** 批量放入回收站：后端只有单行 /files/{id}/delete，逐条串行发并逐条记账（shared/batchRun.ts）。 */
  function batchRecycle(): void {
    const targets = rows.filter((r) => sel.selected.includes(r.id) && !r.recycled);
    if (!targets.length) return;
    Modal.confirm({
      centered: true,
      title: "把选中的 " + targets.length + " 个文件放入回收站？",
      content: "进入回收站后可恢复，字节不会被物理删除。失败条数与原因会如实播报。",
      okText: "放入回收站", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        setBatchBusy(true);
        try {
          const res = await runEach(targets,
            (r) => fileApi.remove(pid, r.id).then(() => undefined),
            (r) => r.id, (r) => r.name);
          announceBatch(res, "已放入回收站");
          sel.clear();
          await load();
        } finally { setBatchBusy(false); }
      },
    });
  }

  /** 回收站里批量彻底删除：单行 purge 的口径是「把文件名打一遍」，批量不可能逐条打，
   *  所以用**一次总确认**（点名前几个文件 + 明说不可恢复）替代，逐条仍把各自的名字
   *  作为 confirm_name 交给后端复核——不静默硬删。 */
  function batchPurge(): void {
    const targets = rows.filter((r) => sel.selected.includes(r.id));
    if (!targets.length) return;
    const names = targets.slice(0, 3).map((r) => "「" + r.name + "」").join("");
    Modal.confirm({
      centered: true,
      title: "彻底删除选中的 " + targets.length + " 个文件？",
      content: names + (targets.length > 3 ? " 等 " + targets.length + " 个文件" : "")
        + "将从仓库物理删除（若没有其他附件引用，盘上字节也会删除）。"
        + "这一步不可恢复——没有回收站，只能重新上传。",
      okText: "我已确认，彻底删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        setBatchBusy(true);
        try {
          const res = await runEach(targets,
            (r) => fileApi.purge(pid, r.id, r.name).then(() => undefined),
            (r) => r.id, (r) => r.name);
          announceBatch(res, "已彻底删除");
          sel.clear();
          await load(); await loadTree();
        } finally { setBatchBusy(false); }
      },
    });
  }

  /** 无 file:file:delete 的人只有读面：批量动作退化为导出所选（真能点、真出文件），
   *  而不是摆一枚点了就 403 的假删除。 */
  function exportSelected(): void {
    exportRowsCsv(rows.filter((r) => sel.selected.includes(r.id)), cols,
      shownRecycled ? "回收站文件" : "文件");
  }

  // ── F-23(a) 批量「移动到目录」────────────────────────────────────────────────
  // 后端只有单行 PATCH /files/{id}，批量靠 shared/batchRun.ts 那把尺子串行发、逐条记账。
  // targetFolder 用 **undefined 表示「还没选」**，与 null 区分开：null 在这里是一个明确的
  // 目标目录（未分类），不是「没填」。这个区分不是文字游戏——后端 file_update 在
  // folder_set=true 时做的是 `folder_id = payload.folder_id`（filelib/services.py:466，
  // 只校验非空的 id），null 会真的把 e.folder_id 写成 NULL，也就是**把文件落到未分类**。
  // 所以「没选」绝不能混成 null 发出去，否则一次误点=整批文件被搬走。
  const [moveOpen, setMoveOpen] = useState(false);
  const [targetFolder, setTargetFolder] = useState<string | null | undefined>(undefined);
  const [moveBusy, setMoveBusy] = useState(false);
  /** 要动的这几条在**打开弹窗那一刻**定格：确认文案里的「会动几条」与实际发出去的 PATCH
   *  必须同源，否则弹窗写着 3 条、后台发 2 条（或 4 条）就是骗人。表格在弹窗开着时刷不出新行。 */
  const [moveList, setMoveList] = useState<FileEntry[]>([]);

  function openBatchMove(): void {
    // 回收态再挡一道：这一项本来只在非回收站视图渲染，但视图切换与勾选之间可以有时间差。
    const targets = rows.filter((r) => sel.selected.includes(r.id) && !r.recycled);
    // 空选择不静默返回：这条入口只在勾了东西时才画，走到这里还空着说明勾选被别处清了，
    // 什么都不说会让人以为「点了没反应」。
    if (!targets.length) { message.warning("先勾选要移动的文件"); return; }
    setTargetFolder(undefined); setMoveList(targets); setMoveOpen(true);
  }

  async function runBatchMove(): Promise<void> {
    if (targetFolder === undefined) { message.warning("先选目标目录"); return; }
    if (!moveList.length) { message.warning("先勾选要移动的文件"); return; }
    const destName = targetFolder === null ? "未分类" : folderNames[targetFolder] ?? "所选目录";
    setMoveBusy(true);
    try {
      const res = await runEach(moveList,
        (r) => fileApi.update(r.id, { project_id: pid, folder_id: targetFolder, folder_set: true })
          .then(() => undefined),
        (r) => r.id, (r) => r.name);
      // 播报带目标目录名：把 30 条移出他们正在看的目录后，列表刷完这些行就"消失"了，
      // 只说「已移动 30 条」会让人以为文件被删了。部分成功由 announceBatch 原话说，
      // 它自带「成功 N 条，失败 M 条（第一条为什么）」，这里不接管、更不许美化。
      announceBatch(res, "已移动到「" + destName + "」");
      setMoveOpen(false);
      sel.clear();
      await load(); await loadTree(); // 目录列与左树徽标都随目录变动，两处都要重取
    } finally { setMoveBusy(false); }
  }

  /** 批量「移动到」只在非回收站给（F-23a）：回收站里的文件先恢复才谈得上位置，
   *  给一个对回收态文件改目录的入口是假功能——用户点了会以为搬完了，实际它还在回收站。 */
  const batchMoveItem: RowActionItem = {
    key: "move", label: "移动到", testId: "file-batch-move", onClick: () => openBatchMove(),
  };

  // 「导出所选」是回收站里唯一不给删除权的人也能用的批量动作（不是点了就 403 的假删除）。
  const batchExportItem: RowActionItem = {
    key: "export", label: "导出所选", testId: "file-batch-export", onClick: exportSelected,
  };
  /** 0132：批量 ZIP 下载——真正的打包在后端（/files/download-zip），前端只收字节流。 */
  async function downloadSelectedZip(): Promise<void> {
    const ids = rows.filter((r) => sel.selected.includes(r.id)).map((r) => r.id);
    if (!ids.length) { message.warning("先勾选要下载的文件"); return; }
    setBatchBusy(true);
    try {
      await fileApi.downloadZip(pid, ids);
      message.success("已打包下载 " + ids.length + " 个文件");
    } catch (e) {
      message.error(e instanceof Error ? e.message : "打包下载失败");
    } finally { setBatchBusy(false); }
  }
  const batchZipItem: RowActionItem = {
    key: "zip", label: "打包下载 ZIP", testId: "file-batch-zip",
    onClick: () => void downloadSelectedZip(),
  };

  /** 批量入口（2026-12-11）：收进行首竖排 ⋮ 的菜单，不再在表上方插一条横条。
   *  回收站视图里勾选只能走到「彻底删除」，所以两套动作按当前视图分开给。
   *  F-23(a)：非回收站那套里「移动到」按 file:file:update 放，无该位整项不渲染
   *  （全站口径：点不画的入口比置灰更诚实）。 */
  const batchMenu = rowSelBatch(sel.bulk, shownRecycled
    ? (canDelete
      ? [{ key: "purge", label: "批量彻底删除", danger: true, testId: "file-batch-purge", onClick: batchPurge }]
      : [batchExportItem])
    : [
      batchZipItem,
      ...(canUpdate ? [batchMoveItem] : []),
      ...(canDelete
        ? [{ key: "recycle", label: "批量放入回收站", danger: true, testId: "file-batch-recycle", onClick: batchRecycle }]
        : [batchExportItem]),
    ],
    "file-batch-bar", batchBusy);

  // D728 列宽账（对齐 MS 10 列；首屏默认只显示 5 个数据列 + 操作）：
  // 勾选 72 + 文件名 170 + 文件类型 88 + 文件路径 130 + 更新时间 118 + 操作 130 = 708，
  // ≤ 1280 档 .ant-table-content 实测 clientWidth 724。可见数值列 506 < 800，不触发
  // AdminTable 的 --tp-table-min 保底宽度（tableMinWidth 要 sum≥800 才设）。其余 5 列
  // 默认收起、可在列设置里开；全开时按同一条 tableMinWidth 保底横滚。
  const cols: NonNullable<AdminTableProps<FileEntry>["columns"]> = [
    { title: "文件名", key: "name", dataIndex: "name", width: 170, render: (v: string, r) => (
      <Typography.Link onClick={() => void download(r)}>{v}</Typography.Link>) },
    { title: "文件类型", key: "mime", width: 88, render: (_: unknown, r: FileEntry) => (
      <Tag>{r.blob.mime.split("/").pop() || "file"}</Tag>) },
    // FileEntry 后端出参没有独立 path 字段（FileEntryOut 无 path），这里用「目录/文件名」派生：
    // 目录名只来自左树（folderNameMap 收的是全层级名字），跨级时只能看到叶子目录名。
    // NEEDS SHARED：后端补 path 后再改用之。
    { title: "文件路径", key: "path", width: 130, render: (_, r: FileEntry) => (
      r.folder_id ? `${folderNames[r.folder_id] ?? "—"}/${r.name}` : `未分类/${r.name}`) },
    { title: "描述", key: "desc", width: 160, defaultHidden: true, render: (_, r: FileEntry) => r.description || "—" },
    { title: "标签", key: "tags", dataIndex: "tags", width: 160, defaultHidden: true, render: (v: string[]) => (
      v.length ? v.map((t) => <Tag key={t}>{t}</Tag>) : "—") },
    { title: "创建人", key: "creator", width: 100, defaultHidden: true, render: (_, r: FileEntry) => r.created_by_name ?? "—" },
    // NEEDS SHARED：FileEntryOut 尚未出 updated_by_name（只有 created_by_name）；
    // 后端补字段前这里如实画「—」，不拿 updated_at 反推人。
    { title: "更新人", key: "updater", width: 100, defaultHidden: true, render: (_, r: FileEntry) => (
      (r as unknown as { updated_by_name?: string | null }).updated_by_name ?? "—") },
    { title: "创建时间", key: "created", width: 130, defaultHidden: true, render: (_, r: FileEntry) => (
      <Typography.Text type="secondary" className="tp-text-sm">
        {fmtTime(r.created_at, { seconds: false }) ?? "—"}
      </Typography.Text>) },
    { title: "更新时间", key: "upd", width: 118, render: (_, r) => (
      <Typography.Text type="secondary" className="tp-text-sm">
        {fmtTime(r.updated_at, { seconds: false }) ?? "—"}
      </Typography.Text>) },
    // 对位 MeterSphere FileMetadataList：操作列 fixed right width 130，三枚圆形图标——
    // 详情（查看）/ 下载 / 删除，编辑、版本历史、用例引用与上传新版本仍收在 ⋯ 菜单。
    // 回收站行同样走圆形图标：恢复（primary）/ 彻底删除（danger）。
    { title: "操作", key: "ops", width: FILES_OPS_WIDTH, fixed: "right", render: (_, r) => {
      if (r.recycled) {
        const ops: RowOperatorItem[] = [
          ...(canUpdate ? [{
            key: "restore", label: "恢复", icon: <UndoOutlined />, tone: "primary" as const,
            testId: "files-restore", onClick: () => void restoreOne(r),
          }] : []),
          ...(canDelete ? [{
            key: "purge", label: "彻底删除", icon: <DeleteOutlined />, tone: "danger" as const,
            testId: "files-purge", onClick: () => { setPurge(r); setPurgeName(""); },
          }] : []),
        ];
        return <RowActions testId="files-row-actions" operators={ops} />;
      }
      const ops: RowOperatorItem[] = [
        {
          key: "detail", label: "详情", icon: <FileTextOutlined />, tone: "primary" as const,
          testId: "files-detail", onClick: () => void openDetail(r),
        },
        {
          key: "download", label: "下载", icon: <DownloadOutlined />, tone: "success" as const,
          testId: "files-download", onClick: () => void download(r),
        },
        ...(canDelete ? [{
          key: "del", label: "删除", icon: <DeleteOutlined />, tone: "danger" as const,
          testId: "files-delete", onClick: () => void removeOne(r),
        }] : []),
      ];
      const items: RowActionItem[] = [
        ...(canUpdate ? [{ key: "edit", label: "编辑", testId: "files-edit", onClick: () => setEdit(r) }] : []),
        // D639 ⑥：版本历史 / 用例引用两个只读抽屉入口（列宽预算顶格，不加列）。
        { key: "versions", label: "版本历史", testId: "files-versions", onClick: () => void openVersions(r) },
        { key: "relevance", label: "用例引用", testId: "files-relevance", onClick: () => void openRelevance(r) },
        ...(canUpload ? [{
          key: "newver", label: "上传新版本", testId: "files-upload-version",
          onClick: () => { setVersionTarget(r); versionInputRef.current?.click(); },
        }] : []),
      ];
      return <RowActions testId="files-row-actions" operators={ops} items={items} />;
    } },
  ];

  // D733：左树抽成变量——桌面放 288 列，窄屏放 Drawer，同一份配置。
  const treeNode = (
    <Card size="small">
      {/* D924：MS 文件管理左树第一行是「我的文件」（勾上就是只看自己上传的文件）。
          原来只有工具栏上一枚 Switch，左树里找不到入口；把开关挪到树上与「所有文件」同列，
          工具栏那枚撤掉（同一状态不留两处把手）。窄屏抽屉里放的还是这棵树，入口不丢。 */}
      <button type="button" data-testid="file-tree-mine" aria-pressed={mineOnly}
        className="tp-modtree-recycled tp-filetree-mine"
        onClick={() => { const v = !mineOnly; setMineOnly(v); if (v) setSelected(null); if (inRecycled) setInRecycled(false); setCurrent(1); }}>
        <span className="tp-modtree-folder"><UserOutlined /></span>
        <strong className="tp-modtree-name">我的文件</strong>
      </button>
      <ModuleTree projectId={pid} tree={toModNodes(tree)} recycled={toModNodes(recycledFolders)}
        inRecycled={inRecycled}
        onToggleRecycled={(v) => { setInRecycled(v); setSelected(null); setMineOnly(false); setCurrent(1); }}
        selected={selected} onSelect={(id) => { setMineOnly(false); setSelected(id); setCurrent(1); }}
        onChanged={() => { void loadTree(); void load(); }}
        canManage={canFolderDelete} canCreate={canFolderCreate}
        apiBase="/file-folders" allLabel="所有文件" noun="文件"
          totalCount={total}
        purgeCountKey="purged_folders"
        loadError={treeError}
        countTip="徽标是该目录直属的文件数（不含子目录）"
        deleteHint="目录下还有子目录或文件时会被拒绝（409）；请先移走或回收它们。" />
    </Card>
  );

  // D1101：文件页对齐 MeterSphere FileMetadataList 的两视图切换。两种画法共用同一份
  // rows / 筛选 / 页码，切换只是换壳、不重新取数；默认仍是列表（既有的 10 列与列偏好原样生效）。
  // 空态只有一套文案与主行动：列表走 locale.emptyText，网格放在 .tp-filegrid 里。
  const emptyNode = loadError ? (
    <EmptyState variant="error" title="文件列表没取到" desc="以上方的失败提示为准。"
      primary={<Button size="small" onClick={() => void load()}>重试</Button>} />
  ) : (
    // D417（规范 §8）：空态自带主行动。目录是**位置**不是筛选（标题说的是「这个目录」），
    // 所以不进 isFiltered；关键词与高级条件才是把行挡掉的把手。上传复用隐藏 input
    // 的同一个把手（inputRef.current?.click()），不另起第二条上传路径。
    <EmptyState variant={!shownRecycled && isFiltered ? "filtered" : "first"}
      title={shownRecycled ? "回收站是空的"
        : isFiltered ? "当前筛选下这个目录没有文件"
          : canUpload ? "这个目录还没有文件" : "这个目录还没有文件（你没有上传权限）"}
      primary={shownRecycled ? undefined
        : isFiltered ? (
          <Button size="small" data-testid="file-empty-clear"
            onClick={() => { setKeyword(""); setAdvFilter(emptyFilter()); setCurrent(1); }}>
            清除筛选
          </Button>
        ) : canUpload ? (
          <Button type="primary" icon={<PlusOutlined />} loading={uploading}
            data-testid="file-upload-empty"
            onClick={() => inputRef.current?.click()}>添加文件</Button>
        ) : undefined} />
  );

  // 卡底脚注（页码 + 口径小字）：列表挂 AdminTable 的 cardFooter，网格自己用 .tp-panel-foot
  // 包同样一份内容——两视图的卡底同高、同分页器，不另写一套页码。
  const cardFoot = (
    <div className="tp-cardfoot">
      <Typography.Text type="secondary" className="tp-cardfoot-note tp-text-sm">
        {loadError ? "本次列表加载失败，本行计数不作数" : ""}
        {shownRecycled ? " · 回收站视图" : ""}
        文件按内容去重；附件与仓库共用同一份字节
      </Typography.Text>
      <ListPager current={current} pageSize={pageSize} total={total}
        onPage={setCurrent} onPageSize={(s) => { setPageSize(s); setCurrent(1); }} />
    </div>
  );

  return (
    /* 版式与接口管理页同一套（2026-11-26 统一）：左 = 目录树卡（288，与右卡等高），
       右 = 一张面板卡（工具栏 + 表 + 卡底页码）。此前左树是裸 div、右栏两条工具栏上下叠，
       同一页里长出三种容器。 */
    <div className="tp-fill tp-tree-page">
      {/* D733：两栏口径同 api.tsx——左树整列 + 右列列表面板，白底外壳与带页签页一致。 */}
      <MasterDetailRow
        sideWidth={narrow ? 120 : 288}
        sideStyle={narrow ? { marginBottom: 8 } : undefined}
        resizable={!narrow} sideStorageKey="files.tree.width" projectId={pid}
        dragLabel="调整模块树宽度"
        side={narrow ? (
          <>
            <Button data-testid="files-tree-drawer-open" onClick={() => setTreeDrawerOpen(true)}>模块树</Button>
            <Drawer title="模块树" placement="left" width="min(320px, 90vw)"
              open={treeDrawerOpen} onClose={() => setTreeDrawerOpen(false)} destroyOnHidden>
              {treeNode}
            </Drawer>
          </>
        ) : treeNode}
      >
        <ListPanel toolbar={(<>
          {/* D222：D47-a 三件套（视图保存 / 高级搜索 / 列设置）铺到文件管理页。条件与
              左树目录、快捷搜索、回收站开关并行（后三者是取数/视图轴）。
              一条工具栏：左 = 筛选（含关键词框），右 = 动作（上传/刷新/回收站）。 */}
          <ListToolbar
            projectId={pid} viewType="file"
            filter={advFilter} onFilterChange={(f) => { setAdvFilter(f); setCurrent(1); }}
            allColumns={FILE_COL_CHOICES}
            columnPref={colPref} onColumnPrefChange={setColPref}
            canSaveView canDeleteView
            /* 文件名搜索放 lead（工具栏最前）：它不是"筛选条件之一"，是这一页的主搜索。 */
            lead={(
              <Input.Search allowClear placeholder="文件名/描述" style={{ width: 200 }} value={kwDraft}
                onChange={(e) => setKwDraft(e.target.value)}
                onSearch={() => { setKeyword(kwDraft.trim()); setCurrent(1); }} />
            )}
            extra={(<>
              {/* D1101：列表 / 缩略图两视图切换（MS 文件管理的两枚图标钮）。同一份 rows 与页码，
                  切换只是换壳；用 aria-pressed 表达选中态，不新增第二颗 primary 实心按钮。 */}
              <span className="tp-fileview-switch" role="group" aria-label="文件视图切换">
                <Tooltip title="列表视图">
                  <Button data-testid="files-view-list" aria-label="列表视图"
                    aria-pressed={viewMode === "list"}
                    className={viewMode === "list" ? "tp-fileview-btn--active" : undefined}
                    icon={<UnorderedListOutlined />} onClick={() => setViewMode("list")} />
                </Tooltip>
                <Tooltip title="缩略图视图">
                  <Button data-testid="files-view-grid" aria-label="缩略图视图"
                    aria-pressed={viewMode === "grid"}
                    className={viewMode === "grid" ? "tp-fileview-btn--active" : undefined}
                    icon={<LayoutGridOutlined />} onClick={() => setViewMode("grid")} />
                </Tooltip>
              </span>
              <Tooltip title="刷新"><Button icon={<ReloadOutlined />} aria-label="刷新"
                onClick={() => { void load(); void loadTree(); }} /></Tooltip>
              {/* D924：我的文件开关已挪到左树第一行（file-tree-mine）；此处不再留第二枚。 */}
              {(canFolderCreate || canUpdate) && (
                <Button data-testid="file-repo-open" onClick={() => void openRepoModal()}>Git 仓库</Button>
              )}
              {/* 左树已有「回收站」行时不重复；无模块管理权时左树不画，这里留唯一入口。 */}
              {!canFolderDelete && (
                <Button data-testid="file-recycled" type={inRecycled ? "primary" : "default"}
                  onClick={() => { setInRecycled((v) => !v); setSelected(null); setCurrent(1); }}>
                  {inRecycled ? "退出回收站" : "♻ 回收站"}
                </Button>
              )}
              {canUpload && !inRecycled && (
                <Button type="primary" icon={<PlusOutlined />} loading={uploading}
                  data-testid="file-upload" onClick={() => inputRef.current?.click()}>
                  添加文件
                </Button>
              )}
              <input ref={inputRef} type="file" data-testid="file-input" style={{ display: "none" }} onChange={(e) => void onPick(e)} />
              {/* D639 ⑥a：上传新版本的隐藏 input（行操作「上传新版本」触发，同一个文件选择器） */}
              <input ref={versionInputRef} type="file" data-testid="file-version-input" style={{ display: "none" }} onChange={(e) => void onPickVersion(e)} />
            </>)}
          />
          {/* 批量条（接口页口径）：选中才出现，另起一行，不挤工具栏。回收站视图里勾选
              只能走到「彻底删除」，所以两套动作按当前视图分开给。 */}
          {/* 批量入口已收进行首竖排 ⋮ 的菜单（2026-12-11）：见 batchMenu。 */}
          {loadError && <Alert type="error" showIcon style={{ marginBottom: 12 }} message="文件列表加载失败"
            description={loadError} />}
        </>)}>
        {viewMode === "list" ? (
        <AdminTable<FileEntry> rowKey="id" loading={loading} dataSource={rows} pagination={false}
          dragSort={canUpdate && !inRecycled && rows.length > 1
            ? { rowId: (r) => r.id, onReorder: moveTo, testIdPrefix: "file" } : undefined}
          batchMenu={batchMenu}
          rowSelection={sel.rowSelection}
          locale={{ emptyText: emptyNode }}
          columns={applyColumnPrefs(cols, colPref)}
          cardFooter={cardFoot}
        />
        ) : (
          <>
            <div className="tp-panel-body tp-filegrid" data-testid="file-grid">
              {rows.length === 0 ? (
                loading ? <div className="tp-filegrid-state"><span role="status" aria-live="polite"
                  aria-label="加载中">加载中…</span></div>
                  : <div className="tp-filegrid-state">{emptyNode}</div>
              ) : rows.map((r) => {
                // D1101：MS 缩略图卡 = 类型占位块 + 文件名；不拉图片字节，不让整墙图片请求拖慢列表。
                // 类型字用 MIME 尾段（png/docx/json），与列表的「文件类型」列同一口径。
                const typeLabel = (r.blob.mime.split("/").pop() || "file").toUpperCase();
                const folder = r.folder_id ? (folderNames[r.folder_id] ?? "—") : "未分类";
                return (
                  <button key={r.id} type="button" className="tp-filecard"
                    data-testid={`file-card-${r.id}`} aria-label={`查看 ${r.name} 的详情`}
                    onClick={() => void openDetail(r)}>
                    <span className="tp-filecard__art" aria-hidden>
                      <span className="tp-filecard__type">{typeLabel}</span>
                    </span>
                    <span className="tp-filecard__body">
                      <span className="tp-filecard__name" title={r.name}>{r.name}</span>
                      <span className="tp-filecard__sub">{folder} · {fmtSize(r.blob.size)}</span>
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="tp-panel-foot">{cardFoot}</div>
          </>
        )}
        </ListPanel>
      </MasterDetailRow>

        <EditModal open={edit !== null} projectId={pid} row={edit} folders={tree}
          onClose={() => setEdit(null)} onSaved={() => { void load(); void loadTree(); }} />

        <ModalShell centered open={purge !== null} onCancel={() => { setPurge(null); setPurgeName(""); }}
          size="sm" title="彻底删除文件？" okText="我已确认，彻底删除" cancelText="取消"
          okButtonProps={{ danger: true, disabled: purgeName !== (purge?.name ?? ""), loading: purging }}
          onOk={() => void submitPurge()}>
          <Typography.Paragraph>
            「{purge?.name}」将从仓库物理删除；若没有其他附件引用，盘上字节也会删除。
          </Typography.Paragraph>
          <Input value={purgeName} autoFocus placeholder={purge?.name}
            onChange={(e) => setPurgeName(e.target.value)} />
        </ModalShell>

        {/* F-23(a) 批量移动到目录：目录候选复用本页那一份 tree（与编辑抽屉同一个
            flattenFolders），不另起第二棵目录树、也不新造第三个弹窗体系。 */}
        <ModalShell centered open={moveOpen} size="sm" destroyOnHidden
          onCancel={() => { if (!moveBusy) setMoveOpen(false); }}
          title="移动到目录" okText="移动" cancelText="取消"
          okButtonProps={{ disabled: targetFolder === undefined, loading: moveBusy,
            "data-testid": "file-batch-move-ok" }}
          onOk={() => void runBatchMove()}>
          <Space direction="vertical" size={10} style={{ width: "100%" }}>
            <Typography.Text data-testid="file-batch-move-count">
              将移动 {moveList.length} 个文件。
            </Typography.Text>
            <Select data-testid="file-batch-move-target" allowClear style={{ width: "100%" }}
              value={targetFolder === undefined ? undefined : (targetFolder ?? UNFILED_TARGET)}
              placeholder="选择目标目录"
              // 清空（allowClear）= 退回「还没选」，**不是**「移到未分类」：未分类是一个
              // 要走后端把 folder_id 写成 NULL 的真实目标，一次误点就会把整批文件搬出当前目录，
              // 所以它画成下面 options 里一条点得到的「未分类」，而不是藏在 ✕ 后面。
              // 未选时确认键禁用（见 okButtonProps.disabled）。
              onChange={(v?: string) => setTargetFolder(
                v === undefined ? undefined : v === UNFILED_TARGET ? null : v)}
              options={[
                ...flattenFolders(tree),
                { value: UNFILED_TARGET, label: "未分类" },
              ]} />
            <Typography.Text type="secondary" className="tp-text-sm">
              移动不是删除，文件内容不变；只是它们不再出现在原目录里。
            </Typography.Text>
          </Space>
        </ModalShell>

        {/* D639 ⑥a：版本历史抽屉。列宽预算顶格不加列，入口在行操作「版本历史」。
            三态如实：加载中 / 失败（给重试）/ 取到但只有一版（说明还没传过新版本）。 */}
        <DrawerShell title={"版本历史" + (versionTarget ? "：" + versionTarget.name : "")}
          placement="right" open={versionTarget != null}
          onClose={() => { setVersionTarget(null); setVersions(null); }}
          destroyOnHidden data-testid="file-version-drawer">
          {versionsLoading ? <Typography.Text type="secondary">正在加载…</Typography.Text>
            : versionsError ? (
              <EmptyState variant="error" title="版本历史没取到" desc={versionsError}
                primary={<Button onClick={() => versionTarget && void openVersions(versionTarget)}>重试</Button>} />
            ) : !versions || versions.length === 0 ? (
              /* 单版本文件也有版本行（首版 version=1），走到这里说明取数异常；
                 给「上传新版本」把手而不是干巴巴一句「没有」。 */
              <EmptyState variant="first" title="没有版本记录" desc="这个文件还没有任何版本。"
                primary={canUpload && versionTarget ? (
                  <Button onClick={() => versionInputRef.current?.click()}>上传新版本</Button>
                ) : undefined} />
            ) : (
              <Space direction="vertical" size={10} style={{ width: "100%" }}>
                {versions.map((v) => (
                  <Card key={v.id} size="small" data-testid={"file-version-" + v.version}>
                    <Space style={{ width: "100%", justifyContent: "space-between" }}>
                      <Space>
                        <Typography.Text strong>版本 {v.version}</Typography.Text>
                        {v.is_latest && <Tag color="green">最新</Tag>}
                      </Space>
                      <Typography.Text type="secondary" className="tp-text-sm">
                        {fmtSize(v.size)} · {v.created_by_name ?? "—"} · {fmtTime(v.created_at, { seconds: false }) ?? "—"}
                      </Typography.Text>
                    </Space>
                    {(v.git_branch || v.git_commit_id || v.git_commit_message) && (
                      <Typography.Text type="secondary" className="tp-text-sm">
                        {v.git_branch ? "分支 " + v.git_branch + " · " : ""}
                        {v.git_commit_id ? "提交 " + v.git_commit_id.slice(0, 12) + " · " : ""}
                        {v.git_commit_message ?? ""}
                      </Typography.Text>
                    )}
                  </Card>
                ))}
              </Space>
            )}
        </DrawerShell>

        {/* D639 ⑥b：用例反向引用抽屉。行操作「用例引用」进入；点行跳功能用例详情页。 */}
        <DrawerShell title={"用例引用" + (relevanceTarget ? "：" + relevanceTarget.name : "")}
          placement="right" open={relevanceTarget != null}
          onClose={() => { setRelevanceTarget(null); setRelevance(null); }}
          destroyOnHidden data-testid="file-relevance-drawer">
          {relevanceTarget && (
            <Space style={{ marginBottom: 10 }} wrap>
              {canUpdate && (
                <Button size="small" data-testid="file-relevance-pull"
                  onClick={async () => {
                    if (!relevanceTarget) return;
                    try {
                      const out = await fileApi.pullRelevance(pid, relevanceTarget.id);
                      message.success("已迁移引用：更新 " + out.updated + " 条，合并 " + out.merged + " 条");
                      await openRelevance(relevanceTarget);
                      await load();
                    } catch (e) {
                      message.error(e instanceof ApiErr ? e.message : "PULL 失败");
                    }
                  }}>PULL 到最新版本</Button>
              )}
              <Typography.Text type="secondary" className="tp-text-sm">
                把旧版本的引用迁到最新版本（重复引用会合并）
              </Typography.Text>
            </Space>
          )}
          {relevanceLoading ? <Typography.Text type="secondary">正在加载…</Typography.Text>
            : relevanceError ? (
              <EmptyState variant="error" title="用例引用没取到" desc={relevanceError}
                primary={<Button onClick={() => relevanceTarget && void openRelevance(relevanceTarget)}>重试</Button>} />
            ) : !relevance || relevance.length === 0 ? (
              /* 「没被引用」是真实状态不是欠账：指路去功能用例页挂附件，
                 所以给一个次行动把手（不是 primary——这不是「去创建」的主路径）。 */
              <EmptyState variant="first" title="没有用例引用这个文件"
                desc="在功能用例里把这个文件设为附件后，这里会列出引用它的用例。"
                secondary={<Button onClick={() => nav("/functional/cases")}>去功能用例</Button>} />
            ) : (
              <Space direction="vertical" size={10} style={{ width: "100%" }}>
                {relevance.map((c) => {
                  const targetType = c.target_type ?? "functional_case";
                  const path = RELEVANCE_TARGET_PATH[targetType];
                  const go = () => { if (path) nav(path + c.case_id); };
                  return (
                    <Card key={c.link_id} size="small" hoverable={Boolean(path)}
                      data-testid={"file-relevance-" + c.case_id} onClick={go}>
                      <Space style={{ width: "100%", justifyContent: "space-between" }}>
                        <Space size={6}>
                          <Tag data-testid="file-relevance-target-type">{relevanceLabel(c.target_type)}</Tag>
                          <Typography.Link onClick={(e) => { e.stopPropagation(); go(); }}>
                            {c.case_num != null ? "#" + c.case_num + " " : ""}{c.case_name ?? c.case_id}
                          </Typography.Link>
                        </Space>
                        <Space>
                          {c.case_status === "recycled" && <Tag>已回收</Tag>}
                          {c.file_commit_id && <Tag>提交 {c.file_commit_id.slice(0, 8)}</Tag>}
                          <Typography.Text type="secondary" className="tp-text-sm">引用版本 {c.file_version}</Typography.Text>
                        </Space>
                      </Space>
                    </Card>
                  );
                })}
              </Space>
            )}
        </DrawerShell>

        {/* 0132：文件详情抽屉——图片显示缩略图，其它类型如实说明无缩略图；可前后切换。 */}
        <DrawerShell title={"文件详情" + (detailTarget ? "：" + detailTarget.name : "")}
          placement="right" open={detailTarget != null}
          onClose={() => {
            setDetailTarget(null); setThumbErr(null);
            if (thumbRef.current) { URL.revokeObjectURL(thumbRef.current); thumbRef.current = null; }
            setThumbUrl(null);
          }}
          destroyOnHidden data-testid="file-detail-drawer">
          {detailTarget && (() => {
            const idx = rows.findIndex((r) => r.id === detailTarget.id);
            return (
              <Space direction="vertical" size={10} style={{ width: "100%" }}>
                <Space>
                  <Button size="small" data-testid="file-detail-prev" disabled={idx <= 0}
                    onClick={() => stepDetail(-1)}>上一个</Button>
                  <Button size="small" data-testid="file-detail-next"
                    disabled={idx < 0 || idx >= rows.length - 1} onClick={() => stepDetail(1)}>下一个</Button>
                  <Typography.Text type="secondary" className="tp-text-sm">
                    {idx >= 0 ? (idx + 1) + " / " + rows.length : "不在当前列表中"}
                  </Typography.Text>
                </Space>
                {(detailTarget.blob.mime ?? "").startsWith("image/") ? (
                  thumbErr ? <Alert type="error" showIcon data-testid="file-detail-thumb-error"
                    message={thumbErr} />
                    : thumbUrl
                      ? <img data-testid="file-detail-thumb" src={thumbUrl} alt={detailTarget.name}
                          style={{ maxWidth: "100%", maxHeight: 320, objectFit: "contain" }} />
                      : <Typography.Text type="secondary" className="tp-text-sm">缩略图加载中…</Typography.Text>
                ) : (
                  <Typography.Text type="secondary" className="tp-text-sm" data-testid="file-detail-no-thumb">
                    非图片文件（{detailTarget.blob.mime || "未知类型"}），不生成缩略图。
                  </Typography.Text>
                )}
                <Space direction="vertical" size={4} style={{ width: "100%" }}>
                  <Typography.Text><strong>大小：</strong>{fmtSize(detailTarget.blob.size)}</Typography.Text>
                  <Typography.Text><strong>类型：</strong>{detailTarget.blob.mime || "—"}</Typography.Text>
                  <Typography.Text><strong>目录：</strong>{detailTarget.folder_id
                    ? (folderNames[detailTarget.folder_id] ?? "—") : "未分类"}</Typography.Text>
                  <Typography.Text><strong>上传人：</strong>{detailTarget.created_by_name ?? "—"}</Typography.Text>
                  <Typography.Text><strong>上传时间：</strong>
                    {fmtTime(detailTarget.created_at, { seconds: false }) ?? "—"}</Typography.Text>
                  <Typography.Text><strong>说明：</strong>{detailTarget.description || "—"}</Typography.Text>
                  {(detailTarget.git_branch || detailTarget.git_commit_id) && (
                    <Typography.Text><strong>Git：</strong>
                      {detailTarget.git_branch ?? "—"} · {(detailTarget.git_commit_id ?? "").slice(0, 12)}
                      {detailTarget.git_commit_message ? " · " + detailTarget.git_commit_message : ""}
                    </Typography.Text>
                  )}
                  <Space size={8}>
                    <Typography.Text strong>加载 JAR：</Typography.Text>
                    <Switch size="small" data-testid="file-detail-load-jar"
                      checked={Boolean(detailTarget.load_jar)} disabled={!canUpdate || detailJarBusy}
                      onChange={async (checked) => {
                        setDetailJarBusy(true);
                        try {
                          const out = await fileApi.update(detailTarget.id, {
                            project_id: pid, load_jar: checked,
                          });
                          setDetailTarget({ ...detailTarget, load_jar: out.load_jar ?? checked });
                          setRows((prev) => prev.map((x) => x.id === detailTarget.id
                            ? { ...x, load_jar: out.load_jar ?? checked } : x));
                        } catch { /* toast */ } finally { setDetailJarBusy(false); }
                      }} />
                  </Space>
                </Space>
              </Space>
            );
          })()}
        </DrawerShell>

        {/* 0132：Git 仓库模块配置/连接/拉取/提交历史（目录即仓库模块，仓库 token 只写不读）。 */}
        <ModalShell centered open={repoOpen} size="lg" destroyOnHidden
          onCancel={() => { if (!repoBusy) setRepoOpen(false); }}
          title="Git 仓库模块" footer={null} data-testid="file-repo-modal">
          <Space direction="vertical" size={10} style={{ width: "100%" }}>
            {repoErr && <Alert type="error" showIcon message={repoErr} />}
            {repoMsg && <Alert type="success" showIcon data-testid="file-repo-msg" message={repoMsg} />}
            <Space wrap>
              <Select style={{ width: 150 }} data-testid="file-repo-mode" value={repoMode}
                onChange={(v) => setRepoMode(v)}
                options={[
                  { value: "folder", label: "配置已有目录" },
                  { value: "new", label: "新建仓库模块" },
                ]} />
              {repoMode === "folder" ? (
                <Select style={{ width: 260 }} data-testid="file-repo-folder"
                  placeholder="选择目录" value={repoFolderId ?? undefined}
                  onChange={(v) => {
                    setRepoFolderId(v);
                    const f = flattenFolders(tree).find((x) => x.value === v);
                    void f;
                  }}
                  options={flattenFolders(tree)} />
              ) : (
                <Input style={{ width: 220 }} data-testid="file-repo-name" placeholder="仓库模块名称"
                  value={repoName} onChange={(e) => setRepoName(e.target.value)} />
              )}
            </Space>
            <Input data-testid="file-repo-path" placeholder="仓库地址，如 https://git.example.com/repo.git 或 file:///D:/repo"
              value={repoPath} onChange={(e) => setRepoPath(e.target.value)} />
            <Space wrap>
              <Input style={{ width: 180 }} data-testid="file-repo-username" placeholder="用户名（可空）"
                value={repoUser} onChange={(e) => setRepoUser(e.target.value)} />
              <Input.Password style={{ width: 220 }} data-testid="file-repo-token"
                placeholder="Token / 密码（留空则不修改，已存不回显）"
                value={repoToken} onChange={(e) => setRepoToken(e.target.value)} />
            </Space>
            <Input data-testid="file-repo-desc" placeholder="仓库说明（可空）"
              value={repoDesc} onChange={(e) => setRepoDesc(e.target.value)} />
            <Space wrap>
              <Button loading={repoBusy} data-testid="file-repo-connect"
                onClick={() => void runRepoConnect()}>测试连接</Button>
              <Button loading={repoBusy} data-testid="file-repo-save"
                onClick={() => void saveRepoConfig(false)}>保存配置</Button>
              <Button type="primary" loading={repoBusy} data-testid="file-repo-pull"
                onClick={() => void (repoMode === "new" ? saveRepoConfig(true) : runRepoPull())}>
                保存并拉取</Button>
              <Button loading={repoBusy} data-testid="file-repo-commits"
                onClick={() => void runRepoCommits()}>提交历史</Button>
            </Space>
            <Space wrap>
              <Select style={{ width: 160 }} data-testid="file-repo-branch" allowClear
                placeholder="分支（默认仓库默认分支）" value={repoBranch || undefined}
                onChange={(v) => setRepoBranch(v ?? "")}
                options={repoBranches.map((b) => ({ value: b, label: b }))} />
              <Input style={{ width: 220 }} data-testid="file-repo-git-path"
                placeholder="只拉某个子路径（可空）" value={repoGitPath}
                onChange={(e) => setRepoGitPath(e.target.value)} />
            </Space>
            {repoCommitsErr && <Alert type="error" showIcon message={repoCommitsErr} />}
            {repoCommits && (repoCommits.length === 0
              ? <Typography.Text type="secondary" className="tp-text-sm">还没有拉取记录</Typography.Text>
              : (
                <Space direction="vertical" size={6} style={{ width: "100%" }}
                  data-testid="file-repo-commit-list">
                  {repoCommits.map((c) => (
                    <Card key={c.id} size="small">
                      <Space direction="vertical" size={2}>
                        <Space size={6}>
                          <Typography.Text code>{c.commit_id.slice(0, 12)}</Typography.Text>
                          <Typography.Text>{c.message ?? "（无提交说明）"}</Typography.Text>
                        </Space>
                        <Typography.Text type="secondary" className="tp-text-sm">
                          {c.author ?? "—"} · {fmtTime(c.committed_at, { seconds: false }) ?? "—"}
                        </Typography.Text>
                      </Space>
                    </Card>
                  ))}
                </Space>
              ))}
          </Space>
        </ModalShell>
    </div>
  );
}

export default function FilesPage() {
  const { project } = useAuth();
  return (
    <div data-testid="page-files" className="tp-fill-stack">
      <PageHead title="文件管理"
        desc="项目文件库：目录、文件、标签与内容去重；缺陷/用例附件与仓库共用同一份字节。" />
      <ProjectGate>{project ? <FilesList /> : null}</ProjectGate>
    </div>
  );
}
