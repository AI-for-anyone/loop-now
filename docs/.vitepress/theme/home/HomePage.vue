<script setup lang="ts">
// The website's home page in the riso print look (approved mockups: .local-build/website/home.en.html and home.html).
// docs/index.md and docs/zh/index.md render it with `layout: false`, so the docs theme's nav and footer stay out.
import { computed, onMounted, ref } from 'vue'
import { withBase } from 'vitepress'
import { siteFor, type SiteTarget } from '../../site'
import { homeCopy, type HomeLocale } from './copy'
import HomeIcon from './HomeIcon.vue'
import HomeShot from './HomeShot.vue'
import HomeVideo from './HomeVideo.vue'
import InstallPrompt from './InstallPrompt.vue'
import { firstRelease, liveRelease } from './release'
import 'virtual:home-fonts.css'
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

// Site paths for this language: the Chinese pages live under /zh/, except pages that exist in English only.
const local = (path: string) => withBase(zh.value ? `/zh${path}` : path)
const otherHome = computed(() => withBase(zh.value ? '/' : '/zh/'))
// The demo console opens in the page's language.
const demo = computed(() => `${links.demo}?lang=${zh.value ? 'zh-CN' : 'en-US'}`)
const otherLang = computed(() => (zh.value ? 'en' : 'zh-CN'))
</script>

