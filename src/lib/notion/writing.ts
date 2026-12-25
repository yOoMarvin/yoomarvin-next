import 'server-only'
import { cacheLife, cacheTag } from 'next/cache'
import { siteContent } from './snapshot'
import type { Post, PostMeta } from './types'

export async function getWritingPosts(): Promise<PostMeta[]> {
    'use cache'
    cacheLife('max')
    cacheTag('writing')

    return siteContent.posts.map(({ blocks: _blocks, ...meta }) => meta)
}

export async function getWritingPost(slug: string): Promise<Post | null> {
    'use cache'
    cacheLife('max')
    cacheTag('writing', `writing:${slug}`)

    // Null means "no such post" and nothing else. Swallowing an error here made
    // a transient failure render notFound(), which then got prerendered and
    // cached as a permanent 404.
    return siteContent.posts.find((post) => post.slug === slug) ?? null
}
