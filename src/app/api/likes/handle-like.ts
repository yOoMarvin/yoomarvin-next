import { MAX_LIKES } from '@/lib/config'
import type { LikeableItem, LikeableType } from '@/lib/notion/types'

export function likeableTypeOf(request: Request): LikeableType {
    const { searchParams } = new URL(request.url)
    return searchParams.get('type') === 'til' ? 'til' : 'writing'
}

interface LikesBackend {
    /** Resolves to the new count, or null if there is no such item. */
    addLikes: (item: LikeableItem, count: number) => Promise<number | null>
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
    key: string,
    { addLikes, refreshCounts }: LikesBackend
): Promise<Response> {
    const item = { type: likeableTypeOf(request), key }

    const count = await readCount(request)
    if (count === null) {
        return errorResponse(
            400,
            `Body must be JSON with a count between 1 and ${MAX_LIKES}`
        )
    }

    try {
        const likes = await addLikes(item, count)
        if (likes === null) return errorResponse(404, 'Item not found')

        refreshCounts(item.type)
        return Response.json({ likes })
    } catch (error) {
        console.error(`Failed to add likes to ${item.type} "${key}":`, error)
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
        count <= MAX_LIKES
        ? count
        : null
}

function errorResponse(status: number, error: string): Response {
    return Response.json({ error }, { status })
}
