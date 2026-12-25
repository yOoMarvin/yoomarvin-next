export const siteConfig = {
    name: 'Marvin Messenzehl',
    description: 'AI architect turning hype into tools people actually use.',
    url: 'https://marvinmessenzehl.com',
} as const

/**
 * A page that sets `openGraph` or `twitter` replaces the layout's whole object,
 * so any page doing that has to spread these site-wide values back in.
 */
export const sharedOpenGraph = {
    siteName: siteConfig.name,
    locale: 'en_US',
} as const

export const sharedTwitter = { card: 'summary' } as const

/** How often one visitor can like an item, and the most one request can add. */
export const MAX_LIKES = 10

export const socialLinks = [
    {
        label: 'LinkedIn',
        href: 'https://www.linkedin.com/in/marvin-messenzehl/',
    },
    { label: 'Twitter', href: 'https://twitter.com/yoomarvin' },
    { label: 'GitHub', href: 'https://github.com/yoomarvin' },
] as const
