// 企业邮件报告的渠道类型词表（G30 / W2 dev-report）。
//
// 为什么单独一个文件而不是留在 analysis.tsx 里：渠道类型枚举的唯一真源是后端
// notify/senders.py 的 CHANNEL_TYPES（WEBHOOK/DINGTALK/WECOM/FEISHU/EMAIL）。测试发送
// 回执里逐渠道带 type 字段，页面要把它显示成人话；查不到就原样露原码，不编中文
//（词表纪律：查不到就原样输出原码）。抽成纯数据后 node 环境的 vitest 能直接 import 对表，
// 不会像拉了一堆 antd 的页面那样导不动。
//
// 与 schedules.tsx 的 SUBJECT_* 是两回事：那是定时主体的词表（lead 已同步），这里只
// 管「邮件渠道类型 → 中文名」这一张映射，不跨页共用。

/** 渠道类型 → 中文名。键必须与后端 notify/senders.py 的 CHANNEL_TYPES 逐字相等。 */
export const CHANNEL_TYPE_LABEL: Record<string, string> = {
  WEBHOOK: "Webhook",
  DINGTALK: "钉钉",
  WECOM: "企业微信",
  FEISHU: "飞书",
  EMAIL: "邮件",
};

/**
 * 渠道类型中文名：认得就翻成人话，不认得原样返回原码（不编一个中文，也不吞成空串）。
 * 空类型（回执里个别渠道可能没有 type）也原样返回空串，由调用方决定怎么落款。
 */
export function channelTypeLabel(type: string): string {
  return CHANNEL_TYPE_LABEL[type] ?? type;
}
