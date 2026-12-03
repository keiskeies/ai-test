// 项目切换器（从 layout/shell.tsx 原样搬出，2026-12-04）。
//
// 为什么单独成文件：Pilot 试验台改成全幅工作台后不再住在全站壳层里，它需要自己的顶栏，
// 而「当前项目」这个开关全站只能有一份真相。复制一份就是两个开关各说各话；
// 留在 shell.tsx 里又要点亮整个壳层才能用。于是抽出来，壳层与工作台引同一个组件、
// 读写同一个 useAuth 快照——testid 与文案逐字未动。
import { useEffect, useState } from "react";
import { Select } from "antd";
import { useAuth } from "../auth/store";
import type { ProjectOut } from "../auth/store";
import { get } from "../api/client";

export default function ProjectSwitcher() {
  const { project, setProject } = useAuth();
  const [opts, setOpts] = useState<ProjectOut[]>([]);
  // 失败要留痕：下拉空了会露 antd 的「暂无数据」——对正在项目里的人说「你没有项目」。
  const [failed, setFailed] = useState(false);
  // 列表到货前不能判「当前项目不在这批里」：那一帧会把好的项目也判成失效。
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    get<{ items: ProjectOut[] }>("/projects?size=200")
      .then((r) => { setFailed(false); setOpts(r.items); })
      .catch(() => setFailed(true))
      .finally(() => setLoaded(true));
  }, [project]);
  // 快照里的项目不在服务端列表里 = 它已经被删/你已被移出（2026-11-25：顶栏因此显示过
  // 一串 uuid）。这时不拿 uuid 充当「项目名」，直接说清楚要重选；清快照由 bootstrap 做。
  const gone = loaded && !!project && !opts.some((o) => o.id === project.id);
  return (
    <div data-testid="project-switcher" className="tp-project-switcher">
      <Select
        style={{ width: "100%" }}
        variant="filled"
        placeholder={gone ? "当前项目已失效，请重新选择" : "选择项目"}
        value={gone ? undefined : project?.id}
        options={opts.map((o) => ({ value: o.id, label: o.name }))}
        notFoundContent={failed
          ? "项目列表没取到，可能是网络不通——当前项目照常可用，重新进入本页可重试"
          : undefined}
        onChange={(id) => {
          const hit = opts.find((o) => o.id === id);
          setProject(hit ?? null);
        }}
      />
    </div>
  );
}
