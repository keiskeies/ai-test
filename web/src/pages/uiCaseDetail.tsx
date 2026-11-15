// UI 用例详情骨架页（§11.4.12，T13）。路由级懒加载：T17 起本文件静态引 Monaco
// （命令列表编辑器），monaco chunk 4.5MB 不随首屏出货（app.tsx 的既有规矩）。
// 骨架阶段是**只读**详情：真的按 :id 拉用例、展示真实字段，并用一句话说清编辑器
// 随 T17（本批次下一个提交）落地。没有保存/调试/编辑按钮——不做点了没反应的动作。
import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { Alert, Descriptions, Spin, Tag } from "antd";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { uiApi } from "../api/ui";
import { fmtTime } from "../shared/timefmt";
import type { components } from "../api/schema";

type Case = components["schemas"]["UiCaseOut"];

function CaseDetail() {
  const { project } = useAuth();
  const { id } = useParams();
  const pid = project!.id;
  const [data, setData] = useState<Case | null>(null);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    if (!id) return;
    setLoading(true); setMissing(false);
    void (async () => {
      try {
        setData(await uiApi.getCase(pid, id));
      } catch {
        // toast 已在 client 里弹；这里补一个页面级真相，不让内容区空白
        setMissing(true); setData(null);
      } finally { setLoading(false); }
    })();
  }, [pid, id]);

  if (loading) return <Spin style={{ display: "block", margin: "12vh auto" }} />;
  if (missing || !data) {
    return (
      <Alert type="warning" showIcon data-testid="ui-case-detail-missing"
        message="用例加载失败"
        description="该 UI 用例不存在、已被回收，或没有读取权限——以上皆以刚才的错误提示为准。" />
    );
  }
  return (
    <div data-testid="ui-case-detail">
      <Alert type="info" showIcon style={{ marginBottom: 16 }}
        data-testid="ui-case-detail-stub-note"
        message="命令编辑器随 T17（本批次下一个提交）落地，当前为只读详情。" />
      <Descriptions bordered size="small" column={2}
        items={[
          { key: "name", label: "名称", children: data.name },
          { key: "prio", label: "优先级", children: <Tag>{data.priority}</Tag> },
          { key: "enabled", label: "启用", children: data.enabled ? "启用" : "停用" },
          { key: "steps", label: "步骤数", children: data.step_count },
          { key: "lastrun", label: "最近结果",
            children: data.last_run_status ?? "未运行" },
          { key: "upd", label: "更新时间",
            children: fmtTime(data.updated_at, { seconds: false }) ?? "—" },
        ]}
      />
    </div>
  );
}

export default function UiCaseDetailPage() {
  const { project } = useAuth();
  return (
    <div data-testid="page-ui-case-detail">
      <PageHead title="UI 用例详情" />
      <ProjectGate>{project ? <CaseDetail /> : null}</ProjectGate>
    </div>
  );
}
