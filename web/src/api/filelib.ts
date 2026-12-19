// 文件库 / 附件前端镜像（D195）。上传/下载走独立 router（multipart / 字节流）。
import { get, patch, post } from "./client";
import { getToken } from "./client";

export type FolderNode = {
  id: string;
  parent_id: string | null;
  name: string;
  sort: number;
  status: string;
  module_type?: string;
  repository_path?: string | null;
  repository_username?: string | null;
  repository_desc?: string | null;
  has_repository_token?: boolean;
  file_count: number;
  children: FolderNode[];
};

export type FolderTree = { tree: FolderNode[]; recycled: FolderNode[] };

export type FileBlob = {
  id: string;
  sha256: string;
  size: number;
  mime: string;
  original_name: string;
  created_at?: string | null;
};

export type FileEntry = {
  id: string;
  project_id: string;
  folder_id: string | null;
  name: string;
  description: string | null;
  tags: string[];
  version: number;
  is_latest: boolean;
  recycled: boolean;
  blob: FileBlob;
  load_jar?: boolean;
  git_branch?: string | null;
  git_path?: string | null;
  git_commit_id?: string | null;
  git_commit_message?: string | null;
  created_by: string | null;
  created_by_name: string | null;
  created_at?: string | null;
  updated_at: string | null;
};

export type FilePage = { items: FileEntry[]; total: number | null };

/** D639 ⑥a：版本历史行。对齐 MS FileVersionDTO，但本仓没有 Git 存储，
 *  可观测事实是「谁在什么时候传了哪份内容」——不编造 commit 字段。 */
export type FileVersion = {
  id: string;
  version: number;
  is_latest: boolean;
  name: string;
  size: number;
  mime: string;
  git_branch?: string | null;
  git_commit_id?: string | null;
  git_commit_message?: string | null;
  created_by: string | null;
  created_by_name: string | null;
  created_at: string | null;
};

/** D639 ⑥b：用例反向引用行。case 可能已被回收（status=recycled），如实带出。 */
export type FileRelevanceCase = {
  link_id: string;
  case_id: string;
  target_type?: string;
  case_num: number | null;
  case_name: string | null;
  case_status: string | null;
  file_version: number;
  file_commit_id?: string | null;
};

export type RepositoryConnectOut = {
  ok: boolean;
  branches: string[];
  message: string | null;
};

export type RepositoryCommit = {
  id: string;
  folder_id: string;
  commit_id: string;
  message: string | null;
  author: string | null;
  committed_at: string | null;
  created_at: string | null;
};

export type RepositoryPullOut = {
  ok: boolean;
  folder_id: string;
  branch: string | null;
  commit_id: string | null;
  commit_message: string | null;
  imported: number;
  updated: number;
};

export type AttachmentTargetType = "bug" | "functional_case" | "ui_scenario";

export type Attachment = {
  id: string;
  target_type: AttachmentTargetType;
  target_id: string;
  role: "attachment" | "richtext";
  display_name: string | null;
  blob: FileBlob;
  created_by: string | null;
  created_by_name: string | null;
  created_at: string | null;
};

function qs(q: Record<string, unknown>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === null || v === "") continue;
    sp.append(k, String(v));
  }
  const s = sp.toString();
  return s ? "?" + s : "";
}

const enc = encodeURIComponent;

async function rawFetch(path: string, init: RequestInit): Promise<Response> {
  const tok = getToken();
  const headers = new Headers(init.headers);
  if (tok) headers.set("Authorization", "Bearer " + tok);
  return fetch("/api/v1" + path, { ...init, headers, credentials: "include" });
}

