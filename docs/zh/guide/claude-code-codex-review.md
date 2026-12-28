---
title: 让 Claude Code 写代码，Codex 做代码审查
description: 用一个笔记置顶的小例子，在 Loop Now 里配置 Claude Code 开发、Codex 独立审查和一次返工。附可复制的任务提示词与 Node.js 回归测试。
---

# Claude Code 写完，怎么让 Codex 自动审一遍？

笔记置顶这个功能，我写了两条测试。第一条通过，第二条当场报错。两条测的是同一个函数，差别只在于**第二条看了一眼原列表**。

要让 Codex 在 Claude Code 写完后接手审查，我会在 Loop Now 里把两者设成独立的 Agent，再让项目 Manager 排好开发、审查、返工的顺序。这样就不用在两个终端之间贴代码了。

## 先用两条笔记复现

把这段存成 `check.mjs`，用 Node.js 运行 `node check.mjs`。它故意保留了一个错误。

```js
import assert from 'node:assert/strict'

const pinFirst = notes =>
  notes.sort((a, b) => Number(b.pinned) - Number(a.pinned))

const notes = [{ id: 'a', pinned: false }, { id: 'b', pinned: true }]
const output = pinFirst(notes)
assert.deepEqual(output.map(n => n.id), ['b', 'a'])
assert.deepEqual(notes.map(n => n.id), ['a', 'b'], 'input order changed')
```

第一条检查屏幕上的顺序，置顶的 b 确实在前面。第二条检查输入，实际拿到的是 `['b', 'a']`。如果用户关掉「置顶优先」，列表已经没法靠原数组恢复了。

## 让两个 Agent 分工

1. 按[快速上手](/zh/guide/getting-started)装好 Loop Now。在「全局设置 › AI 编程工具」里确认 Claude Code 和 Codex 都可用。
2. 在一个练习项目里指定 Manager，给项目添加含有 `check.mjs` 的练习仓库。建两个 Agent，开发用 Claude Code，审查用 Codex。
3. 将下面的任务发给 Manager。要试试审查能不能发现这个问题，可以先只保留第一条断言，把第二条留在手边。

```text
用这个练习仓库建立任务。要求置顶笔记排前面，同组保留原顺序，原列表不变。
开发节点用 Claude Code，检查或补齐 pinFirst，运行 node check.mjs。
下一个节点交给 Codex 独立审查。只读代码，不修改文件。
请找一个满足现有测试、却可能违反需求的输入，给出可运行的断言和实际结果。
发现问题就退回开发修一次，带上复现步骤，再交给 Codex 复查。
若问题仍在就停下来问我。不要推送或合并。
```

![Loop Now 演示项目中，同一个对话从 Claude Code 交给 Codex](/home/shots/runner.zh-1440.webp)

图里展示的是在同一段对话中换工具，适合接着写。要独立审查，就像上面那样单设审查节点，把验收条件写进任务。新节点默认从干净的对话开始。

2026 年 12 月 28 日，我把这个任务跑了两遍。第一遍用上面的原文，Claude Code 自己就发现了这个错误，Codex 没再查出问题。想亲眼看到「退回」这一步，就把开发节点那行换成下面这句。

```text
开发节点用 Claude Code，第一次只运行 node check.mjs，先不要改 pinFirst。
```

第二遍，Codex 用四条笔记查了出来，原列表从 a、b、c、d 变成了 b、d、a、c。Claude Code 改了一次，复查通过。

## 怎么判断审查有用？

我会看审查意见里有没有能直接运行的反例。这个例子的关键是 `sort()` 会原地排序。把刚才那条检查原列表的断言放回来，再把实现换成下面两行。

```js
const pinFirst = notes =>
  [...notes].sort((a, b) => Number(b.pinned) - Number(a.pinned))
```

再跑 `node check.mjs`，两条断言都应通过。还可以把置顶的 b、d 和普通的 a、c 交错放进数组，检查输出是否为 b、d、a、c。这里验证的是代码行为，模型如何作答取决于实际运行。

如果两个 Agent 要同时改不同模块，可以接着看[用 Git worktree 并行开发](/zh/guide/parallel-agents-git-worktree)。想先看工作台，可以打开[浏览器演示](https://loop-now.app/demo/?lang=zh-CN)。
