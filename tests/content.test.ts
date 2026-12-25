import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sampleContent } from '../fixtures/sample-content'
import { readSiteContent } from '../src/lib/notion/content'
import type { ContentSnapshot, SnapshotKey } from '../src/lib/notion/types'

test('case studies live at their authored slug, or their title without one', () => {
    const { caseStudies } = readSiteContent(sampleContent)

    assert.deepEqual(
        caseStudies.map(({ title, slug, href }) => ({ title, slug, href })),
        [
            {
                title: "Marvin's Sample+ App",
                slug: 'marvins-sample-app',
                href: '/work/marvins-sample-app',
            },
            {
                title: 'Sample case study',
                slug: 'sample-work',
                href: '/work/sample-work',
            },
        ]
    )
})

for (const slug of ['über-uns', 'My Slug', 'a/b', 'what?', '..']) {
    for (const [database, property] of [
        ['writing', 'Slug'],
        ['work', 'slug'],
    ] as const) {
        test(`a ${database} slug that can't be a URL ("${slug}") fails the build`, () => {
            const snapshot = structuredClone(sampleContent)
            const page = snapshot[database].pages[0]
            page.properties[property] = richText(slug)

            assert.throws(
                () => readSiteContent(snapshot),
                (error: Error) =>
                    error.message.includes(database) &&
                    error.message.includes(`"${slug}"`) &&
                    error.message.includes(
                        database === 'work'
                            ? 'Sample case study'
                            : 'Sample post'
                    )
            )
        })
    }
}

test('two posts with the same slug fail the build', () => {
    const snapshot = structuredClone(sampleContent)
    const [post] = snapshot.writing.pages
    const twin = { ...structuredClone(post), id: 'twin' }
    twin.properties.Title = {
        id: 'title',
        type: 'title',
        title: richText('Twin post').rich_text,
    }
    snapshot.writing.pages.push(twin)

    assert.throws(
        () => readSiteContent(snapshot),
        /writing.*"Twin post".*"sample-post".*"Sample post"/
    )
})

test('a case study whose title makes a slug already taken fails the build', () => {
    const snapshot = structuredClone(sampleContent)
    snapshot.work.pages[0].properties.slug = richText('marvins-sample-app')

    assert.throws(
        () => readSiteContent(snapshot),
        /work.*"Marvin's Sample\+ App".*"marvins-sample-app".*"Sample case study"/
    )
})

test('slugs of items without a page are not checked', () => {
    const snapshot = structuredClone(sampleContent)
    for (const page of snapshot.work.pages) {
        const { Status, LinkMode } = page.properties
        const external =
            LinkMode.type === 'select' && LinkMode.select?.name === 'External'
        const published =
            Status.type === 'select' && Status.select?.name === 'Published'
        if (external || !published) page.properties.slug = richText('Not / ok')
    }

    assert.equal(readSiteContent(snapshot).work.length, 3)
})

test('drafts, archived items and external items without a URL appear nowhere', () => {
    const { work, caseStudies } = readSiteContent(sampleContent)

    // Lists and related items come from `work`; the sitemap and pages come from
    // `caseStudies`.
    assert.deepEqual(
        work.map((item) => item.href),
        ['/work/marvins-sample-app', '/work/sample-work', 'https://example.com']
    )
    assert.deepEqual(
        caseStudies.map((item) => item.slug),
        ['marvins-sample-app', 'sample-work']
    )
})

test('unpublished posts and TIL entries appear nowhere', () => {
    const snapshot = structuredClone(sampleContent)
    setProperty(snapshot, 'writing', 'Status', { select: { name: 'Draft' } })
    setProperty(snapshot, 'til', 'Status', { select: null })

    const { posts, til } = readSiteContent(snapshot)

    assert.deepEqual(posts, [])
    assert.deepEqual(til, [])
})

test('a post without a slug is not listed, because it has no page to open', () => {
    const snapshot = structuredClone(sampleContent)
    setProperty(snapshot, 'writing', 'Slug', { rich_text: [] })

    assert.deepEqual(readSiteContent(snapshot).posts, [])
})

test('titles and excerpts with mixed formatting are read in full', () => {
    const { posts, work, til } = readSiteContent(sampleContent)

    assert.equal(posts[0].title, 'Sample post')
    assert.equal(posts[0].excerpt, 'An invented post for CI builds.')
    assert.equal(til[0].title, 'Sample TIL')
    const item = work.find(({ href }) => href === '/work/sample-work')
    assert.equal(item?.title, 'Sample case study')
    assert.equal(item?.excerpt, 'An invented internal work item.')
})

