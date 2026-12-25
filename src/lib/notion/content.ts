import type {
    CaseStudy,
    ContentSnapshot,
    LikeableType,
    PageObjectResponse,
    Post,
    SnapshotKey,
    TilEntry,
    WorkMeta,
    WorkType,
} from './types'

/**
 * The property names and value the code outside this module needs too: the
 * connection's query filter and sort, and the likes write. The other names are
 * used only below.
 */
export const PROPERTIES = {
    status: 'Status',
    date: 'Date',
    likes: 'Likes',
} as const
export const PUBLISHED_STATUS = 'Published'

export interface SiteContent {
    /** Posts in the order the crawl returned them: newest first. */
    posts: Post[]
    /** Every listed work item, newest first. */
    work: WorkMeta[]
    /** The listed work items that have a page of their own, newest first. */
    caseStudies: CaseStudy[]
    /** TIL entries in the order the crawl returned them: newest first. */
    til: TilEntry[]
}

/**
 * Turns the build snapshot into what the site shows.
 *
 * This decodes every property the site shows and applies the visibility rule:
 * an item is shown when it is published and there is something to open. Whatever
 * is returned can be listed and linked as it is; whatever is not has no page
 * either. Two things happen elsewhere, with the names from `PROPERTIES`: the
 * connection's query already leaves drafts out, and the likes code writes counts.
 *
 * Throws, which fails the build, when a property is missing or has the wrong
 * type, and when an item with a page has a slug that can't be its URL. Hidden
 * items' properties are checked too, so a mismatch surfaces before publishing.
 */
export function readSiteContent(snapshot: ContentSnapshot): SiteContent {
    const work = readWork(snapshot)
    return {
        posts: readPosts(snapshot),
        work: work.map(({ item }) => item),
        caseStudies: work.flatMap(({ caseStudy }) => caseStudy ?? []),
        til: readTil(snapshot),
    }
}

function readPosts({ writing }: ContentSnapshot): Post[] {
    const claimSlug = slugClaims('writing')
    return writing.pages.flatMap((page) => {
        const read = propertyReader('writing', page)
        const post: Post = {
            id: page.id,
            title: read.title('Title'),
            slug: postSlug(read),
            date: read.date(PROPERTIES.date).start,
            excerpt: read.text('Excerpt'),
            likes: read.number(PROPERTIES.likes),
            blocks: writing.blocks[page.id] ?? [],
        }
        if (!isPublished(read.select(PROPERTIES.status)) || !post.slug) {
            return []
        }
        claimSlug(post)
        return [post]
    })
}

function postSlug(read: PropertyReader): string {
    return read.text('Slug').trim()
}

/**
 * What the likes code needs from a page: the key the site likes it by, which
 * is the slug for writing and the page id for TIL, and its count. It reads only
 * these properties, so likes keep working if an unrelated one is renamed.
 */
export function readLikeable(
    type: LikeableType,
    page: PageObjectResponse
): { key: string; likes: number } {
    const read = propertyReader(type, page)
    return {
        key: type === 'til' ? page.id : postSlug(read),
        likes: read.number(PROPERTIES.likes),
    }
}

function readTil({ til }: ContentSnapshot): TilEntry[] {
    return til.pages.flatMap((page) => {
        const read = propertyReader('til', page)
        const entry: TilEntry = {
            id: page.id,
            title: read.title('Title'),
            date: read.date(PROPERTIES.date).start,
            likes: read.number(PROPERTIES.likes),
            blocks: til.blocks[page.id] ?? [],
        }
        return isPublished(read.select(PROPERTIES.status)) ? [entry] : []
    })
}

