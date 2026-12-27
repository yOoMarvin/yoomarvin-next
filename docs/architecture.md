# Architecture

## Stack

- **Framework**: Next.js (latest), App Router, React 19
- **Language**: TypeScript (strict mode)
- **Styling**: Tailwind CSS v4 (CSS-based config)
- **Content**: Notion API (`@notionhq/client`) for writing, work and TIL; a static list for the projects on the homepage and in the sidebar
- **Icons**: Iconoir (`iconoir-react`)
- **Animation**: `motion` package
- **Dark mode**: CSS only. `globals.css` swaps the color tokens in a `prefers-color-scheme: dark` media query, so the site follows the system setting. There is no toggle and no theme library
- **Analytics**: `@vercel/analytics`, `@vercel/speed-insights`
- **Deployment**: Vercel

## Content Strategy

### Writing, work and TIL (Notion)

- `src/lib/notion/content.ts` turns the build snapshot into posts, work items and
  TIL entries. It decodes every property and decides what is visible; pages, the
  sitemap and social images use its results as they are. Two other places use
  property names, imported from here: the connection's query (`Status`, `Date`)
  and the likes write (`Likes`)
- An item is shown when its Status is `Published` and there is something to open.
  Everything else (drafts, archived items, posts without a slug, external work
  items without a URL) is in no list, no related items and no sitemap, and has no
  page
- Case studies live at the `slug` written in Notion, or at one made from the title
  when it is empty. The property is lowercase in the work database and `Slug` in
  the writing one
- A missing or wrongly typed property fails the build with the database and
  property name. An empty value does not
- A slug of an item with a page fails the build if it can't be used as a URL
  (`über-uns`, `My Slug`, `a/b`) or is taken by another item of its database. The
  error names the database, page and slug
- Cached with `'use cache'`, `cacheLife('max')`, and `cacheTag('writing')`, `'work'` or `'til'` — pages are built once and never re-fetched between deploys
- Block content rendered by `src/components/writing/render-blocks.tsx`
- Data layer: `content.ts` (decoding and visibility), `snapshot.ts` (loads the
  snapshot), and the cached accessors `writing.ts`, `work.ts` and `til.ts`

### One Notion crawl per build

`next build` does **not** talk to Notion. `scripts/sync-notion-assets.ts` runs as
`prebuild`, crawls the writing, work and TIL databases once, and writes
`src/generated/notion-content.json`. The data layer reads that snapshot.

This is not an optimisation, it is a correctness fix. The script and the build
used to crawl Notion independently, back to back — ~184 requests against
Notion's ~3 req/s limit, on a Vercel build machine with a single worker. The
build got rate limited mid-prerender, a cache fill blew Next's 50 s budget, and
the post that failed to render was prerendered as a permanent 404 under
`cacheLife('max')`. Do not reintroduce Notion calls into the prerender path.

- `src/lib/notion/snapshot.ts` — reads the snapshot; the only content data source
- The crawl asks Notion for published writing and TIL entries, newest first, and
  the site keeps that order. Work comes with drafts, and `content.ts` sorts it
- Content is therefore current as of `prebuild`, i.e. as of the deploy — which was
  already true under `cacheLife('max')`
- **Likes are the exception**: still read from and written to Notion at request
  time (`src/lib/notion/likes.ts`), batched per page and briefly cached

### One Notion connection

`src/lib/notion/connection.ts` is the only module that calls Notion. The crawl
and the likes code both use it, so authentication, database lookup, pagination,
the Published filter and retries exist once.

- Reads are retried up to three times on server errors, rate limits, timeouts
  and network failures (`retry.ts`). If they keep failing, the error is thrown
  and the build stops. Permanent errors, such as a bad token, fail at once
- Writes are never retried after a failure that may have been applied, because a
  repeated write could count a like twice. Only a rate limited write, which
  Notion rejected, is sent again. After any other temporary failure the likes
  code reads the page again, and reports success if the count got there
- The SDK's own retries are off, so the two don't multiply
- App code imports the shared, server-only instance from `client.ts`. The crawl
  and the tests call `connectToNotion()`; tests pass it the fake Notion in
  `tests/fake-notion.ts`

### Notion-hosted images

Notion file URLs are signed S3 URLs that expire after ~1 hour, so a deployed page
must never contain one. The crawl downloads every file Notion hosts and writes
its local path into the snapshot in place of the URL. Nothing is looked up at
render time.

- `src/lib/notion/crawl.ts` walks the databases; `assets.ts` finds the files,
  downloads them into `public/notion-assets/` and swaps the links. Images,
  videos, files and covers are all covered, wherever they sit on a page
- Links to files hosted elsewhere are left as written. A pasted link or an embed
  that points at Notion's own storage is downloaded like an upload
