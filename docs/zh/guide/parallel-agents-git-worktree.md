---
title: 用 Git worktree 让多个 AI Agent 并行开发
description: 在 Loop Now 里让两个 Agent 分头实现笔记排序与展示。用 Git worktree 隔离改动，再用一条集成测试检查两个分支能否一起工作。
---

# 两个 AI Agent 同时改一个仓库，怎么用 Git worktree 分工？

两个 Agent 改的是不同文件，Git 合并得很顺。打开页面，置顶图标却没了。一个 Agent 写的是 `pinned`，另一个读的是 `isPinned`。这种问题，Git 看不出来。

我会在 Loop Now 里用一个带 Git 工作区的任务，先把字段写下来，再分成两个并行分支，最后把测试放在汇合那一步。

## 先写一条两边都认的测试

在一个练习仓库里新建 `check.mjs`。我们约定一条笔记有字符串 `title` 和布尔值 `pinned`。两边都能读这个测试，但谁都不改它。

```js
import assert from 'node:assert/strict'
import { rows } from './data.mjs'
import { label } from './view.mjs'
const notes = [
  { title: 'Inbox', pinned: false },
  { title: 'Plan', pinned: true }
]
const output = rows(notes).map(label)
assert.deepEqual(output, ['[pin] Plan', 'Inbox'])
assert.equal(notes[0].title, 'Inbox')
console.log(output.join(' | '))
```

先把测试纳入练习仓库的起始提交，确保两个分支都能拿到。此时还缺两个模块，先别急着跑测试。

## 把工作拆成两条线

按[快速上手](/zh/guide/getting-started)准备好项目、Manager 和两个开发 Agent。把练习仓库加到项目，发给 Manager 这段话。

```text
以包含 check.mjs 的提交为起点，创建带 Git 工作区的任务。
先确认两个分支都能拿到测试，再同时开工。不要修改验收条件。
数据分支只写 data.mjs，导出 rows(notes)，返回新数组。
置顶在前，同组保留顺序，不改输入。字段是 title 和 pinned。
展示分支只写 view.mjs，导出 label(note)，只给置顶标题加 "[pin] " 前缀。
两个分支都完成后汇合，运行 node check.mjs，给我输出和变更清单。
遇到冲突先报告。停在任务分支，不向主分支合并，不推送。
```

<figure style="max-width:360px;margin:24px auto">
  <div style="position:relative;aspect-ratio:360 / 500;overflow:hidden;border-radius:10px">
    <img src="/home/shots/task.zh-1440.webp" alt="Loop Now 演示任务中，后端和网页分支从计划分叉，再汇合到合并节点" style="position:absolute;max-width:none;width:400%;left:-76%;top:-66%" />
  </div>
  <figcaption>官网演示任务的流程局部。这里看并行和汇合两步，练习不需要发 PR。</figcaption>
</figure>

项目 Manager 选用 Git 工作区后，任务有自己的分支。并行阶段，每条线各有自己的分支和 worktree，改动先留在各自的目录。汇合时，Loop Now 尝试把它们合回任务分支。合不上时交给汇合节点处理。[普通文件夹副本没有这一步自动合并](/zh/guide/concepts)。

## 合并后，故意改错一个字

两个文件都在任务工作区后，在那里运行 `node check.mjs`。预期输出是 `[pin] Plan | Inbox`。如果想亲手试，下面是两个模块的参考实现。

**data.mjs**

```js
export function rows(notes) {
  return [
    ...notes.filter(note => note.pinned),
    ...notes.filter(note => !note.pinned)
  ]
}
```

**view.mjs**

```js
export const label = note => note.pinned ? '[pin] ' + note.title : note.title
```

把展示文件里的 `note.pinned` 临时改成 `note.isPinned`，再跑测试。Plan 依然排在前面，但少了前缀，断言就会失败。改回来再跑一次。

这也是我决定怎么拆任务的标准。如果两边都要改同一份数据结构，就先定好字段和测试。两边连输出长什么样都没谈拢时，先让一个人把样例写出来，另一个再开工。

想给汇合后的代码加一道检查，可以让 [Codex 独立审查 Claude Code 的改动](/zh/guide/claude-code-codex-review)。也可以[先看演示工作台](https://loop-now.app/demo/?lang=zh-CN)。
