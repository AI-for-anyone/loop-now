// check-english: zh (Chinese labels, whose width another font would get wrong)
// Mermaid diagrams for test/mermaid.test.ts, and for the editor to draw (scripts/ask-editor.mjs).

// One of each kind that becomes shapes, with a text that has to be in it.
export const kinds: Record<string, [definition: string, text: string]> = {
  flowchart: ['flowchart LR\n A[写计划] --> B{要改代码吗}\n B -->|要| C[建任务]\n B -->|不用| D[直接回答]', '要改代码吗'],
  sequence: ['sequenceDiagram\n participant 人\n participant A as Agent\n participant S as 服务端\n 人->>A: 画一下登录流程\n A->>S: 加 6 个图形\n S-->>A: 好了\n loop 每次改动\n S-)人: 画面跟着变\n end\n Note over A,S: 不需要浏览器\n A-->>人: 画好了', '画一下登录流程'],
  class: ['classDiagram\n class 画板 {\n +String 名字\n +改名(新名字)\n }\n class 图形 {\n +int 版本\n }\n 画板 "1" --> "*" 图形 : 包含\n 图形 <|-- 箭头', '包含'],
  er: ['erDiagram\n PROJECT ||--o{ DRAWING : has\n DRAWING ||--|{ VERSION : keeps\n DRAWING {\n string id\n string name\n }', 'keeps'],
  state: ['stateDiagram-v2\n [*] --> 在写\n 在写 --> 在核对: 写完\n 在核对 --> 在写: 有问题\n 在核对 --> 合并中: 通过\n 合并中 --> [*]', '在核对'],
  gantt: ['gantt\n title 计划\n dateFormat YYYY-MM-DD\n section 画板\n 第一部分 :a1, 2024-05-06, 1d\n 第二部分 :after a1, 1d', '第二部分'],
  quadrant: ['quadrantChart\n title 先做什么\n x-axis 省事 --> 费事\n y-axis 没用 --> 有用\n quadrant-1 计划\n quadrant-2 马上做\n 画板: [0.3, 0.8]\n 评论: [0.7, 0.3]', '马上做'],
  timeline: ['timeline\n title 三部分\n section 十二月\n 第一部分 : 看 : 画\n 第二部分 : Agent 也能画', 'Agent 也能画'],
}

const labelled = (label: string) => `flowchart LR\n A((${label})) --> B[${label}]\n B --> C{${label}}\n C --> D([${label}])`

// check-english: zh (Chinese labels, as above)
export const diagrams: Record<string, string> = {
  ...Object.fromEntries(Object.entries(kinds).map(([kind, [definition]]) => [kind, definition])),
  'groups and other shapes': 'flowchart TD\n subgraph 服务端\n A[(数据库)] --> B{{合并}}\n end\n subgraph The console\n C([编辑器]) --> D((手机))\n end\n B -.-> C\n D ==> A',
  'words in shapes': labelled('Check the login'),
  'Chinese in shapes': labelled('服务端检查密码'),
  'colours by name': 'flowchart LR\n A --> B\n style A fill:lightblue,stroke:tomato\n classDef hot fill:tomato,color:white\n class B hot',
  'arrows in words': labelled('write → check → merge'),
}