- Server errors, rate limits and network failures are retried up to three times
  (`retry.ts`). A download that still fails stops the build and names the page:
  re-upload or remove the file in Notion, then deploy again
- A file gets its final name only once it is complete, so an interrupted build
  never leaves a partial one to be reused. Complete files are not downloaded again
- `npm run dev` and `npm run build` crawl first; run `npm run sync-notion-assets`
  to refresh the content by hand

The content snapshot and `public/notion-assets/` are gitignored.

### Sample content and CI

CI checks every pull request from a clean checkout, without Notion credentials.
`npm run sample-content` installs the invented content in
`fixtures/sample-content.ts` in `src/generated/`, in place of a crawl.

- `npm run build:sample` builds with it; `npm run typecheck` needs either the
  sample or a real crawl to be installed first. `npm test` needs neither
- It cannot reach a deploy: the script refuses to run on Vercel, and
  `npm run build` always crawls Notion first and fails if it can't
- Running it locally replaces your crawled snapshot; `npm run sync-notion-assets`
  restores it
- Tests live in `tests/` and run on Node's built-in runner through `tsx`

### Curated projects (static)

- `src/lib/work-data.ts` holds the projects on the homepage and in the sidebar
- `/work` and `/work/[slug]` don't use it: every work item there comes from Notion
- No CMS needed — items change rarely and are hand-ordered

### Environment Variables

- `NOTION_TOKEN` — Notion integration secret
- `NOTION_WRITING_DB_ID` — writing database ID
- `NOTION_WORK_DB_ID` — work database ID
- `NOTION_TIL_DB_ID` — TIL database ID
- See `.env.example` for reference

## Conventions

### Components

- Server components by default
- Add `'use client'` only when using: hooks, browser APIs, event handlers
- One component per file
- File named same as component in kebab-case: `sidebar.tsx`, `post-row.tsx`

### Caching

- `'use cache'` directive on data-fetching functions (requires `cacheComponents: true` in `next.config.ts`)
- `cacheLife('max')` for Notion data — pages are produced at build time and never re-fetch Notion between deploys
- `cacheTag('writing' | 'work' | 'til')` for potential on-demand revalidation
- `generateStaticParams` pre-renders published posts and case studies at build time
- `partialPrefetching: true` — a link prefetches only a shell shared by all links to its route, without anything that depends on the URL. `/writing/[slug]` and `/work/[slug]` therefore read the slug inside `<Suspense>`; reading it outside makes `next dev` report an instant navigation insight
- Links to posts and case studies set `prefetch={true}`, which also fetches the page's own content once the link is on screen, so it opens without a loading state. Other routes don't read the URL, so their shell is the whole page and their links need nothing extra
- The first request for an unknown slug shows the 404 page with `noindex` but answers 200, because the shell is sent before the slug is checked. Later requests answer 404
- Likes are read on the client from `GET /api/likes?type=writing|til`, which returns every count for that type in one response — `/til` renders 29 LikeButtons and one request per button meant 29 Notion calls per page view. `src/lib/likes-store.ts` dedupes callers so the buttons share a single fetch
- That store owns everything about a visitor's likes except display and animation: the 10-like limit, `localStorage`, batching, retries and the count to show. A like that fails with a network error, 5xx, 408 or 429 is retried with backoff for about a minute, then again on the next click or visit; any other 4xx takes the like back. See [Delivering likes](#delivering-likes)
- That endpoint caches with `cacheLife('seconds')` so concurrent readers collapse onto one Notion request while counts still read as live
- The likes `POST` accepts only published posts and TIL entries: the item is looked up among the published pages of its database, by the same slug or id the site uses. An unknown item is a 404 and a malformed request a 400. Every Notion failure is a 500, even if Notion answered 4xx, because the browser drops a like after a 4xx
- The likes `POST` revalidates only the `likes:<type>` tag, never `writing`/`til`, with `{ expire: 0 }` so the next read is fresh — post pages stay static and are never rebuilt by a like; the client crossfades the fresh count on mount

### Delivering likes

`localStorage` holds, per item, the visitor's likes (`likes:<type>:<key>`), those
not delivered yet (`likes-unsent:…`) and, for 30 seconds after sending, the count
to expect (`likes-expected:…`). The key is the slug for writing and the page id
for TIL.

- Likes that were never sent, or whose request failed, stay stored. The next
  visit to that page sends them. They leave storage just before they are sent, so
  a second tab doesn't send them too
- A page has one request in flight per item. Hiding or leaving the page sends
  what is unsent, unless a request is already in flight, the last one failed or
  the browser is offline: then the likes stay stored
- A steady count matters more than an exact one. While a page is open its count
  never goes down, whatever the server answers; only a rejected like (4xx) is
  taken off again
