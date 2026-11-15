// 全局快捷查找（§11.4.19/R51；1C T12/R109 扩五路）：GET /search-assets
// 搜（定义/用例/场景/元素/UI 用例）。
// 出参类型直接引生成物（SearchAssetsOut 是标注了 BaseModel 的响应，生成物提得出）——
// 后端字段一变，gen:api 后这里先编译报错，不静默漂移。
import { get } from "./client";
import type { components } from "./schema";
import type { Kind } from "../ui/paletteNav";

export type SearchAssetItem = components["schemas"]["SearchAssetItem"];
export type SearchAssetsOut = components["schemas"]["SearchAssetsOut"];

const enc = encodeURIComponent;

export const searchApi = {
  /** kind 缺省 = 五路全搜；传入则收窄到一类（画布资产树等场景用）。
   * Kind 引自 ui/paletteNav（与后端 pattern 同集合）——后端加 kind 而前端漏改，
   * 这里先编译报错，而不是运行时静默 422。 */
  assets: (projectId: string, q: string, kind?: Kind) =>
    get<SearchAssetsOut>("/search-assets?project_id=" + enc(projectId)
      + "&q=" + enc(q) + (kind ? "&kind=" + kind : ""), { silent: true }),
};
