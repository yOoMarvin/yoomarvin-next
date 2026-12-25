import type { LikeableType } from '@/lib/notion/types'

export function likeableTypeOf(request: Request): LikeableType {
    const { searchParams } = new URL(request.url)
    return searchParams.get('type') === 'til' ? 'til' : 'writing'
}

interface LikesBackend {
    /** Resolves to the new count, or null if there is no such item. */
    addLikes: (
        type: LikeableType,
        key: string,
        count: number
    ) => Promise<number | null>
    refreshCounts: (type: LikeableType) => void
}

/**
 * Translates a like request and its outcome to HTTP. The browser drops a like
 * for good after a 4xx and retries it after a 5xx, so every Notion failure is
 * a 500, whatever status Notion gave.
 *
 * Kept out of `route.ts` so tests can run it: the route needs the server-only
 * Notion connection and Next's cache.
 */
export async function handleLike(
    request: Request,
    slug: string,
    { addLikes, refreshCounts }: LikesBackend
): Promise<Response> {
    const type = likeableTypeOf(request)

    const count = await readCount(request)
    if (count === null) {
        return errorResponse(
            400,
            'Body must be JSON with a count between 1 and 10'
        )
    }

    try {
        const likes = await addLikes(type, slug, count)
        if (likes === null) return errorResponse(404, 'Item not found')

        refreshCounts(type)
        return Response.json({ likes })
    } catch (error) {
        console.error(`Failed to add likes to ${type} "${slug}":`, error)
        return errorResponse(500, 'Failed to update likes')
    }
}

async function readCount(request: Request): Promise<number | null> {
    let body: { count?: unknown } | null
    try {
        body = await request.json()
    } catch {
        return null
    }
    const count = body?.count
    return typeof count === 'number' &&
        Number.isInteger(count) &&
        count >= 1 &&
        count <= 10
        ? count
        : null
}

function errorResponse(status: number, error: string): Response {
    return Response.json({ error }, { status })
}
