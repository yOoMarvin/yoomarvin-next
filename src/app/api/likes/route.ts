import { cacheLife, cacheTag } from 'next/cache'
import { notion } from '@/lib/notion/client'
import { readLikes } from '@/lib/notion/likes'
import type { LikeableType } from '@/lib/notion/types'
import { likeableTypeOf } from './handle-like'

/**
 * Cached with the 'seconds' profile rather than 'max': counts should still
 * read as live (see docs/architecture.md), but concurrent readers collapse
 * onto one Notion request instead of each issuing their own.
 */
async function getLikes(type: LikeableType): Promise<Record<string, number>> {
    'use cache'
    cacheLife('seconds')
    cacheTag(`likes:${type}`)

    return readLikes(notion, type)
}

/**
 * Every like count for one content type, so a page renders its LikeButtons
 * from a single request instead of one per button.
 */
export async function GET(request: Request) {
    const type = likeableTypeOf(request)

    try {
        return Response.json({ likes: await getLikes(type) })
    } catch (error) {
        console.error(`Failed to fetch ${type} likes:`, error)
        return Response.json(
            { error: 'Failed to fetch likes' },
            { status: 500 }
        )
    }
}
