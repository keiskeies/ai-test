// 跨项目公共用例库前端镜像（D294）。后端 app/modules/publiccase/services.py 为准。
import { del, get, patch, post } from "./client";

export type Visibility = "public" | "restricted";

export const VISIBILITY_LABELS: Record<string, string> = {
  public: "所有项目可见",
  restricted: "仅授权项目可见",
};

export type PublicCaseStep = { desc: string; expected: string };

export type LibraryRow = {
  id: string;
  project_id: string;
  name: string;
  description: string | null;
  visibility: Visibility;
  item_count: number;
  created_by: string | null;
  created_by_name: string | null;
  created_at: string | null;
  updated_at: string | null;
  /** 只有库所属项目成员为真；public 库对别人也只是可读。 */
  can_write: boolean;
  can_grant: boolean;
};

export type LibraryDetail = LibraryRow & { granted_project_ids: string[] };

export type LibraryPage = { items: LibraryRow[]; total: number | null };

export type ItemRow = {
  id: string;
  library_id: string;
  case_name: string;
  priority: string;
  description: string | null;
  precondition: string | null;
  steps: PublicCaseStep[];
  remark: string | null;
  case_status: string;
  tags: string[];
  source_project_id: string;
  source_case_id: string;
  added_by: string | null;
  added_by_name: string | null;
  created_at: string | null;
};

export type ItemPage = { items: ItemRow[]; total: number | null };

export type CopyResult = { ok: boolean; case_id: string; num: number; name: string };

/** 就地编辑入参（缺口④）：全字段可空 = 不改；_set 三态哨兵区分「没传」与「清空」。
 *  与后端 publiccase.schemas.ItemUpdateIn 逐字段镜像（source_* / added_by 不可编辑，故不在此列）。 */
export type ItemUpdateBody = {
  project_id: string;
  case_name?: string;
  priority?: string;
  description?: string | null;
  description_set?: boolean;
  precondition?: string | null;
  precondition_set?: boolean;
  steps?: PublicCaseStep[];
  remark?: string | null;
  remark_set?: boolean;
  case_status?: string;
  tags?: string[];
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

/** 当前项目能看到的功能用例（加入库时的候选源，只取当前项目）。 */
export type FunctionalCasePick = { id: string; num: number; name: string; priority: string };

export const publicCaseApi = {
  listLibraries: (q: { project_id: string; keyword?: string; current: number; size: number }) =>
    get<LibraryPage>("/public-libraries" + qs(q)),
  library: (libraryId: string, projectId: string) =>
    get<LibraryDetail>("/public-libraries/" + enc(libraryId) + qs({ project_id: projectId })),
  createLibrary: (body: { project_id: string; name: string; description?: string | null;
                          visibility?: Visibility }) =>
    post<LibraryDetail>("/public-libraries", body),
  updateLibrary: (libraryId: string, body: { project_id: string; name?: string;
                                             description?: string | null; description_set?: boolean;
                                             visibility?: Visibility }) =>
    patch<LibraryRow>("/public-libraries/" + enc(libraryId), body),
  deleteLibrary: (libraryId: string, projectId: string) =>
    del<{ ok: boolean }>("/public-libraries/" + enc(libraryId), { project_id: projectId }),
  grant: (libraryId: string, body: { project_id: string; library_id: string; project_ids: string[] }) =>
    post<{ ok: boolean; library_id: string; granted_project_ids: string[] }>(
      "/public-libraries/" + enc(libraryId) + "/grant", body),
  listItems: (q: { project_id: string; library_id: string; current: number; size: number }) =>
    get<ItemPage>("/public-libraries/" + enc(q.library_id) + "/items" + qs(q)),
  addItem: (libraryId: string, body: { project_id: string; library_id: string; case_id: string }) =>
    post<ItemRow>("/public-libraries/" + enc(libraryId) + "/items", body),
  /** D554：批量把功能用例复制成库快照（全有或全无）。 */
  batchAddItems: (libraryId: string, body: { project_id: string; library_id: string; case_ids: string[] }) =>
    post<{ ok: boolean; added: number }>("/public-libraries/" + enc(libraryId) + "/items/batch", body),
  copyItem: (itemId: string, body: { project_id: string; item_id: string }) =>
    post<CopyResult>("/public-cases/" + enc(itemId) + "/copy", body),
  /** 就地编辑一条库快照（缺口④，仅归属项目成员）。 */
  updateItem: (itemId: string, body: ItemUpdateBody) =>
    patch<ItemRow>("/public-cases/" + enc(itemId), { ...body, item_id: itemId }),
  /** 从库移除一条快照（缺口④，仅归属项目成员；已复制的用例不受影响）。 */
  deleteItem: (itemId: string, projectId: string) =>
    del<{ ok: boolean }>("/public-cases/" + enc(itemId), { project_id: projectId, item_id: itemId }),
  projectCases: (projectId: string) =>
    get<{ items: FunctionalCasePick[]; total: number | null }>(
      "/functional-cases" + qs({ project_id: projectId, size: 200 })),
};
