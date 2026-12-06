// 悬浮球的图标（2026-12-04）：一颗「会自己看东西」的机械头。
//
// 为什么值得手画而不是再借一个 antd 图标：球关着的时候，人只能靠这颗 46px 的东西知道
// agent 在干嘛，所以动画本身就是状态语言——待机时眼睛缓慢巡视、运行中扫得更快、
// 等待审批时眼睛钉住（盯着你等答复）。角标与 aria-label 仍在，停动画不丢任何信息。
//
// 两个约定：
//  · 只用 currentColor 与 stroke/fill，颜色一律由外层（.tpf-ball → --tp-domain-pilot）给，
//    深浅两套主题自动跟随，不会多出一组手抄色值；
//  · 动画全在 CSS（styles.css 的 pilot-* 关键帧），prefers-reduced-motion 下整套停掉。
export default function PilotMark() {
  return (
    <svg className="pilot-mark" viewBox="0 0 32 32" width="26" height="26"
      aria-hidden="true" focusable="false">
      <line className="pilot-mark-neck" x1="16" y1="9.2" x2="16" y2="6.2" />
      <circle className="pilot-mark-antenna" cx="16" cy="4.4" r="1.6" />
      <rect className="pilot-mark-head" x="5.5" y="9" width="21" height="15" rx="5" />
      <g className="pilot-mark-eyes">
        <rect x="10.6" y="13.6" width="3.8" height="5" rx="1.9" />
        <rect x="17.6" y="13.6" width="3.8" height="5" rx="1.9" />
      </g>
      <path className="pilot-mark-mouth" d="M13.2 21h5.6" />
    </svg>
  );
}