- A new page starts from the higher of the server's count and the expected one, so
  a reload right after a like includes it. A wrong guess is gone with the next
  page load after those 30 seconds

Known limits:

- A request in flight when the page closes counts as delivered, because sending
  it again would double most likes given just before leaving. If it fails, the
  visitor's like is lost
- When the server's reply is lost while the page is open, the like is sent again
  and may count twice. The same goes for a failed Notion write that lands only
  after the server has checked for it
- Two visitors, or two tabs, that like the same item at the same moment can
  overwrite each other, because Notion can't increment a number. Two tabs that
  pick up the same stored likes within the same few milliseconds can both send
  them

### Routing

- `/` — Homepage
- `/about` — About page
- `/work` — All published work items
- `/work/[slug]` — Individual case study (published only, 404 for drafts)
- `/writing` — All blog posts (grouped by year, published only)
- `/writing/[slug]` — Individual post (published only, 404 for drafts)
- `/til` — Today I Learned, all entries on one page
- `/imprint` — Imprint
- `/privacy` — Privacy policy

### Redirects

- `/blog` → `/writing` (308 permanent)
- `/blog/:slug` → `/writing/:slug` (308 permanent)

### Utilities

- `cn()` in `src/lib/utils.ts` — always use for conditional Tailwind classes
- Never use string concatenation for class names

## File Structure

```
src/
├── app/
│   ├── layout.tsx              ← root layout with metadata, nav, footer
│   ├── page.tsx                ← homepage (Notion writing + static projects)
│   ├── about/page.tsx
│   ├── work/
│   │   ├── page.tsx            ← /work list
│   │   └── [slug]/page.tsx     ← /work/[slug] case study
│   ├── writing/
│   │   ├── page.tsx            ← /writing list
│   │   └── [slug]/
│   │       ├── page.tsx        ← /writing/[slug] post
│   │       └── opengraph-image.tsx
│   ├── til/page.tsx
│   ├── imprint/page.tsx
│   ├── privacy/page.tsx
│   ├── api/likes/
│   │   ├── route.ts            ← GET every like count of a type
│   │   ├── [slug]/route.ts     ← POST likes for one item
│   │   └── handle-like.ts      ← validates and applies a like
│   ├── sitemap.ts
│   ├── opengraph-image.tsx     ← default OG image
│   ├── error.tsx
│   └── not-found.tsx
├── components/
│   ├── footer.tsx
│   ├── icons/                  ← company logos on /about
│   ├── nav/                    ← navigation (menu, breadcrumb, sidebar)
│   ├── ui/                     ← shared UI components
│   ├── work/                   ← cards and grids on /work
│   └── writing/
│       ├── like-button.tsx     ← likes on posts and TIL entries
│       └── render-blocks.tsx   ← Notion block → React renderer
├── generated/                  ← content snapshot (gitignored)
├── lib/
│   ├── notion/
│   │   ├── connection.ts       ← the only module that calls Notion
│   │   ├── retry.ts            ← which Notion and download failures are retried, and when
│   │   ├── crawl.ts            ← the build crawl: Notion in, snapshot out
│   │   ├── assets.ts           ← downloads Notion-hosted files during the crawl
│   │   ├── likes.ts            ← reads and adds likes in Notion
│   │   ├── client.ts           ← the app's server-only connection
│   │   ├── types.ts            ← content, snapshot and like types
│   │   ├── content.ts          ← snapshot in, visible site content out
│   │   ├── snapshot.ts         ← loads the build snapshot through content.ts
│   │   ├── writing.ts          ← getWritingPosts, getWritingPost
│   │   ├── work.ts             ← getWorkItems, getCaseStudies, getWorkItem
│   │   └── til.ts              ← getTilEntries
│   ├── likes-store.ts          ← a visitor's likes in the browser: limit, storage, sending
│   ├── config.ts               ← site-wide values: name, url, social links, like limit
│   ├── social-metadata.ts      ← title, description and link preview of a content page
│   ├── http.ts                 ← which HTTP errors are temporary
│   ├── work-data.ts            ← static projects on the homepage and in the sidebar
│   ├── work-icons.ts           ← icon names used in Notion → Iconoir components
│   ├── about-data.ts           ← static experience + appearances
│   └── utils.ts                ← cn() helper
└── styles/
    └── globals.css             ← color tokens, Tailwind imports

fixtures/sample-content.ts      ← invented content for CI
scripts/                        ← the Notion crawl and the sample content installer
tests/
public/                         ← favicons, web manifest, photos, logos
```

## File Naming

- Pages: `page.tsx`
- Layouts: `layout.tsx`
- Components: `kebab-case.tsx`
- Utilities: `kebab-case.ts`
- Types: `types.ts` (co-located or in `src/lib/types.ts`)
