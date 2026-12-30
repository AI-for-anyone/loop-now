---
title: Loop Now 浏览器扩展和网站的隐私说明
titleTemplate: false
description: 查看 Chrome 扩展会处理和保存什么、如何找到本机的 Loop Now，以及官网如何统计访问。
---

# 隐私说明

_最后更新：2026 年 12 月 8 日_

本页说的是 **Loop Now 的 Chrome 扩展**（Chrome 应用商店里的“Loop Now”），最后一节说的是[本网站](#本网站)。Loop Now 是在你自己电脑上运行的源码公开软件；这个扩展让你在 Loop Now 里运行的 Agent 能用你的 Chrome。

## 简单说

- 扩展 **只和同一台电脑上的 Loop Now 说话**（`127.0.0.1` 或 `localhost`），不往我们或任何别人那里发东西。
- **没有统计、没有广告、不跟踪**，经过它的东西不卖、不给任何人。
- 它只读、只操作 **“Loop Now”** 标签组里的标签：你的 Agent 开的，和你自己在它的弹窗里交给 Agent 的那个标签。你别的标签它不读。

## 扩展处理什么

Agent 要求时，扩展在“Loop Now”组的标签里开网页、读页面（地址、标题、文字和页面结构）、截图、点击、输入、按键、滚动，把结果交给你电脑上的 Loop Now 应用；Loop Now 在这个 Agent 的对话里显示它们，并记在本机的记录里。

Agent 开网页或在网页上操作之前，Loop Now 会先问你；除非你允许过这个 Agent 在这个网站上操作，或者给了它完全放开。

## 它在 Chrome 里存什么

- 你的 Loop Now 的地址和连接用的钥匙（Chrome 给扩展的本地存储）。
- “Loop Now”组里有哪些标签、各属于哪个 Agent（会话存储，Chrome 关掉就清空）。

删掉扩展，这两样都会删掉。

## 它怎么找到 Loop Now

Loop Now 应用会在你电脑上装一个小帮手程序，Chrome 替扩展启动它（Chrome 的“native messaging”）。这个帮手只从 Loop Now 数据文件夹里的一个文件读出 Loop Now 的地址和钥匙，交给扩展。没有这个帮手的电脑上，用 Loop Now **设置 › 浏览器** 里显示的一次性配对码把扩展连上。

## 到了 Loop Now 之后

扩展交给 Loop Now 的东西留在你电脑上 Loop Now 的数据文件夹里。Agent 是你自己装好并登录的命令行工具（比如 Claude Code、Codex）；它们在做你交代的事时发给各自模型服务的内容，由这些工具和服务的规则管。Loop Now 应用其他会用到网络的功能，比如在手机上远程访问，见 [配置项说明](./reference/configuration.md#remote-access)。

## 本网站

本网站（loop-now.app）用 [Cloudflare Web Analytics](https://www.cloudflare.com/zh-cn/web-analytics/) 统计访问量。它不设 cookie，也不在你的浏览器里存任何东西。Cloudflare 只按总数统计页面浏览量和页面打开的快慢，以及大致所在的国家或地区、设备和浏览器的种类、你从哪个页面过来；不会给你建个人档案。只统计本网站的页面（包括演示）；Loop Now 控制台（包括通过你电脑自己的 loop-now.app 地址打开时）、手机 App 和 Chrome 扩展都不统计，也不往它那里发任何东西。

## 有问题

Loop Now 的源代码（包括这个扩展）在 [GitHub](https://github.com/AI-for-anyone/loop-now) 上。有问题或要反馈，请在它的 [issues](https://github.com/AI-for-anyone/loop-now/issues) 里提。

扩展或本网站处理数据的方式变了，我们会更新这一页；最上面的日期是最后一次修改的时间。