test('posts carry their slug, date, likes and blocks', () => {
    const [post] = readSiteContent(sampleContent).posts

    assert.equal(post.slug, 'sample-post')
    assert.equal(post.date, '2026-01-15')
    assert.equal(post.likes, 3)
    assert.equal(post.blocks.length, 2)
})

test('TIL entries carry their date, likes and blocks', () => {
    const [entry] = readSiteContent(sampleContent).til

    assert.equal(entry.date, '2026-01-10')
    assert.equal(entry.likes, 1)
    assert.equal(entry.blocks.length, 1)
})

test('case studies carry their type, dates, cover and blocks', () => {
    const caseStudy = readSiteContent(sampleContent).caseStudies.find(
        ({ slug }) => slug === 'sample-work'
    )

    assert.equal(caseStudy?.type, 'Inhouse')
    assert.equal(caseStudy?.date, '2025-03-01')
    assert.equal(caseStudy?.dateEnd, '2025-09-01')
    assert.equal(caseStudy?.coverImage, '/web-app-manifest-512x512.png')
    assert.equal(caseStudy?.blocks.length, 1)
})

test('external work items carry their type and icon', () => {
    const external = readSiteContent(sampleContent).work.find(
        ({ href }) => href === 'https://example.com'
    )

    assert.equal(external?.type, 'Personal')
    assert.equal(external?.icon, 'Code')
})

test('a missing or wrongly typed property names the database and property', () => {
    for (const [database, properties] of [
        ['writing', ['Title', 'Slug', 'Status', 'Date', 'Excerpt', 'Likes']],
        [
            'work',
            [
                'Title',
                'slug',
                'Status',
                'Type',
                'LinkMode',
                'ExternalUrl',
                'Date',
                'Excerpt',
                'Icon',
                'CoverImage',
            ],
        ],
        ['til', ['Title', 'Status', 'Date', 'Likes']],
    ] as const) {
        for (const property of properties) {
            const names = new RegExp(`\\b${database}\\b.*"${property}"`)

            const missing = structuredClone(sampleContent)
            for (const page of missing[database].pages) {
                delete page.properties[property]
            }
            assert.throws(() => readSiteContent(missing), names)

            const wrongType = structuredClone(sampleContent)
            setProperty(wrongType, database, property, {
                type: 'checkbox',
                checkbox: true,
            })
            assert.throws(() => readSiteContent(wrongType), names)
        }
    }
})

test('a schema mismatch is reported even when only a draft shows it', () => {
    const snapshot = structuredClone(sampleContent)
    const draft = snapshot.work.pages.find(
        ({ properties: { Status } }) =>
            Status.type === 'select' && Status.select?.name === 'Draft'
    )
    assert.ok(draft)
    snapshot.work.pages = [draft]
    delete draft.properties.Excerpt

    assert.throws(() => readSiteContent(snapshot), /work.*"Excerpt"/)
})

test('empty values are not an error', () => {
    const snapshot = structuredClone(sampleContent)
    setProperty(snapshot, 'writing', 'Title', { title: [] })
    setProperty(snapshot, 'writing', 'Excerpt', { rich_text: [] })
    setProperty(snapshot, 'writing', 'Date', { date: null })
    setProperty(snapshot, 'writing', 'Likes', { number: null })
    setProperty(snapshot, 'work', 'Type', { select: null })

    const { posts, work } = readSiteContent(snapshot)

    assert.equal(posts[0].title, 'Untitled')
    assert.equal(posts[0].excerpt, '')
    assert.equal(posts[0].date, null)
    assert.equal(posts[0].likes, 0)
    assert.ok(work.length > 0)
    assert.ok(work.every(({ type }) => type === 'Others'))
})

function richText(value: string) {
    return {
        id: 'text',
        type: 'rich_text' as const,
        rich_text: [
            {
                type: 'text' as const,
                text: { content: value, link: null },
                annotations: {
                    bold: false,
                    italic: false,
                    strikethrough: false,
                    underline: false,
                    code: false,
                    color: 'default' as const,
                },
                plain_text: value,
                href: null,
            },
        ],
    }
}

/** Changes one property on every page of a database. */
function setProperty(
    snapshot: ContentSnapshot,
    database: SnapshotKey,
    name: string,
    value: object
): void {
    for (const page of snapshot[database].pages) {
        page.properties[name] = {
            ...page.properties[name],
            ...value,
        } as (typeof page.properties)[string]
    }
}
