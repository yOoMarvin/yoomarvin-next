import { revalidateTag } from 'next/cache'
import { notion } from '@/lib/notion/client'
import { addLikes } from '@/lib/notion/likes'
import { handleLike } from '../handle-like'

export async function POST(
    request: Request,
    { params }: { params: Promise<{ slug: string }> }
) {
    const { slug } = await params

    return handleLike(request, slug, {
        addLikes: (type, key, count) => addLikes(notion, type, key, count),
        // Only the counts: pages don't use this tag, so a like never rebuilds
        // one. `expire: 0` because 'max' would serve the old count once more,
        // and a reload right after a like would seem to lose it.
        refreshCounts: (type) => revalidateTag(`likes:${type}`, { expire: 0 }),
    })
}