export const fileApi = {
  folders: (projectId: string, includeRecycled = false) =>
    get<FolderTree>("/file-folders/tree" + qs({
      project_id: projectId, include_recycled: includeRecycled || undefined })),
  createFolder: (body: { project_id: string; parent_id?: string | null; name: string; sort?: number;
                         module_type?: string; repository_path?: string | null;
                         repository_username?: string | null; repository_token?: string | null;
                         repository_desc?: string | null }) =>
    post<FolderNode>("/file-folders", body),
  updateFolder: (id: string, body: { project_id: string; name?: string; sort?: number;
                                     parent_id?: string | null; parent_set?: boolean;
                                     module_type?: string;
                                     repository_path?: string | null; repository_path_set?: boolean;
                                     repository_username?: string | null; repository_username_set?: boolean;
                                     repository_token?: string | null; repository_token_set?: boolean;
                                     repository_desc?: string | null; repository_desc_set?: boolean }) =>
    patch<FolderNode>("/file-folders/" + enc(id), body),
  deleteFolder: (projectId: string, id: string) =>
    post<{ ok: boolean }>("/file-folders/" + enc(id) + "/delete",
      { project_id: projectId, folder_id: id }),
  restoreFolder: (projectId: string, id: string) =>
    post<FolderNode>("/file-folders/" + enc(id) + "/restore",
      { project_id: projectId, folder_id: id }),
  purgeFolder: (projectId: string, id: string, confirmName: string) =>
    post<{ ok: boolean; purged_folders: number }>("/file-folders/" + enc(id) + "/purge",
      { project_id: projectId, folder_id: id, confirm_name: confirmName }),

  list: (q: { project_id: string; folder_id?: string; unfiled_only?: boolean;
              keyword?: string; recycled?: boolean; mine?: boolean;
              /** D222：高级搜索条件（JSON 串，形状见 backend shared/filter_registry） */
              filter?: string; current: number; size: number }) =>
    get<FilePage>("/files" + qs(q)),
  get: (projectId: string, id: string) =>
    get<FileEntry>("/files/" + enc(id) + qs({ project_id: projectId })),
  update: (id: string, body: { project_id: string; name?: string; description?: string | null;
                               tags?: string[]; folder_id?: string | null; folder_set?: boolean;
                               load_jar?: boolean }) =>
    patch<FileEntry>("/files/" + enc(id), body),
  /** 列表拖拽排序（2026-12-11）：ids 的先后即这些行的新顺序（只传本次可见的行）。 */
  sort: (body: { project_id: string; ids: string[] }) =>
    post<{ updated: number }>("/files/sort", body),
  remove: (projectId: string, id: string) =>
    post<{ ok: boolean }>("/files/" + enc(id) + "/delete", { project_id: projectId, file_id: id }),
  restore: (projectId: string, id: string) =>
    post<FileEntry>("/files/" + enc(id) + "/restore", { project_id: projectId, file_id: id }),
  purge: (projectId: string, id: string, confirmName: string) =>
    post<{ ok: boolean }>("/files/" + enc(id) + "/purge",
      { project_id: projectId, file_id: id, confirm_name: confirmName }),

  /** D639 ⑥a：版本历史（同根全部版本，按版本号倒序；对齐 MS fileVersion/{refId}）。 */
  versions: (projectId: string, id: string) =>
    get<{ items: FileVersion[] }>("/files/" + enc(id) + "/versions"
      + qs({ project_id: projectId })),
  /** D639 ⑥b：用例反向引用（反查 file_link；对齐 MS relevance/case/{refId}）。 */
  relevance: (projectId: string, id: string) =>
    get<{ items: FileRelevanceCase[] }>("/files/" + enc(id) + "/relevance"
      + qs({ project_id: projectId })),
  /** 0132：PULL——把旧版本的用例关联迁到最新版本。 */
  pullRelevance: (projectId: string, id: string) =>
    post<{ ok: boolean; updated: number; merged: number }>(
      "/files/" + enc(id) + "/relevance/pull", { project_id: projectId, file_id: id }),
  /** 0132：Git 仓库模块测试连接（列出分支）。 */
  repoConnect: (body: { project_id: string; folder_id?: string; repository_path?: string | null;
                        repository_username?: string | null; repository_token?: string | null }) =>
    post<RepositoryConnectOut>("/file-repositories/connect", body),
  /** 0132：Git 仓库模块拉取。 */
  repoPull: (body: { project_id: string; folder_id: string; branch?: string | null;
                     git_path?: string | null }) =>
    post<RepositoryPullOut>("/file-repositories/pull", body),
  /** 0132：Git 仓库提交历史。 */
  repoCommits: (projectId: string, folderId: string) =>
    get<{ items: RepositoryCommit[] }>("/file-repositories/" + enc(folderId) + "/commits"
      + qs({ project_id: projectId })),
  /** 0132：批量 ZIP 下载（POST 回字节流）。 */
  downloadZip: async (projectId: string, fileIds: string[]): Promise<void> => {
    const res = await rawFetch("/files/download-zip", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project_id: projectId, file_ids: fileIds }),
    });
    if (!res.ok) {
      let msg = "打包下载失败";
      try { msg = (await res.json())?.message ?? msg; } catch { /* ignore */ }
      throw new Error(msg);
    }
    const data = await res.blob();
    const url = URL.createObjectURL(data);
    const a = document.createElement("a");
    a.href = url; a.download = "files.zip";
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  },
  /** D639 ⑥a：上传新版本（同根插新条目，version+1；后端 file_id 分支）。 */
  uploadVersion: async (projectId: string, fileId: string, file: File): Promise<FileEntry> => {
    const fd = new FormData();
    fd.append("project_id", projectId);
    fd.append("file_id", fileId);
    fd.append("file", file, file.name);
    const res = await rawFetch("/files/upload", { method: "POST", body: fd });
    const body = await res.json();
    if (!res.ok) throw new Error(body?.message ?? "上传失败");
    return body as FileEntry;
  },

  attachments: (projectId: string, targetType: AttachmentTargetType, targetId: string,
                role: "attachment" | "richtext" = "attachment") =>
    get<{ items: Attachment[] }>("/attachments" + qs({
      project_id: projectId, target_type: targetType, target_id: targetId, role })),
  linkAttachments: (projectId: string, targetType: AttachmentTargetType, targetId: string,
                    blobIds: string[], role: "attachment" | "richtext" = "attachment") =>
    post<{ created: number; skipped: number }>("/attachments",
      { project_id: projectId, target_type: targetType, target_id: targetId,
        blob_ids: blobIds, role }),
  unlinkAttachment: (projectId: string, linkId: string) =>
    post<{ ok: boolean }>("/attachments/" + enc(linkId) + "/delete",
      { project_id: projectId, link_id: linkId }),

  /** 仓库上传（multipart，浏览器自己带 boundary，绝不手填 Content-Type）。 */
  upload: async (projectId: string, file: File, folderId?: string | null, name?: string): Promise<FileEntry> => {
    const fd = new FormData();
    fd.append("project_id", projectId);
    if (folderId) fd.append("folder_id", folderId);
    fd.append("name", name || file.name);
    fd.append("file", file, file.name);
    const res = await rawFetch("/files/upload", { method: "POST", body: fd });
    const body = await res.json();
    if (!res.ok) throw new Error(body?.message ?? "上传失败");
    return body as FileEntry;
  },

  /** 附件专用：只建 blob（不建仓库条目）。 */
  uploadBlob: async (projectId: string, file: File): Promise<FileBlob> => {
    const fd = new FormData();
    fd.append("project_id", projectId);
    fd.append("file", file, file.name);
    const res = await rawFetch("/files/blobs", { method: "POST", body: fd });
    const body = await res.json();
    if (!res.ok) throw new Error(body?.message ?? "上传失败");
    return body.blob as FileBlob;
  },

  /** 0132：取文件内容为对象 URL（详情抽屉的图片缩略图预览；调用方负责 revokeObjectURL）。 */
  blobUrl: async (projectId: string, blobId: string): Promise<string> => {
    const res = await rawFetch("/files/" + enc(blobId) + "/content"
      + qs({ project_id: projectId, disposition: "inline" }), { method: "GET" });
    if (!res.ok) throw new Error("预览加载失败");
    return URL.createObjectURL(await res.blob());
  },
  download: async (projectId: string, blob: FileBlob): Promise<void> => {
    const res = await rawFetch("/files/" + enc(blob.id) + "/content"
      + qs({ project_id: projectId, disposition: "attachment" }), { method: "GET" });
    if (!res.ok) {
      let msg = "下载失败";
      try { msg = (await res.json())?.message ?? msg; } catch { /* ignore */ }
      throw new Error(msg);
    }
    const data = await res.blob();
    const url = URL.createObjectURL(data);
    const a = document.createElement("a");
    a.href = url; a.download = blob.original_name || "file";
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  },
};

export function fmtSize(n: number): string {
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / (1024 * 1024)).toFixed(1) + " MB";
}
