# Architecture

## Stack

- **Framework**: Next.js (latest), App Router, React 19
- **Language**: TypeScript (strict mode)
- **Styling**: Tailwind CSS v4 (CSS-based config)
- **Content**: Notion API (`@notionhq/client`) for writing, work and TIL; a static list for the homepage projects
- **Icons**: Iconoir (`iconoir-react`)
- **Animation**: `motion` package
- **Theming**: `next-themes` (system preference only)
- **Analytics**: `@vercel/analytics`, `@vercel/speed-insights`
- **Deployment**: Vercel

## Content Strategy

### Writing, work and TIL (Notion)

- `src/lib/notion/content.ts` turns the build snapshot into posts, work items and
  TIL entries. It is the only place that knows the content databases' property
  names and decides what is visible; pages, the sitemap and social images use
  its results as they are
- An item is shown when its Status is `Published` and there is something to open.
  Everything else (drafts, archived items, posts without a slug, external work
  items without a URL) is in no list, no related items and no sitemap, and has no
  page
- Case studies live at the `slug` written in Notion, or at one made from the title
  when it is empty. The property is lowercase in the work database and `Slug` in
  the writing one
- A missing or wrongly typed property fails the build with the database and
  property name. An empty value does not
- Cached with `'use cache'`, `cacheLife('max')`, and `cacheTag('writing')` — pages are built once and never re-fetched between deploys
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
- The crawl sends the same filters and sorts the data layer used to send, so
  writing and TIL entries are consumed in snapshot order without re-sorting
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
  Notion rejected, is sent again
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
- Links to files hosted elsewhere are left as written. A pasted link that points
  at Notion's own storage is downloaded like an upload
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

- `npm run build:sample` builds with it; `npm run typecheck` and `npm test` need
  either the sample or a real crawl to be installed first
- It cannot reach a deploy: the script refuses to run on Vercel, and
  `npm run build` always crawls Notion first and fails if it can't
- Running it locally replaces your crawled snapshot; `npm run sync-notion-assets`
  restores it
- Tests live in `tests/` and run on Node's built-in runner through `tsx`

### Homepage projects (static)

- Curated list in `src/lib/work-data.ts`
- No CMS needed — items change rarely and are hand-ordered

### Environment Variables

- `NOTION_TOKEN` — Notion integration secret
- `NOTION_WRITING_DB_ID`, `NOTION_WORK_DB_ID`, `NOTION_TIL_DB_ID` — Notion database IDs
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
- `generateStaticParams` pre-renders published posts at build time
- Likes are read on the client from `GET /api/likes?type=writing|til`, which returns every count for that type in one response — `/til` renders 29 LikeButtons and one request per button meant 29 Notion calls per page view. `src/lib/likes-store.ts` dedupes callers so the buttons share a single fetch
- That store owns everything about a visitor's likes except display and animation: the 10-like limit, `localStorage`, batching, retries and the count to show. A like that fails with a network error, 5xx, 408 or 429 is retried with backoff for about a minute, then again on the next click or visit; any other 4xx takes the like back. Unsent likes live in memory, so they are sent when the page is left but not kept across a full reload
- That endpoint caches with `cacheLife('seconds')` so concurrent readers collapse onto one Notion request while counts still read as live
- The likes `POST` accepts only published posts and TIL entries: the item is looked up among the published pages of its database, by the same slug or id the site uses. An unknown item is a 404 and a malformed request a 400. Every Notion failure is a 500, even if Notion answered 4xx, because the browser drops a like after a 4xx
- The likes `POST` revalidates only the `likes:<type>` tag, never `writing`/`til`, with `{ expire: 0 }` so the next read is fresh — post pages stay static and are never rebuilt by a like; the client crossfades the fresh count on mount

### Routing

- `/` — Homepage
- `/about` — About page
- `/work` — All published work items
- `/work/[slug]` — Individual case study
- `/writing` — All blog posts (grouped by year, published only)
- `/writing/[slug]` — Individual post (published only, 404 for drafts)
- `/lab` — Experiments and UI playground
- `/lab/[slug]` — Individual experiment
- `/now` — What I'm focused on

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
│   ├── page.tsx                ← homepage (Notion writing + static work)
│   ├── favicon.ico             ← browser tab icon
│   ├── icon.png                ← PWA icon (192x192)
│   ├── apple-icon.png          ← iOS icon (180x180)
│   ├── opengraph-image.tsx     ← default OG image
│   ├── writing/
│   │   ├── page.tsx            ← /writing list
│   │   └── [slug]/
│   │       ├── page.tsx        ← /writing/[slug] detail
│   │       └── opengraph-image.tsx
│   └── ...
├── components/
│   ├── nav/                    ← navigation (menu, breadcrumb, sidebar)
│   ├── ui/                     ← shared UI components
│   └── writing/
│       └── render-blocks.tsx   ← Notion block → React renderer
├── lib/
│   ├── notion/
│   │   ├── connection.ts       ← the only module that calls Notion
│   │   ├── retry.ts            ← which Notion failures are retried, and when
│   │   ├── crawl.ts            ← the build crawl: Notion in, snapshot out
│   │   ├── assets.ts           ← downloads Notion-hosted files during the crawl
│   │   ├── client.ts           ← the app's server-only connection
│   │   ├── types.ts            ← PostMeta, Post, re-exported Notion types
│   │   ├── content.ts          ← snapshot in, visible site content out
│   │   ├── snapshot.ts         ← loads the build snapshot through content.ts
│   │   ├── writing.ts          ← getWritingPosts, getWritingPost
│   │   ├── work.ts             ← getWorkItems, getCaseStudies, getWorkItem
│   │   └── til.ts              ← getTilEntries
│   ├── work-data.ts            ← static homepage projects
│   ├── about-data.ts           ← static experience + appearances
│   └── utils.ts                ← cn() helper
└── styles/
    └── globals.css             ← CSS variables, Tailwind imports
```

## File Naming

- Pages: `page.tsx`
- Layouts: `layout.tsx`
- Components: `kebab-case.tsx`
- Utilities: `kebab-case.ts`
- Types: `types.ts` (co-located or in `src/lib/types.ts`)
