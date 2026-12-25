/**
 * The only way this project talks to Notion. The build crawl
 * (`scripts/sync-notion-assets.ts`) and the likes code share it, so both get
 * the same database lookup, pagination, Published filter and retries.
 *
 * No `server-only` import here: that would stop the crawl script and the tests
 * from loading it. App code imports the shared instance from `client.ts`.
 */

import {
    APIErrorCode,
    Client,
    isFullPage,
    isNotionClientError,
} from '@notionhq/client'
import type { ClientOptions } from '@notionhq/client/build/src/Client'
import type {
    QueryDataSourceParameters,
    UpdatePageParameters,
} from '@notionhq/client/build/src/api-endpoints'
import { isTransient, withRetries, type Sleep } from './retry'
import type { NotionBlock, PageObjectResponse, SnapshotKey } from './types'

const DATABASES: Record<SnapshotKey, { env: string; publishedOnly: boolean }> =
    {
        writing: { env: 'NOTION_WRITING_DB_ID', publishedOnly: true },
        // Work has no Status filter in Notion; the app drops hidden items in
        // memory instead.
        work: { env: 'NOTION_WORK_DB_ID', publishedOnly: false },
        til: { env: 'NOTION_TIL_DB_ID', publishedOnly: true },
    }

/** A condition on one property, e.g. `{ property: 'Slug', rich_text: … }`. */
export type PagePropertyFilter = Extract<
    NonNullable<QueryDataSourceParameters['filter']>,
    { property: string }
>

const PUBLISHED: PagePropertyFilter = {
    property: 'Status',
    select: { equals: 'Published' },
}

export interface NotionConnectionOptions {
    env?: Record<string, string | undefined>
    fetch?: ClientOptions['fetch']
    sleep?: Sleep
}

export function connectToNotion({
    env = process.env,
    fetch,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}: NotionConnectionOptions = {}) {
    const client = new Client({
        auth: requireEnv('NOTION_TOKEN'),
        fetch,
        // Retries live in retry.ts; the SDK's own would multiply them.
        retry: false,
    })
    const dataSourceIds = new Map<SnapshotKey, string>()

    function read<T>(request: () => Promise<T>): Promise<T> {
        return withRetries(request, isTransient, sleep)
    }

    // A failed write may still have been applied, and repeating it could count a
    // like twice. A rate limit is the exception: Notion rejected the request
    // before doing anything and asks for it to be sent again.
    function write<T>(request: () => Promise<T>): Promise<T> {
        return withRetries(
            request,
            (error) =>
                isNotionClientError(error) &&
                error.code === APIErrorCode.RateLimited,
            sleep
        )
    }

    function requireEnv(name: string): string {
        const value = env[name]
        if (!value) {
            throw new Error(`Missing required environment variable: ${name}`)
        }
        return value
    }

    async function resolveDataSourceId(key: SnapshotKey): Promise<string> {
        const known = dataSourceIds.get(key)
        if (known) return known

        const databaseId = requireEnv(DATABASES[key].env)
        const database = await read(() =>
            client.databases.retrieve({ database_id: databaseId })
        )
        const dataSourceId =
            'data_sources' in database
                ? database.data_sources[0]?.id
                : undefined
        if (!dataSourceId) {
            throw new Error(
                `No data sources found on database ${databaseId}. ` +
                    'Ensure the database is shared with the integration.'
            )
        }

        dataSourceIds.set(key, dataSourceId)
        return dataSourceId
    }

    /**
     * Every page of a database, newest first. Drafts are left out, except for
     * work. `where` narrows the result further. The snapshot keeps this filter
     * and order, so the app reads it without filtering or sorting again.
     */
    async function getPages(
        key: SnapshotKey,
        where?: PagePropertyFilter
    ): Promise<PageObjectResponse[]> {
        const conditions = [
            ...(DATABASES[key].publishedOnly ? [PUBLISHED] : []),
            ...(where ? [where] : []),
        ]
        const dataSourceId = await resolveDataSourceId(key)
        const results = await collect((start_cursor) =>
            read(() =>
                client.dataSources.query({
                    data_source_id: dataSourceId,
                    filter: conditions.length ? { and: conditions } : undefined,
                    sorts: [{ property: 'Date', direction: 'descending' }],
                    start_cursor,
                    page_size: 100,
                })
            )
        )
        return results.filter((result) => isFullPage(result))
    }

    /** A page's block tree, with nested blocks under `children`. */
    async function getBlocks(parentId: string): Promise<NotionBlock[]> {
        const results = await collect((start_cursor) =>
            read(() =>
                client.blocks.children.list({
                    block_id: parentId,
                    start_cursor,
                    page_size: 100,
                })
            )
        )

        // Sequential on purpose: Notion allows ~3 requests per second.
        const blocks: NotionBlock[] = []
        for (const block of results) {
            if (!('type' in block)) continue
            blocks.push(
                block.has_children
                    ? { ...block, children: await getBlocks(block.id) }
                    : block
            )
        }
        return blocks
    }

    /**
     * Any page the integration can read, whatever its database or status.
     * Rejects with Notion's `object_not_found` if there is none.
     */
    async function getPage(pageId: string): Promise<PageObjectResponse> {
        const page = await read(() =>
            client.pages.retrieve({ page_id: pageId })
        )
        return page as PageObjectResponse
    }

    async function updatePage(
        pageId: string,
        properties: NonNullable<UpdatePageParameters['properties']>
    ): Promise<void> {
        await write(() => client.pages.update({ page_id: pageId, properties }))
    }

    return { getPages, getBlocks, getPage, updatePage }
}

export type NotionConnection = ReturnType<typeof connectToNotion>

interface ResultList<T> {
    results: T[]
    has_more: boolean
    next_cursor: string | null
}

/** Follows the cursors of a paginated endpoint, one request at a time. */
async function collect<T>(
    fetchList: (cursor?: string) => Promise<ResultList<T>>
): Promise<T[]> {
    const items: T[] = []
    let cursor: string | undefined
    do {
        const list = await fetchList(cursor)
        items.push(...list.results)
        cursor = list.has_more ? (list.next_cursor ?? undefined) : undefined
    } while (cursor)
    return items
}
