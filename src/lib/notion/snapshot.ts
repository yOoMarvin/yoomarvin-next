import 'server-only'
import snapshot from '@/generated/notion-content.json'
import { readSiteContent } from './content'
import type { ContentSnapshot } from './types'

/**
 * The site's content, read from the build-time snapshot that
 * `scripts/sync-notion-assets.ts` writes.
 *
 * The site is fully static: every page that renders Notion content is
 * prerendered, so the content only ever needs to be current as of the build.
 * Fetching it here instead of during prerender halves the build's Notion
 * traffic and, more importantly, keeps the rate limit off the prerender path —
 * a throttled request there blew Next's 50s cache-fill budget and failed the
 * build. Likes are the one thing still read from Notion at request time.
 *
 * Read once on import, so a schema mismatch stops the build straight away.
 *
 * The `as` cast is deliberate: TypeScript would otherwise infer a type for the
 * entire ~1 MB literal on every typecheck.
 */
export const siteContent = readSiteContent(
    snapshot as unknown as ContentSnapshot
)
