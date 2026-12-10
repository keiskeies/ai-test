// 页内项目选择框（2026-12-10 业主）：「环境配置 / 版本管理是需要增加项目选择框的」。
//
// 与顶栏那颗（layout/ProjectSwitcher）的区别只有一个：顶栏那颗是"全站当前项目"，
// 页内这颗是"这一页正在看的项目"——**它们读写同一份 useAuth 快照**，不另立第二套
// 真相。选它等于切换全站当前项目，本页立刻按新项目重取数据（页面本来就订阅了 pid）。
//
// 为什么不直接把顶栏那颗搬进页头：那颗是窄条样式（100% 宽、无标签），放进页级
// 动作槽会拉成一条没有说明的长条；这里带一个「项目」前缀，读起来是这一页的字段。
import { Select } from "antd";
import { useAuth } from "../auth/store";
import type { ProjectOut } from "../auth/store";
import { useEffect, useState } from "react";
import { get } from "../api/client";

export default function ProjectScopePicker() {
  const { project, setProject } = useAuth();
  const [opts, setOpts] = useState<ProjectOut[]>([]);
  useEffect(() => {
    get<{ items: ProjectOut[] }>("/projects?size=200")
      .then((r) => setOpts(r.items))
      .catch(() => setOpts([])); // 取不到就只显示当前项目，不演"你没有项目"
  }, [project]);
  return (
    <span className="tp-scope-picker" data-testid="page-project-scope">
      <span className="tp-scope-picker-label">项目</span>
      <Select
        size="small"
        style={{ minWidth: 160, maxWidth: 260 }}
        variant="filled"
        value={project?.id}
        options={opts.map((o) => ({ value: o.id, label: o.name }))}
        onChange={(id) => setProject(opts.find((o) => o.id === id) ?? null)}
      />
    </span>
  );
}
