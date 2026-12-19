// 项目配额独立页（0130，对齐 MS MxProjectQuota）：/project-quota。
// 平台级页，不依赖当前项目；门 = 系统管理员 + system:workspace:quota:manage（与
// ProjectQuotaTab 内部及平台治理入口同一谓词），无权限给 locked、不发请求。
import { PageHead } from "../layout/ProjectGate";
import ProjectQuotaTab from "../settings/ProjectQuotaTab";

export default function ProjectQuotaPage() {
  return (
    <div data-testid="page-project-quota" className="tp-fill-stack">
      <PageHead title="项目配额"
        desc="按工作空间配置项目默认配额，并查看/设置/重置/删除各项目的配额偏离；VUM 已用保留。" />
      <div className="tp-fill tp-fill-body">
        <div className="tp-card tp-fill-body tp-pagecard" style={{ padding: "var(--tp-gap-md)" }}>
          <ProjectQuotaTab />
        </div>
      </div>
    </div>
  );
}
