import DefaultTheme from 'vitepress/theme'
import HomePage from './home/HomePage.vue'
import Mermaid from './Mermaid.vue'
import './custom.css'

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    // The guides' ```mermaid blocks (config.ts turns them into <Mermaid>).
    app.component('Mermaid', Mermaid)
    // The website home (docs/index.md, docs/zh/index.md) renders <LoopNowHome locale="…" /> with `layout: false`.
    app.component('LoopNowHome', HomePage)
  }
}
