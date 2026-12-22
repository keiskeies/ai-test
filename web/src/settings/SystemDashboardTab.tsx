// 系统仪表盘（G3 / 计划 §2.2「系统仪表盘：用户/工作空间/项目计数」）。
//
// 这块页面的全部数字只有一个出处：GET /system/dashboard（后端 dashboard_services._datasets
// 是谓词唯一写点）。这一边**一个数都不重算**——不在前端相加、不在前端相减、不拿
// users_disabled 去减 users 造一个「启用数」。前端一旦开始算，口径就有了第二个主人，
// 两边各算各的只是时间问题。
//
// 诚实口径（与 track.tsx 同一族）：
// · 请求失败 → 一条说明条，页面上**不出现 0**。「取不到」演成 0 比报错坏得多——
//   0 会让人以为平台真空了（D319 假成功同族：假零与假成功一样，都是无凭据的结论）。
// · 后端字段为 None（这次没查到）→ 该位渲染「未加载」，同样不落 0。
// · 门：system:info:read。没有就整块不渲染（口径同 LicenseSection——留一屏恒 403
//   的面会把「没权限」演成「系统坏了」）。
import { useCallback, useEffect, useState } from "react";
import { Alert, Button, Card, Space, Typography } from "antd";
import { ReloadOutlined } from "../ui/icons";
import StatBlock from "../ui/StatBlock";
import { ApiErr, get } from "../api/client";
import { can } from "../auth/perms";

/** 与 backend DashboardOut 逐字段对齐的镜像；null = 后端说「这次没查到」。 */
export type SystemDashboard = {
  users: number | null;
  users_disabled: number | null;
  orgs: number | null;
  workspaces: number | null;
  projects: number | null;
  projects_archived: number | null;
  runs_today: number | null;
  runs_today_failed: number | null;
  notify_sent_today: number | null;
  channels: number | null;
  channels_last_send_ok: number | null;
  channels_last_send_failed: number | null;
  day_timezone: string;
  generated_at: string;
};

/** 数与「未加载」的画法：null 绝不落成 0（0 是查过了确实没有）。 */
function num(v: number | null): string {
  return v === null ? "未加载" : String(v);
}

export default function SystemDashboardTab({ perms }: { perms: string[] }) {
  const canRead = can(perms, "system:info:read");
  const [data, setData] = useState<SystemDashboard | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      setData(await get<SystemDashboard>("/system/dashboard", { silent: true }));
      setErr(null);
    } catch (e) {
      setErr(e instanceof ApiErr ? e.message : "仪表盘数据没取到");
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { if (canRead) void load(); }, [canRead, load]);

  if (!canRead) return null;

  return (
    <div data-testid="system-dashboard-tab">
      <Space direction="vertical" size={12} style={{ width: "100%" }}>
        <Space wrap>
          <Typography.Text strong>系统仪表盘</Typography.Text>
          <Typography.Text type="secondary" className="tp-text-sm">
            平台级只读计数；「今日」按 {data?.day_timezone ?? "Asia/Shanghai"} 日历日。
          </Typography.Text>
          <Button size="small" icon={<ReloadOutlined />} aria-label="刷新" loading={loading}
            data-testid="system-dash-refresh" onClick={() => void load()}>刷新</Button>
        </Space>
        {err && (
          // 整块取不到：只给说明条，不画任何零位数字。
          <Alert type="error" showIcon data-testid="system-dash-error"
            message="未加载（本次请求失败）——这一屏不代表 0" description={err} />
        )}
        {!err && data && (
          <Space direction="vertical" size={12} style={{ width: "100%" }}>
            <Card size="small" title="系统数据" data-testid="system-dash-assets">
              <div className="tp-statstrip" data-testid="system-dash-assets-strip">
                {/* D728 对齐 MS 仪表盘卡「系统数据：系统用户 1 人 / 工作空间 1 个 / 项目 2 个」：
                    标签用「系统用户」、单位独立显示（人 / 个）。组织位保留（后端照旧出数，不自造）。 */}
                <StatBlock size="md" label="系统用户" unit="人" value={num(data.users)} testId="sys-dash-users"
                  hint={data.users_disabled === null ? "禁用位数未加载"
                    : `其中禁用 ${data.users_disabled}（禁用位是 status，不是删除）`} />
                <StatBlock size="md" label="组织" unit="个" value={num(data.orgs)} testId="sys-dash-orgs" />
                <StatBlock size="md" label="工作空间" unit="个" value={num(data.workspaces)}
                  testId="sys-dash-workspaces" />
                <StatBlock size="md" label="项目" unit="个" value={num(data.projects)} testId="sys-dash-projects"
                  hint={data.projects_archived === null ? "归档位数未加载"
                    : `其中归档 ${data.projects_archived}（软删项目不计数）`} />
              </div>
            </Card>
            <Card size="small" title="今日" data-testid="system-dash-today">
              <div className="tp-statstrip" data-testid="system-dash-today-strip">
                <StatBlock size="md" label="执行" value={num(data.runs_today)}
                  testId="sys-dash-runs"
                  hint="按 started_at（老行按创建时间）落在今日" />
                <StatBlock size="md" label="失败执行" value={num(data.runs_today_failed)}
                  testId="sys-dash-runs-failed"
                  hintTone={data.runs_today_failed ? "danger" : "default"}
                  hint="status 为 failed / error" />
                <StatBlock size="md" label="通知发出" value={num(data.notify_sent_today)}
                  testId="sys-dash-notify" hint="站内信落库口径（今日新增收件记录）" />
              </div>
            </Card>
            <Card size="small" title="渠道健康" data-testid="system-dash-channels">
              <div className="tp-statstrip" data-testid="system-dash-channels-strip">
                <StatBlock size="md" label="渠道" value={num(data.channels)} testId="sys-dash-chans"
                  hint="平台级通知渠道总数" />
                <StatBlock size="md" label="最近一次成功" value={num(data.channels_last_send_ok)}
                  testId="sys-dash-chan-ok" hint="只数有发送历史的渠道" />
                <StatBlock size="md" label="最近一次失败" value={num(data.channels_last_send_failed)}
                  testId="sys-dash-chan-bad"
                  hintTone={data.channels_last_send_failed ? "danger" : "default"}
                  hint="从未测过的渠道不算成功也不算失败" />
              </div>
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="sys-dash-generated">
                数据生成于：{data.generated_at || "未知"}
              </Typography.Text>
            </Card>
          </Space>
        )}
      </Space>
    </div>
  );
}
