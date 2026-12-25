/**
 * A stand-in for Notion's HTTP API, so tests run the real SDK and connection
 * against known content. Response and error shapes follow Notion's API docs.
 * It fails loudly on anything it doesn't support rather than guessing.
 */

import type { NotionConnectionOptions } from '../src/lib/notion/connection'

export interface FakePage {
    object: 'page'
    id: string
    url: string
    properties: Record<string, Record<string, unknown>>
}

/** A paragraph, unless `type` and the field named after it say otherwise. */
export interface FakeBlock {
    id: string
    type?: string
    children?: FakeBlock[]
    [content: string]: unknown
}

interface FakeContent {
    writing?: FakePage[]
    work?: FakePage[]
    til?: FakePage[]
    /** Page id -> the page's block tree. */
    blocks?: Record<string, FakeBlock[]>
}

interface RecordedRequest {
    method: string
    path: string
    body: Record<string, unknown>
}

type Failure = () => Response | Promise<Response>

export function fakePage(
    id: string,
    status: 'Published' | 'Draft' = 'Published',
    slug = id
): FakePage {
    return {
        object: 'page',
        id,
        url: `https://notion.example/${id}`,
        properties: {
            Status: { type: 'select', select: { name: status } },
            Slug: { type: 'rich_text', rich_text: [{ plain_text: slug }] },
            Date: { type: 'date', date: null },
            Likes: { type: 'number', number: 0 },
        },
    }
}

/** An error reported by Notion itself. */
export function notionError(
    status: number,
    code: string,
    headers: Record<string, string> = {}
): Failure {
    return () =>
        Response.json(
            { object: 'error', status, code, message: `fake ${code}` },
            { status, headers }
        )
}

export class FakeNotion {
    readonly requests: RecordedRequest[] = []
    /** How long the connection waited before each retry, in milliseconds. */
    readonly waits: number[] = []
    maxConcurrentRequests = 0

    private readonly failures: Failure[] = []
    private writeFailure: Failure | undefined
    private appliesFailedWrites = false
    private openRequests = 0

    constructor(private readonly content: FakeContent = {}) {}

    /** Makes the next requests fail, one per given failure. */
    failNext(...failures: Failure[]): void {
        this.failures.push(...failures)
    }

    /** Makes every write fail, while reads keep working. */
    failWrites(failure: Failure): void {
        this.writeFailure = failure
    }

    /** Applies every write, but answers with a failure all the same. */
    loseWriteReplies(failure: Failure): void {
        this.writeFailure = failure
        this.appliesFailedWrites = true
    }

    get options(): NotionConnectionOptions {
        return {
            env: {
                NOTION_TOKEN: 'fake-token',
                NOTION_WRITING_DB_ID: 'db-writing',
                NOTION_WORK_DB_ID: 'db-work',
                NOTION_TIL_DB_ID: 'db-til',
            },
            fetch: (url, init) => this.fetch(url, init),
            sleep: async (ms) => {
                this.waits.push(ms)
            },
        }
    }

    private async fetch(
        url: string,
        init: { method?: string; body?: unknown } = {}
    ): Promise<Response> {
        this.openRequests++
        this.maxConcurrentRequests = Math.max(
            this.maxConcurrentRequests,
            this.openRequests
        )
        try {
            // Yields, so requests sent in parallel really overlap.
            await new Promise((resolve) => setImmediate(resolve))
            const { pathname, searchParams } = new URL(url)
            const request = {
                method: init.method ?? 'GET',
                path: pathname.replace('/v1/', ''),
                body: init.body ? JSON.parse(String(init.body)) : {},
            }
            this.requests.push(request)

            if (request.method === 'PATCH' && this.appliesFailedWrites) {
                this.respond(request, searchParams)
            }
            const failure =
                this.failures.shift() ??
                (request.method === 'PATCH' ? this.writeFailure : undefined)
            return failure
                ? await failure()
                : this.respond(request, searchParams)
        } finally {
            this.openRequests--
        }
    }

