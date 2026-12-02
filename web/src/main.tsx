import React from "react";
import ReactDOM from "react-dom/client";
import { message } from "antd";
import App from "./app";

// 全局 message 默认 top:8 —— 它的 notice 横幅（实测 x:0,y:8,w:视口,h:56）正好压在
// 56px 高的 ProLayout 顶栏上（项目切换器 y:12、用户菜单 y:12 全在横幅内）。用户在
// 顶栏点这两个控件时，真实鼠标命中的是 message 的 SVG 图标，于是「点一下闪一下、
// 没反应」——脚本用 element.click() 强制命中元素本身，绕过了遮挡，所以测试全绿。
// 把提示下移到顶栏下方（56 + 8），顶栏控件恢复可点、提示也照样看得见。
message.config({ top: 64 });

const el = document.getElementById("root");
if (!el) throw new Error("#root missing");
ReactDOM.createRoot(el).render(<React.StrictMode><App /></React.StrictMode>);
