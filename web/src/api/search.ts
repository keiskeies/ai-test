// 全局快捷查找（§11.4.19/R51）：GET /search-assets 三路搜（定义/用例/场景）。
// 出参类型直接引生成物（SearchAssetsOut 是标注了 BaseModel 的响应，生成物提得出）——
// 后端字段一变，gen:api 后这里先编译报错，不静默漂移。
import { get } from "./client";
import type { components } from "./schema";

export type SearchAssetItem = components["schemas"]["SearchAssetItem"];
export type SearchAssetsOut = components["schemas"]["SearchAssetsOut"];

const enc = encodeURIComponent;

export const searchApi = {
  /** kind 缺省 = 三路全搜；传入则收窄到一类（画布资产树等场景用）。 */
  assets: (projectId: string, q: string, kind?: "definition" | "case" | "scenario") =>
    get<SearchAssetsOut>("/search-assets?project_id=" + enc(projectId)
      + "&q=" + enc(q) + (kind ? "&kind=" + kind : ""), { silent: true }),
};