function readWork({
    work,
}: ContentSnapshot): Array<{ item: WorkMeta; caseStudy?: CaseStudy }> {
    const claimSlug = slugClaims('work')
    return work.pages
        .flatMap((page) => {
            const read = propertyReader('work', page)
            const title = read.title('Title')
            // Lowercase in the work database, unlike `Slug` in the writing one.
            const slug = read.text('slug').trim() || slugify(title)
            const externalUrl = read.url('ExternalUrl')
            const isExternal = read.select('LinkMode') === 'External'
            const type = read.select('Type')
            const { start, end } = read.date(PROPERTIES.date)

            const item: WorkMeta = {
                id: page.id,
                title,
                href: isExternal ? externalUrl : slug && `/work/${slug}`,
                type: isWorkType(type) ? type : 'Others',
                date: start,
                dateEnd: end,
                excerpt: read.text('Excerpt'),
                coverImage: read.file('CoverImage'),
                icon: read.text('Icon').trim(),
            }
            if (!isPublished(read.select(PROPERTIES.status)) || !item.href) {
                return []
            }
            if (isExternal) return [{ item }]
            claimSlug({ title, slug })

            const blocks = work.blocks[page.id] ?? []
            return [{ item, caseStudy: { ...item, slug, blocks } }]
        })
        .sort((a, b) => timeOf(b.item) - timeOf(a.item))
}

function isPublished(status: string): boolean {
    return status === PUBLISHED_STATUS
}

/**
 * Checks the slugs of one database's pages as they are read. Links and routes
 * use a slug as it is, so one that needs escaping would lead to a 404, and of
 * two items with the same slug only the first would ever open.
 */
function slugClaims(database: SnapshotKey) {
    const titles = new Map<string, string>()

    return ({ title, slug }: { title: string; slug: string }): void => {
        const page = `Notion ${database} database: page "${title}" has the slug "${slug}"`
        if (!/^[a-z0-9._~-]+$/i.test(slug) || /^\.+$/.test(slug)) {
            throw new Error(
                `${page}, which can't be used as a URL. Use only letters a-z, ` +
                    'digits and hyphens.'
            )
        }
        const owner = titles.get(slug)
        if (owner !== undefined) {
            throw new Error(`${page}, which page "${owner}" already uses.`)
        }
        titles.set(slug, title)
    }
}

const WORK_TYPES: readonly string[] = [
    'Personal',
    'Inhouse',
    'Freelance',
    'Others',
] satisfies WorkType[]

function isWorkType(value: string): value is WorkType {
    return WORK_TYPES.includes(value)
}

function timeOf(item: WorkMeta): number {
    return item.date ? new Date(item.date).getTime() : 0
}

function slugify(value: string): string {
    return value
        .toLowerCase()
        .trim()
        .replace(/['"]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
}

type PropertyReader = ReturnType<typeof propertyReader>
type Property = PageObjectResponse['properties'][string]

/** Reads a page's properties by name and expected type; empty values are fine. */
function propertyReader(database: SnapshotKey, page: PageObjectResponse) {
    function property<T extends Property['type']>(
        name: string,
        type: T
    ): Extract<Property, { type: T }> {
        const value: Property | undefined = page.properties[name]
        if (value?.type !== type) {
            throw new Error(
                `Notion ${database} database: expected property "${name}" of ` +
                    `type ${type}, but it is ${value ? `of type ${value.type}` : 'missing'}.`
            )
        }
        return value as Extract<Property, { type: T }>
    }

    return {
        title: (name: string) =>
            plainText(property(name, 'title').title) || 'Untitled',
        text: (name: string) =>
            plainText(property(name, 'rich_text').rich_text),
        select: (name: string) => property(name, 'select').select?.name ?? '',
        number: (name: string) => property(name, 'number').number ?? 0,
        url: (name: string) => property(name, 'url').url ?? '',
        date: (name: string) => {
            const { date } = property(name, 'date')
            return { start: date?.start ?? null, end: date?.end ?? null }
        },
        file: (name: string): string | null => {
            const [file] = property(name, 'files').files
            if (file?.type === 'external') return file.external.url
            if (file?.type === 'file') return file.file.url
            return null
        },
    }
}

/** Notion splits text at every formatting change, so all parts are joined. */
function plainText(parts: Array<{ plain_text: string }>): string {
    return parts.map((part) => part.plain_text).join('')
}
