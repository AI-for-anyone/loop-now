<script setup lang="ts">
// The website's home page: dark, built around the Loop Now mark in 3D (HomeStage.vue, mark3d.ts). One rule runs through
// it: the gold block is what you press. It sits in the open corner of every panel, as it does in the mark.
// docs/index.md and docs/zh/index.md render it with `layout: false`, so the docs theme's nav and footer stay out.
import { computed, h, onMounted, ref } from 'vue'
import { withBase } from 'vitepress'
import { siteFor, type SiteTarget } from '../../site'
import { homeCopy, type HomeLocale, type ShotId } from './copy'
import HomeFlow from './HomeFlow.vue'
import HomeIcon from './HomeIcon.vue'
import HomeMark from './HomeMark.vue'
import HomeShot from './HomeShot.vue'
import HomeStage from './HomeStage.vue'
import HomeVideo from './HomeVideo.vue'
import InstallPrompt from './InstallPrompt.vue'
import { firstRelease, liveRelease } from './release'
import './home.css'

// The newest release tag, read from git when the site is built (config.ts); null when the build has no tags. On
// Cloudflare the site Worker gives the latest published release instead (release.ts).
declare const __LOOP_NOW_RELEASE__: string | null
// Which site the build is for (config.ts, site.ts): its links differ.
declare const __LOOP_NOW_SITE__: SiteTarget

const { links } = siteFor(__LOOP_NOW_SITE__)
// The iPhone app is offered only once it has a public link (site.ts); until then the page says it is on the way.
const iphone = links.iphoneApp !== ''

const props = defineProps<{ locale: HomeLocale }>()
const t = computed(() => homeCopy[props.locale])
const zh = computed(() => props.locale === 'zh')
const release = ref(firstRelease(__LOOP_NOW_RELEASE__))
onMounted(async () => {
  if (__LOOP_NOW_SITE__ !== 'cloudflare') return
  const latest = await liveRelease(withBase('/version.json'))
  if (latest) release.value = latest
})

// A heading that may only break after a comma: Chinese words stay whole (home.css sets keep-all), and Safari then needs
// to be told where a line may end.
const Phrases = ({ text }: { text: string }) => text.split('，').flatMap((part, i) => (i ? [h('span', { class: 'lnh-comma' }, '，'), h('wbr'), part] : [part]))
Phrases.props = ['text']

const shot = ref<ShotId>('hero')
const shown = computed(() => t.value.console.tabs.find((tab) => tab.id === shot.value)!)

// Site paths for this language: the Chinese pages live under /zh/, except pages that exist in English only.
const local = (path: string) => withBase(zh.value ? `/zh${path}` : path)
const home = computed(() => withBase(zh.value ? '/zh/' : '/'))
const otherHome = computed(() => withBase(zh.value ? '/' : '/zh/'))
const otherLang = computed(() => (zh.value ? 'en' : 'zh-CN'))
// The demo console opens in the page's language.
const demo = computed(() => `${links.demo}?lang=${zh.value ? 'zh-CN' : 'en-US'}`)
</script>