<template>
  <div class="lnh" :class="zh ? 'lnh-zh' : 'lnh-en'" :lang="t.lang">
    <a class="lnh-skip" href="#lnh-main">{{ zh ? '跳到正文' : 'Skip to content' }}</a>

    <header class="lnh-hero lnh-dots">
      <nav class="lnh-nav" :aria-label="t.nav.label">
        <a class="lnh-logo" :href="withBase(zh ? '/zh/' : '/')">LOOP NOW</a>
        <span class="lnh-nav-sp"></span>
        <a class="lnh-nav-link lnh-wide" href="#features">{{ t.nav.features }}</a>
        <a class="lnh-nav-link lnh-wide" href="#install">{{ t.nav.install }}</a>
        <a class="lnh-nav-link" :href="local('/guide/getting-started')">{{ t.nav.docs }}</a>
        <a class="lnh-nav-link lnh-wide" :href="links.releases">{{ t.nav.changelog }}</a>
        <a class="lnh-nav-link" :href="otherHome" :hreflang="otherLang" :lang="otherLang" :aria-label="t.nav.otherLabel">{{ t.nav.other }}</a>
        <a class="lnh-pill" :href="links.repo"><HomeIcon name="star" /> {{ t.nav.github }}</a>
        <!-- target="_self": on Cloudflare /computers is the relay's page on the same origin, so the site's router must
             not open it as one of its own pages. -->
        <a class="lnh-nav-link lnh-wide" :href="links.computers" target="_self">{{ t.nav.computers }} <span aria-hidden="true">→</span></a>
      </nav>

      <div class="lnh-hero-grid">
        <div class="lnh-hero-text">
          <span class="lnh-kick">{{ t.hero.kicker }}</span>
          <h1 class="lnh-display lnh-h1">
            <template v-for="(line, i) in t.hero.title" :key="i">
              <em v-if="i === t.hero.title.length - 1">{{ line.text }}</em>
              <template v-else>
                <span :class="{ 'lnh-lat': line.lat }">{{ line.text }}</span><br />
              </template>
            </template>
          </h1>
          <p class="lnh-sub"><b>{{ t.hero.sub.strong }}</b>{{ t.hero.sub.rest }}</p>
          <div class="lnh-cta">
            <a class="lnh-btn lnh-btn-y" :href="links.latestRelease"><HomeIcon name="download" /> {{ t.hero.download }}</a>
            <a class="lnh-btn lnh-btn-y" :href="links.androidApp"><HomeIcon name="download" /> {{ t.apps.android }}</a>
            <a v-if="iphone" class="lnh-btn lnh-btn-y" :href="links.iphoneApp"><HomeIcon name="download" /> {{ t.apps.iphone }}</a>
            <!-- target=_self: the demo is its own page, not one of the site's (VitePress's router would look for it). -->
            <a class="lnh-btn" :href="demo" target="_self"><HomeIcon name="play" /> {{ t.hero.tryDemo }}</a>
            <a class="lnh-btn" :href="links.repo"><HomeIcon name="star" /> {{ t.hero.star }}</a>
          </div>
          <p class="lnh-apps-note">{{ t.apps.note }}</p>
          <!-- data-release: the site Worker writes the latest release into this element and the one in the closing
               section (release.ts). -->
          <p class="lnh-meta"><span data-release="">{{ release ?? t.hero.latest }}</span> · {{ t.hero.meta }}</p>
        </div>

        <div class="lnh-hero-art">
          <div class="lnh-ht lnh-hero-ht" aria-hidden="true"></div>
          <div class="lnh-c lnh-c-blue lnh-hero-c1" aria-hidden="true"></div>
          <div class="lnh-c lnh-c-pink lnh-hero-c2" aria-hidden="true"></div>
          <div class="lnh-frame lnh-hero-shot">
            <HomeShot name="hero" :locale="locale" :alt="t.hero.shotAlt" sizes="(min-width: 1100px) 45vw, 92vw" eager />
          </div>
          <div class="lnh-stamp" aria-hidden="true">
            <b>{{ t.hero.stamp.big }}</b>{{ t.hero.stamp.small }}<i>{{ t.hero.stamp.tag }}</i>
          </div>
          <div class="lnh-sticker" aria-hidden="true"><u></u>{{ t.hero.sticker[0] }}<br />{{ t.hero.sticker[1] }}</div>
        </div>
      </div>
      <i class="lnh-reg lnh-reg-l" aria-hidden="true"></i><i class="lnh-reg lnh-reg-r" aria-hidden="true"></i>
    </header>

    <div class="lnh-band">
      <div class="lnh-band-track">
        <ul :aria-label="t.band.label">
          <li v-for="item in t.band.items" :key="item">{{ item }}</li>
        </ul>
        <ul aria-hidden="true">
          <li v-for="item in t.band.items" :key="item">{{ item }}</li>
        </ul>
        <ul aria-hidden="true">
          <li v-for="item in t.band.items" :key="item">{{ item }}</li>
        </ul>
        <ul aria-hidden="true">
          <li v-for="item in t.band.items" :key="item">{{ item }}</li>
        </ul>
      </div>
    </div>

    <main id="lnh-main">
      <section class="lnh-video" aria-labelledby="lnh-video-title">
        <HomeVideo :locale="locale" :copy="t.video">
          <span class="lnh-kick">{{ t.video.kicker }}</span>
          <h2 id="lnh-video-title" class="lnh-display lnh-h2">{{ t.video.title[0] }}<br />{{ t.video.title[1] }}</h2>
          <p class="lnh-lead">{{ t.video.lead }}</p>
        </HomeVideo>
      </section>

      <section id="install" class="lnh-install" aria-labelledby="lnh-install-title">
        <div>
          <span class="lnh-kick">{{ t.install.kicker }}</span>
          <h2 id="lnh-install-title" class="lnh-display lnh-h2">
            {{ t.install.title.before }}<span v-if="t.install.title.lat" class="lnh-lat">{{ t.install.title.lat }}</span><br />{{
              t.install.title.after
            }}
          </h2>
          <p class="lnh-lead">{{ t.install.lead }}</p>
          <ol class="lnh-steps">
            <li v-for="(step, i) in t.install.steps" :key="i"><b aria-hidden="true">{{ i + 1 }}</b>{{ step }}</li>
          </ol>
        </div>
        <div>
          <InstallPrompt :copy="t.install" :url="links.installGuide" />
          <p class="lnh-alt">
            {{ t.install.alt }}
            <a :href="links.latestRelease"><HomeIcon name="download" /> {{ t.install.altDmg }}</a>
            <a :href="links.latestRelease">{{ t.install.altServer }}</a>
          </p>
        </div>
      </section>

      <section id="features" class="lnh-feats lnh-dots" aria-labelledby="lnh-feats-title">
        <div class="lnh-feats-head">
          <span class="lnh-kick">{{ t.features.kicker }}</span>
          <h2 id="lnh-feats-title" class="lnh-display lnh-h2 lnh-feats-title">{{ t.features.title }}</h2>
        </div>

        <article
          v-for="(row, i) in t.features.rows"
          :id="row.id"
          :key="row.id"
          class="lnh-row"
          :class="[{ 'lnh-row-r': i % 2 === 1 }, `lnh-row-${row.id}`]"
          :aria-labelledby="`lnh-row-${row.id}`"
        >
          <div class="lnh-row-text">
            <span class="lnh-num" aria-hidden="true">0{{ i + 1 }}</span>
            <h3 :id="`lnh-row-${row.id}`" class="lnh-display lnh-h3">
              {{ row.title.before }}<u>{{ row.title.mark }}</u>{{ row.title.after
              }}<span v-if="row.title.lat" class="lnh-lat">{{ row.title.lat }}</span>
            </h3>
            <p>{{ row.lead }}</p>
            <ul class="lnh-points">
              <li v-for="point in row.points" :key="point">{{ point }}</li>
              <li v-if="row.id === 'phone'">{{ iphone ? t.apps.point.ready : t.apps.point.soon }}</li>
            </ul>
            <template v-if="row.id === 'phone'">
              <div class="lnh-cta lnh-apps">
                <a class="lnh-btn lnh-btn-y" :href="links.androidApp"><HomeIcon name="download" /> {{ t.apps.android }}</a>
                <a v-if="iphone" class="lnh-btn lnh-btn-y" :href="links.iphoneApp"><HomeIcon name="download" /> {{ t.apps.iphone }}</a>
              </div>
              <p class="lnh-apps-note">{{ t.apps.note }}</p>
            </template>
            <ul v-if="row.id === 'agents'" class="lnh-logos" :aria-label="t.band.label">
              <li v-for="name in t.features.runtimes" :key="name">{{ name }}</li>
            </ul>
          </div>

          <div v-if="row.id === 'phone'" class="lnh-phone-art">
            <div class="lnh-phone-stage">
              <div class="lnh-ht lnh-phone-ht" aria-hidden="true"></div>
              <div class="lnh-c lnh-c-pink lnh-phone-c" aria-hidden="true"></div>
              <div class="lnh-phone">
                <div class="lnh-phone-status" aria-hidden="true"><span>9:41</span><i></i><em></em></div>
                <HomeShot name="phone" :locale="locale" :alt="row.alt" :width="390" :height="844" sizes="300px" :wide="false" />
              </div>
              <div class="lnh-pair" aria-hidden="true">
                <b>{{ t.features.pair.title }}</b>
                <img class="lnh-qr" :src="withBase('/home/pair-code.svg')" alt="" width="150" height="150" loading="lazy" />
                <span>{{ t.features.pair.address }}</span>
              </div>
              <div class="lnh-approval" aria-hidden="true">
                <i>{{ t.features.approval.kicker }}</i>
                <b>{{ t.features.approval.title }}</b>
                <code>npm test</code>
                <span><u>{{ t.features.approval.allow }}</u><u>{{ t.features.approval.deny }}</u></span>
              </div>
            </div>
          </div>
          <div v-else class="lnh-pic">
            <div class="lnh-c lnh-pic-c" aria-hidden="true"></div>
            <div class="lnh-frame">
              <HomeShot
                :name="row.id === 'agents' ? 'runner' : row.id === 'tasks' ? 'task' : 'plugins'"
                :locale="locale"
                :alt="row.alt"
                :height="row.id === 'plugins' ? 650 : 900"
                sizes="(min-width: 1100px) 56vw, 92vw"
              />
            </div>
          </div>
        </article>
      </section>

      <section class="lnh-oss" aria-labelledby="lnh-oss-title">
        <div>
          <h2 id="lnh-oss-title" class="lnh-display lnh-oss-big">
            <span class="lnh-lat">{{ t.oss.big }}</span><br />{{ t.oss.small }}
          </h2>
          <p class="lnh-lead">{{ t.oss.lead }}</p>
          <div class="lnh-cta">
            <a class="lnh-btn lnh-btn-k" :href="links.repo"><HomeIcon name="star" /> {{ t.oss.star }}</a>
            <a class="lnh-btn" :href="links.newIssue">{{ t.oss.issue }}</a>
          </div>
        </div>
        <ul class="lnh-cards">
          <li v-for="card in t.oss.cards" :key="card.kicker" class="lnh-card">
            <i>{{ card.kicker }}</i>
            <b>{{ card.title }}</b>
            <span>{{ card.body }}</span>
          </li>
        </ul>
      </section>

      <section class="lnh-final lnh-dots" aria-labelledby="lnh-final-title">
        <div class="lnh-c lnh-c-blue lnh-final-c1" aria-hidden="true"></div>
        <div class="lnh-c lnh-c-pink lnh-final-c2" aria-hidden="true"></div>
        <div class="lnh-c lnh-c-yellow lnh-final-c3" aria-hidden="true"></div>
        <div class="lnh-ht lnh-final-ht" aria-hidden="true"></div>
        <div class="lnh-final-in">
          <span class="lnh-kick">{{ t.final.kicker }}</span>
          <h2 id="lnh-final-title" class="lnh-display lnh-final-title">{{ t.final.title }}</h2>
          <div class="lnh-cta">
            <a class="lnh-btn lnh-btn-y" :href="links.latestRelease"><HomeIcon name="download" /> {{ t.final.download }}</a>
            <a class="lnh-btn lnh-btn-y" :href="links.androidApp"><HomeIcon name="download" /> {{ t.apps.android }}</a>
            <a v-if="iphone" class="lnh-btn lnh-btn-y" :href="links.iphoneApp"><HomeIcon name="download" /> {{ t.apps.iphone }}</a>
            <a class="lnh-btn" href="#install">{{ t.final.agent }}</a>
          </div>
          <p class="lnh-meta"><span data-release="">{{ release ?? t.hero.latest }}</span> · {{ t.hero.meta }}</p>
        </div>
        <i class="lnh-reg lnh-reg-l" aria-hidden="true"></i><i class="lnh-reg lnh-reg-r" aria-hidden="true"></i>
      </section>
    </main>

    <footer class="lnh-footer">
      <div class="lnh-footer-cols">
        <div class="lnh-footer-brand">
          <span class="lnh-logo">LOOP NOW</span>
          <p>{{ t.footer.tagline }}</p>
        </div>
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
        </nav>
        <nav :aria-label="t.footer.community">
          <h2>{{ t.footer.community }}</h2>
          <a :href="links.repo">{{ t.footer.github }}</a>
          <a :href="links.issues">{{ t.footer.issues }}</a>
          <a :href="withBase('/reference/contributing')">{{ t.footer.contributing }}</a>
          <a :href="otherHome" :hreflang="otherLang" :lang="otherLang">{{ t.footer.other }}</a>
        </nav>
      </div>
      <div class="lnh-footer-bot">
        <span class="lnh-footer-legal">
          <span>{{ t.footer.license }}</span>
          <a :href="local('/privacy')">{{ t.footer.privacy }}</a>
        </span>
        <a :href="links.repo">github.com/AI-for-anyone/loop-now</a>
      </div>
    </footer>
  </div>
</template>
