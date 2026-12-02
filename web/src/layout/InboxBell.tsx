// 顶栏铃铛（D329 / 审计 A1）：未读数的入口，不是一条消息的预览。
//
// 口径 ① 只画入口，不画下拉列表。
//   MS v2.10 的铃铛点开是一个抽屉，抽屉里直接列消息，并且**打开即全部标已读**
//   （NotificationData.vue 打开时调 readAll()）。我不跟这一条：用户点开常常只是想
//   看一眼「有没有要紧事」，一开就把全部标成已读等于抹掉了「哪些我还没处理」这个
//   唯一还没丢的信息。所以铃铛只跳转到 /messages，标已读必须由用户的点击换来。
// 口径 ② 画数字不画光点。
//   MS 只画一个红点（点了也不知道有几条）。数字不要钱——未读数已经在 store 里，
//   多显示一个数比只显示一个点少一次「点进去才知道」的往返。
//   超过 99 用 99+：antd Badge 的默认行为，也是这里唯一想要的行为（四位数没有意义）。
// 口径 ③ 未读为 0 时仍画铃铛，只是不带角标。
//   藏掉整个入口会让「消息中心」这个功能随未读数忽隐忽现，用户找不到入口比看见一个
//   安静铃铛更糟。

import { Badge, Tooltip } from "antd";
import { BellOutlined } from "../ui/icons";
import { useNavigate } from "react-router-dom";
import { useInbox } from "../shared/inboxStore";

export default function InboxBell() {
  const unread = useInbox((s) => s.unread);
  const nav = useNavigate();
  return (
    <Tooltip title={unread > 0 ? `${unread} 条未读消息` : "消息中心"}>
      <button type="button" className="tp-iconbtn" data-testid="inbox-bell"
        aria-label={unread > 0 ? `${unread} 条未读消息` : "消息中心（没有未读）"}
        onClick={() => nav("/messages")}>
        <Badge count={unread} size="small" offset={[2, -2]}>
          <BellOutlined size={17} />
        </Badge>
      </button>
    </Tooltip>
  );
}