    private respond(
        { method, path, body }: RecordedRequest,
        query: URLSearchParams
    ): Response {
        const [resource, id, action] = path.split('/')
        const route = [method, resource, action].filter(Boolean).join(' ')

        switch (route) {
            case 'GET databases':
                return Response.json({
                    object: 'database',
                    id,
                    data_sources: [{ id: id.replace('db-', 'ds-') }],
                })
            case 'POST data_sources query': {
                const pages = this.database(id.replace('ds-', ''))
                const unknown = propertiesUsedBy(body).find((name) =>
                    pages.some((page) => !(name in page.properties))
                )
                if (unknown) return unknownProperty(unknown)
                return paginate(
                    pages.filter((page) => matches(page, body.filter)),
                    body.start_cursor as string | undefined,
                    body.page_size as number | undefined
                )
            }
            case 'GET blocks children':
                return paginate(
                    this.childrenOf(id).map(({ children, ...block }) => ({
                        object: 'block',
                        type: 'paragraph',
                        ...block,
                        has_children: Boolean(children?.length),
                    })),
                    query.get('start_cursor') ?? undefined,
                    Number(query.get('page_size') ?? 100)
                )
            case 'GET pages': {
                const page = this.findPage(id)
                return page ? Response.json(page) : objectNotFound()
            }
            case 'PATCH pages': {
                const page = this.findPage(id)
                if (!page) return objectNotFound()
                for (const [name, value] of Object.entries(
                    body.properties as FakePage['properties']
                )) {
                    page.properties[name] = {
                        ...page.properties[name],
                        ...value,
                    }
                }
                return Response.json(page)
            }
            default:
                throw new Error(`Fake Notion has no route "${route}"`)
        }
    }

    private database(name: string): FakePage[] {
        return this.content[name as 'writing' | 'work' | 'til'] ?? []
    }

    private findPage(id: string): FakePage | undefined {
        return ['writing', 'work', 'til']
            .flatMap((name) => this.database(name))
            .find((page) => page.id === id)
    }

    private childrenOf(id: string): FakeBlock[] {
        const trees = this.content.blocks ?? {}
        if (trees[id]) return trees[id]

        const pending = Object.values(trees).flat()
        for (const block of pending) {
            if (block.id === id) return block.children ?? []
            pending.push(...(block.children ?? []))
        }
        return []
    }
}

/** Notion rejects a query that filters or sorts by a property it lacks. */
function propertiesUsedBy(query: Record<string, unknown>): string[] {
    const { filter, sorts = [] } = query as {
        filter?: { property: string }
        sorts?: { property: string }[]
    }
    return [...(filter ? [filter] : []), ...sorts].map((use) => use.property)
}

function unknownProperty(name: string): Response {
    return Response.json(
        {
            object: 'error',
            status: 400,
            code: 'validation_error',
            message: `Could not find property with name or id: ${name}`,
        },
        { status: 400 }
    )
}

function objectNotFound() {
    return notionError(404, 'object_not_found')() as Response
}

function paginate(
    items: object[],
    startCursor?: string,
    pageSize = 100
): Response {
    // Notion never returns more than 100 results at once.
    const start = startCursor ? Number(startCursor.replace('cursor-', '')) : 0
    const end = start + Math.min(pageSize, 100)
    const hasMore = end < items.length
    return Response.json({
        object: 'list',
        results: items.slice(start, end),
        has_more: hasMore,
        next_cursor: hasMore ? `cursor-${end}` : null,
    })
}

interface FakeFilter {
    property?: string
    select?: { equals: string }
}

function matches(page: FakePage, rawFilter: unknown): boolean {
    if (rawFilter === undefined) return true
    const filter = rawFilter as FakeFilter
    const property = page.properties[filter.property ?? ''] as
        | { select?: { name: string } }
        | undefined
    if (filter.select) return property?.select?.name === filter.select.equals
    throw new Error(
        `Fake Notion can't apply filter ${JSON.stringify(rawFilter)}`
    )
}
