import type { Metadata } from 'next'
import { sharedOpenGraph, sharedTwitter } from './config'

/**
 * A content page's title, description and link preview.
 *
 * `openGraph` holds what differs per page. Leave `images` out of it for a route
 * with its own opengraph-image file: even an undefined one would override that
 * file. A route without one has to pass the inherited images, because setting
 * `openGraph` drops them.
 */
export function socialMetadata(
    { title, excerpt }: { title: string; excerpt: string },
    openGraph: NonNullable<Metadata['openGraph']>
): Metadata {
    const text = { title, description: excerpt }
    return {
        ...text,
        openGraph: { ...sharedOpenGraph, ...text, ...openGraph },
        twitter: { ...sharedTwitter, ...text },
    }
}
