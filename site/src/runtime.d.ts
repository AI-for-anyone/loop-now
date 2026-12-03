// The parts of the Workers runtime the site Worker uses that the Node typings (tsconfig.json) do not describe.

interface HTMLRewriterElement {
  setAttribute(name: string, value: string): HTMLRewriterElement
  /** Replaces the element's content; as text (escaped) unless html is set. */
  setInnerContent(content: string, options?: { html?: boolean }): HTMLRewriterElement
}

/** Rewrites an HTML response as it streams through: https://developers.cloudflare.com/workers/runtime-apis/html-rewriter/ */
declare class HTMLRewriter {
  on(selector: string, handlers: { element?(element: HTMLRewriterElement): void }): HTMLRewriter
  transform(response: Response): Response
}

/** The data center's cache: https://developers.cloudflare.com/workers/runtime-apis/cache/ */
declare const caches: { readonly default: import('./release').CacheLike }
