/**
 * The single Notion crawl for a build: every page and block of the writing,
 * work and TIL databases, with Notion-hosted files already replaced by local
 * copies. `scripts/sync-notion-assets.ts` runs it and writes the result.
 */

import { localizeAssets, type AssetOptions } from './assets'
import type { NotionConnection } from './connection'
import type {
    ContentSnapshot,
    DatabaseSnapshot,
    PageObjectResponse,
    SnapshotKey,
} from './types'

export interface CrawlOptions extends AssetOptions {
    notion: NotionConnection
    log: (message: string) => void
}

export async function crawlContent({
    notion,
    log,
    ...assets
}: CrawlOptions): Promise<ContentSnapshot> {
    async function crawlDatabase(key: SnapshotKey): Promise<DatabaseSnapshot> {
        const snapshot: DatabaseSnapshot = { pages: [], blocks: {} }
        // Notion rejects the query if a property it filters or sorts by was
        // renamed, but its error doesn't say in which database.
        const pages = await notion.getPages(key).catch((error: Error) => {
            throw new Error(
                `Could not read the Notion ${key} database: ${error.message}`,
                { cause: error }
            )
        })
        for (const page of pages) {
            const blocks = await notion.getBlocks(page.id)
            const local = await localizeAssets({ page, blocks }, assets).catch(
                (error: Error) => {
                    throw new Error(
                        `${key} page "${titleOf(page)}" (${page.url}): ${error.message}`,
                        { cause: error }
                    )
                }
            )
            snapshot.pages.push(local.page)
            snapshot.blocks[page.id] = local.blocks
        }
        log(`  ${key}: ${snapshot.pages.length} page(s)`)
        return snapshot
    }

    // Sequential on purpose. Notion allows ~3 requests/second and Vercel builds
    // on a single worker; running the three databases in parallel is what used
    // to push this over the limit.
    return {
        generatedAt: new Date().toISOString(),
        writing: await crawlDatabase('writing'),
        work: await crawlDatabase('work'),
        til: await crawlDatabase('til'),
    }
}

function titleOf(page: PageObjectResponse): string {
    const property = Object.values(page.properties).find(
        (property) => property.type === 'title'
    )
    return property?.title.map((text) => text.plain_text).join('') || 'Untitled'
}
