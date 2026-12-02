import DefaultTheme from 'vitepress/theme'
import { MermaidPlugin } from 'vitepress-plugin-mermaid'
import HomePage from './home/HomePage.vue'
import './custom.css'

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.use(MermaidPlugin)
    // The website home (docs/index.md, docs/zh/index.md) renders <LoopNowHome locale="…" /> with `layout: false`.
    app.component('LoopNowHome', HomePage)
  }
}
