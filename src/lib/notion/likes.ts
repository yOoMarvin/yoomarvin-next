import type { NotionConnection } from './connection'
import { PROPERTIES, readLikeable } from './content'
import { mayHaveBeenApplied } from './retry'
import type { LikeableItem, LikeableType } from './types'

/** Every published item's like count, by the key the site likes it by. */
export async function readLikes(
    notion: NotionConnection,
    type: LikeableType
): Promise<Record<string, number>> {
    const counts: Record<string, number> = {}
    for (const page of await notion.getPages(type)) {
        const { key, likes } = readLikeable(type, page)
        if (key) counts[key] = likes
    }
    return counts
}

/**
 * Adds likes to a published post or TIL entry and returns its new count, or
 * null if there is no such item. Anything else that goes wrong throws.
 */
export async function addLikes(
    notion: NotionConnection,
    { type, key }: LikeableItem,
    count: number
): Promise<number | null> {
    // Looked up among the published items instead of by id or slug, so a page
    // from another database, a draft or an invalid id is simply not found.
    const pages = await notion.getPages(type)
    const match = pages.find((page) => readLikeable(type, page).key === key)
    if (!match) return null

    // Read again so the count is as fresh as possible: Notion can't increment,
    // and a like added since would be overwritten.
    const readCount = async () =>
        readLikeable(type, await notion.getPage(match.id)).likes
    const likes = (await readCount()) + count
    try {
        await notion.updatePage(match.id, {
            [PROPERTIES.likes]: { number: likes },
        })
        return likes
    } catch (error) {
        // Only the reply may have been lost. Reporting a failure would make the
        // browser send the likes again, so check whether they were counted.
        if (mayHaveBeenApplied(error)) {
            const current = await readCount().catch(() => 0)
            if (current >= likes) return current
        }
        throw error
    }
}
