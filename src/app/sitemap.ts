import type { MetadataRoute } from 'next'
import { getWritingPosts } from '@/lib/notion/writing'
import { getCaseStudies } from '@/lib/notion/work'

const BASE_URL = 'https://marvinmessenzehl.com'

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
    const [posts, caseStudies] = await Promise.all([
        getWritingPosts(),
        getCaseStudies(),
    ])

    const staticRoutes: MetadataRoute.Sitemap = [
        { url: BASE_URL, changeFrequency: 'monthly', priority: 1 },
        { url: `${BASE_URL}/about`, changeFrequency: 'monthly', priority: 0.8 },
        { url: `${BASE_URL}/work`, changeFrequency: 'monthly', priority: 0.8 },
        {
            url: `${BASE_URL}/writing`,
            changeFrequency: 'weekly',
            priority: 0.8,
        },
        { url: `${BASE_URL}/til`, changeFrequency: 'weekly', priority: 0.8 },
    ]

    const postRoutes: MetadataRoute.Sitemap = posts.map((post) => ({
        url: `${BASE_URL}/writing/${post.slug}`,
        lastModified: post.date ? new Date(post.date) : undefined,
        changeFrequency: 'monthly',
        priority: 0.6,
    }))

    const workRoutes: MetadataRoute.Sitemap = caseStudies.map((item) => ({
        url: `${BASE_URL}${item.href}`,
        lastModified: item.date ? new Date(item.date) : undefined,
        changeFrequency: 'monthly',
        priority: 0.6,
    }))

    return [...staticRoutes, ...postRoutes, ...workRoutes]
}