<template>
  <div class="lnh" :class="zh ? 'lnh-zh' : 'lnh-en'" :lang="t.lang">
    <a class="lnh-skip" href="#lnh-main">{{ t.skip }}</a>

    <header class="lnh-bar">
      <nav class="lnh-nav" :aria-label="t.nav.label">
        <a class="lnh-logo" :href="home" :aria-label="t.nav.home">
          <svg viewBox="13 12 39 39" aria-hidden="true"><path fill="currentColor" d="M37 15H27C19 15 15 19 15 27V37C15 45 19 49 27 49H37C45 49 49 45 49 37V29H39V36C39 38 38 39 36 39H28C26 39 25 38 25 36V28C25 26 26 25 28 25H37Z" /><rect class="lnh-logo-block" x="40" y="14" width="10" height="10" rx="3" /></svg>
          <span>Loop Now</span>
        </a>
        <span class="lnh-gap"></span>
        <a class="lnh-link lnh-wide" href="#features">{{ t.nav.features }}</a>
        <a class="lnh-link lnh-wide" href="#install">{{ t.nav.install }}</a>
        <a class="lnh-link" :href="local('/guide/getting-started')">{{ t.nav.docs }}</a>
        <a class="lnh-link lnh-wide" :href="links.releases">{{ t.nav.changelog }}</a>
        <!-- target="_self": on Cloudflare /computers is the relay's page on the same origin, so the site's router must
             not open it as one of its own pages. -->
        <a class="lnh-link lnh-wide" :href="links.computers" target="_self">{{ t.nav.computers }}</a>
        <a class="lnh-link" :href="otherHome" :hreflang="otherLang" :lang="otherLang" :aria-label="t.nav.otherLabel">{{ t.nav.other }}</a>
        <a class="lnh-link lnh-star" :href="links.repo"><HomeIcon name="star" />{{ t.nav.github }}</a>
      </nav>
    </header>

    <main id="lnh-main">
      <HomeStage :names="t.agents.names">
        <section class="lnh-hero" aria-labelledby="lnh-title">
          <div class="lnh-in">
            <h1 id="lnh-title" class="lnh-display">
              <!-- One headline for a screen reader and a search engine; the lines are only how it is set. -->
              <template v-for="(line, i) in t.hero.title" :key="i"><br v-if="i" /><Phrases :text="line" />{{ i < t.hero.title.length - 1 && !zh ? ' ' : '' }}</template>
            </h1>
            <p class="lnh-lead">{{ t.hero.lead }}</p>
            <div class="lnh-cta">
              <a class="lnh-btn lnh-gold" :href="links.latestRelease"><HomeIcon name="download" />{{ t.hero.download }}</a>
              <!-- target=_self: the demo is its own page, not one of the site's (VitePress's router would look for it). -->
              <a class="lnh-btn" :href="demo" target="_self">{{ t.hero.tryDemo }}</a>
            </div>
            <p class="lnh-more">
              <a :href="links.repo">{{ t.hero.star }}</a>
              <a href="#phone">{{ t.hero.phone }}</a>
            </p>
            <!-- data-release: the site Worker writes the latest release into this element and the one at the end
                 (release.ts). -->
            <p class="lnh-meta"><span data-release="">{{ release ?? t.hero.latest }}</span> · {{ t.hero.meta }}</p>
          </div>
        </section>

        <section id="features" class="lnh-agents" aria-labelledby="lnh-agents-title">
          <div class="lnh-agents-hold">
            <div class="lnh-in">
              <h2 id="lnh-agents-title" class="lnh-display lnh-h2"><Phrases :text="t.agents.title" /></h2>
              <p class="lnh-lead">{{ t.agents.lead }}</p>
              <ul class="lnh-names" :aria-label="t.agents.label">
                <li v-for="name in t.agents.names" :key="name">{{ name }}</li>
              </ul>
              <ul class="lnh-points">
                <li v-for="point in t.agents.points" :key="point">{{ point }}</li>
              </ul>
            </div>
          </div>
        </section>
      </HomeStage>

      <section class="lnh-console lnh-in" aria-labelledby="lnh-console-title">
        <div class="lnh-head">
          <h2 id="lnh-console-title" class="lnh-display lnh-h2"><Phrases :text="t.console.title" /></h2>
          <p class="lnh-lead">{{ t.console.lead }}</p>
        </div>
        <div class="lnh-rise">
          <div class="lnh-plate lnh-console-plate">
            <div class="lnh-plate-bar" role="group" :aria-label="t.console.label">
              <button v-for="tab in t.console.tabs" :key="tab.id" type="button" class="lnh-tab" :aria-pressed="shot === tab.id" @click="shot = tab.id">{{ tab.name }}</button>
            </div>
            <a class="lnh-corner" :href="demo" target="_self" :aria-label="t.console.demo" :title="t.console.demo"><HomeIcon name="open" /></a>
            <HomeShot :key="shot" :class="['lnh-shot', `lnh-shot-${shot}`]" :name="shot" :locale="locale" :alt="shown.alt" sizes="(min-width: 1320px) 1240px, (min-width: 761px) 94vw, 200vw" />
          </div>
        </div>
      </section>

      <section class="lnh-tasks" aria-labelledby="lnh-tasks-title">
        <div class="lnh-head lnh-in">
          <h2 id="lnh-tasks-title" class="lnh-display lnh-h2"><Phrases :text="t.tasks.title" /></h2>
          <p class="lnh-lead">{{ t.tasks.lead }}</p>
        </div>
        <HomeFlow :copy="t.tasks" />
        <div class="lnh-in">
          <ul class="lnh-points lnh-points-row">
            <li v-for="point in t.tasks.points" :key="point">{{ point }}</li>
          </ul>
        </div>
      </section>

      <section id="phone" class="lnh-phone lnh-in" aria-labelledby="lnh-phone-title">
        <div class="lnh-phone-art">
          <div class="lnh-phone-turn">
            <div class="lnh-device">
              <HomeShot name="phone" :locale="locale" :alt="t.phone.alt" :width="390" :height="844" sizes="300px" :wide="false" />
            </div>
            <div class="lnh-pair" aria-hidden="true">
              <img :src="withBase('/home/pair-code.svg')" alt="" width="132" height="132" loading="lazy" />
              <b>{{ t.phone.pair.title }}</b>
              <span>{{ t.phone.pair.address }}</span>
            </div>
          </div>
        </div>
        <div>
          <h2 id="lnh-phone-title" class="lnh-display lnh-h2"><Phrases :text="t.phone.title" /></h2>
          <p class="lnh-lead">{{ t.phone.lead }}</p>
          <ul class="lnh-points">
            <li v-for="point in t.phone.points" :key="point">{{ point }}</li>
            <li>{{ iphone ? t.phone.apps.ready : t.phone.apps.soon }}</li>
          </ul>
          <div class="lnh-cta">
            <a class="lnh-btn lnh-gold" :href="links.androidApp"><HomeIcon name="download" />{{ t.phone.android }}</a>
            <a v-if="iphone" class="lnh-btn lnh-gold" :href="links.iphoneApp"><HomeIcon name="download" />{{ t.phone.iphone }}</a>
          </div>
          <p class="lnh-note">{{ t.phone.note }}</p>
        </div>
      </section>

      <section id="install" class="lnh-install" aria-labelledby="lnh-install-title">
        <div class="lnh-in lnh-install-in">
          <div>
            <h2 id="lnh-install-title" class="lnh-display lnh-h2"><Phrases :text="t.install.title" /></h2>
            <p class="lnh-lead">{{ t.install.lead }}</p>
            <p class="lnh-alt">
              {{ t.install.alt }}
              <a :href="links.latestRelease">{{ t.install.altDmg }}</a>
              <a :href="links.latestRelease">{{ t.install.altServer }}</a>
            </p>
          </div>
          <InstallPrompt :copy="t.install" :url="links.installGuide" />
        </div>
      </section>

      <section class="lnh-video lnh-in" aria-labelledby="lnh-video-title">
        <HomeVideo :locale="locale" :copy="t.video">
          <h2 id="lnh-video-title" class="lnh-display lnh-h2"><Phrases :text="t.video.title" /></h2>
          <p class="lnh-lead">{{ t.video.lead }}</p>
        </HomeVideo>
      </section>

      <section class="lnh-open lnh-in" aria-labelledby="lnh-open-title">
        <div>
          <h2 id="lnh-open-title" class="lnh-display lnh-h2"><Phrases :text="t.open.title" /></h2>
          <p class="lnh-lead">{{ t.open.lead }}</p>
          <div class="lnh-cta">
            <a class="lnh-btn" :href="links.repo"><HomeIcon name="star" />{{ t.open.star }}</a>
          </div>
          <p class="lnh-more">
            <a :href="links.newIssue">{{ t.open.issue }}</a>
            <a :href="local('/plugins/')">{{ t.open.plugin }}</a>
          </p>
        </div>
        <dl class="lnh-sheet">
          <div v-for="row in t.open.rows" :key="row.name">
            <dt>{{ row.name }}</dt>
            <dd>{{ row.body }}</dd>
          </div>
        </dl>
      </section>

      <section class="lnh-final" aria-labelledby="lnh-final-title">
        <HomeMark />
        <h2 id="lnh-final-title" class="lnh-display lnh-final-title"><Phrases :text="t.final.title" /></h2>
        <div class="lnh-cta">
          <a class="lnh-btn lnh-gold" :href="links.latestRelease"><HomeIcon name="download" />{{ t.hero.download }}</a>
          <a class="lnh-btn" href="#install">{{ t.final.agent }}</a>
        </div>
        <p class="lnh-meta"><span data-release="">{{ release ?? t.hero.latest }}</span> · {{ t.hero.meta }}</p>
      </section>
    </main>

    <footer class="lnh-footer lnh-in">
      <div class="lnh-footer-cols">
        <p class="lnh-footer-brand"><b>Loop Now</b>{{ t.footer.tagline }}</p>
        <nav :aria-label="t.footer.product">
          <h2>{{ t.footer.product }}</h2>
          <a :href="links.latestRelease">{{ t.footer.download }}</a>
          <a :href="links.androidApp">{{ t.footer.android }}</a>
          <a v-if="iphone" :href="links.iphoneApp">{{ t.footer.iphone }}</a>
          <a :href="links.releases">{{ t.footer.changelog }}</a>
          <a href="#phone">{{ t.footer.phone }}</a>
          <a :href="links.computers" target="_self">{{ t.footer.computers }}</a>
        </nav>
        <nav :aria-label="t.footer.docs">
          <h2>{{ t.footer.docs }}</h2>
          <a :href="local('/guide/getting-started')">{{ t.footer.start }}</a>
          <a :href="local('/guide/concepts')">{{ t.footer.concepts }}</a>
          <a :href="local('/guide/architecture')">{{ t.footer.architecture }}</a>
          <a :href="local('/plugins/')">{{ t.footer.plugin }}</a>
          <a :href="local('/guide/claude-code-codex-review')">{{ t.footer.review }}</a>
          <a :href="local('/guide/parallel-agents-git-worktree')">{{ t.footer.parallel }}</a>
        </nav>
        <nav :aria-label="t.footer.community">
          <h2>{{ t.footer.community }}</h2>
          <a :href="links.repo">{{ t.nav.github }}</a>
          <a :href="links.issues">{{ t.footer.issues }}</a>
          <a :href="withBase('/reference/contributing')">{{ t.footer.contributing }}</a>
          <a :href="otherHome" :hreflang="otherLang" :lang="otherLang">{{ t.footer.other }}</a>
        </nav>
      </div>
      <p class="lnh-footer-end">
        <span>{{ t.footer.license }}</span>
        <a :href="local('/privacy')">{{ t.footer.privacy }}</a>
      </p>
    </footer>
  </div>
</template>
