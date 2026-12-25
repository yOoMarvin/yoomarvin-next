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

test('items carry their dates, likes, cover, icon and blocks', () => {
    const { posts, work, caseStudies, til } = readSiteContent(sampleContent)

    assert.equal(posts[0].slug, 'sample-post')
    assert.equal(posts[0].date, '2026-01-15')
    assert.equal(posts[0].likes, 3)
    assert.equal(posts[0].blocks.length, 2)
    assert.equal(til[0].date, '2026-01-10')
    assert.equal(til[0].likes, 1)
    assert.equal(til[0].blocks.length, 1)

    const caseStudy = caseStudies.find(({ slug }) => slug === 'sample-work')
    assert.equal(caseStudy?.type, 'Inhouse')
    assert.equal(caseStudy?.date, '2025-03-01')
    assert.equal(caseStudy?.dateEnd, '2025-09-01')
    assert.ok(caseStudy?.coverImage)
    assert.equal(caseStudy?.blocks.length, 1)

    const external = work.find(({ href }) => href === 'https://example.com')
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
