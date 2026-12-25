import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test, type TestContext } from 'node:test'
import { isNotionClientError } from '@notionhq/client'
import { connectToNotion } from '../src/lib/notion/connection'
import { crawlContent } from '../src/lib/notion/crawl'
import { FakeNotion, fakePage, type FakeBlock } from './fake-notion'

const NOTION_FILES = 'https://prod-files-secure.s3.us-west-2.amazonaws.com'

type Answer = () => Response | Promise<Response>

/** The shape Notion uses for a file it hosts, behind a link that expires. */
function hosted(pathname: string) {
    return {
        type: 'file',
        file: {
            url: `${NOTION_FILES}${pathname}?X-Amz-Expires=3600&X-Amz-Signature=secret`,
            expiry_time: '2026-01-01T01:00:00.000Z',
        },
    }
}

function titledPage(id: string, title: string, properties = {}) {
    const page = fakePage(id)
    page.properties.Title = { type: 'title', title: [{ plain_text: title }] }
    Object.assign(page.properties, properties)
    return page
}

/** A build machine: its asset folder survives from one crawl to the next. */
async function buildMachine(t: TestContext) {
    const assetsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'crawl-'))
    t.after(() => fs.rm(assetsDir, { recursive: true }))

    const downloads: string[] = []
    const waits: number[] = []
    return {
        downloads,
        waits,
        /** Downloads get `answers` in turn, then the requested path as content. */
        crawl(fake: FakeNotion, ...answers: Answer[]) {
            return crawlContent({
                notion: connectToNotion(fake.options),
                assetsDir,
                fetch: async (url) => {
                    const { pathname } = new URL(url)
                    downloads.push(pathname)
                    const answer = answers.shift()
                    return answer ? answer() : new Response(pathname)
                },
                sleep: async (ms) => {
                    waits.push(ms)
                },
                log: () => {},
            })
        },
        /** What the site would serve for a path found in the snapshot. */
        async served(localPath: string) {
            assert.match(localPath, /^\/notion-assets\/[^/]+$/)
            return fs.readFile(
                path.join(assetsDir, path.basename(localPath)),
                'utf8'
            )
        },
    }
}

/** Every `url` in part of a snapshot, in order. */
function links(value: unknown): string[] {
    if (value === null || typeof value !== 'object') return []
    return Object.entries(value).flatMap(([key, child]) =>
        key === 'url' && typeof child === 'string' ? [child] : links(child)
    )
}

test('Notion-hosted images, videos, files and covers become local paths', async (t) => {
    const machine = await buildMachine(t)
    const video = { id: 'video', type: 'video', video: hosted('/a/demo.mp4') }
    const column = { id: 'column', type: 'column', children: [video] }
    const fake = new FakeNotion({
        writing: [titledPage('post', 'Post')],
        work: [
            titledPage('case', 'Case study', {
                CoverImage: {
                    type: 'files',
                    files: [{ name: 'cover.jpg', ...hosted('/a/cover.jpg') }],
                },
            }),
        ],
        til: [titledPage('til', 'Learning')],
        blocks: {
            post: [
                { id: 'photo', type: 'image', image: hosted('/a/photo.png') },
                { id: 'file', type: 'file', file: hosted('/a/slides.pdf') },
            ],
            case: [{ id: 'columns', type: 'column_list', children: [column] }],
            til: [{ id: 'shot', type: 'image', image: hosted('/a/shot.gif') }],
        },
    })

    const snapshot = await machine.crawl(fake)

    const localPaths = [
        ...links(snapshot.writing.blocks),
        ...links(snapshot.work.pages[0].properties),
        ...links(snapshot.work.blocks),
        ...links(snapshot.til.blocks),
    ]
    assert.deepEqual(await Promise.all(localPaths.map(machine.served)), [
        '/a/photo.png',
        '/a/slides.pdf',
        '/a/cover.jpg',
        '/a/demo.mp4',
        '/a/shot.gif',
    ])
    assert.match(localPaths[0], /\.png$/)
    assert.doesNotMatch(JSON.stringify(snapshot), /X-Amz-/)
})

/** A Notion with one post, "My holiday", made of the given images. */
function postWithImages(...images: object[]) {
    return new FakeNotion({
        writing: [titledPage('post', 'My holiday')],
        blocks: {
            post: images.map((image, i) => ({
                id: `image-${i}`,
                type: 'image',
                image,
            })),
        },
    })
}

for (const [database, property] of [
    ['writing', 'Status'],
    ['work', 'Date'],
    ['til', 'Date'],
] as const) {
    test(`a renamed ${property} in the ${database} database is named when the crawl stops`, async (t) => {
        const machine = await buildMachine(t)
        const page = titledPage('page', 'Page')
        page.properties.Renamed = page.properties[property]
        delete page.properties[property]

        await assert.rejects(
            machine.crawl(new FakeNotion({ [database]: [page] })),
            (error: Error) => {
                assert.match(error.message, new RegExp(`\\b${database}\\b`))
                assert.match(error.message, new RegExp(`\\b${property}\\b`))
                assert.ok(isNotionClientError(error.cause))
                return true
            }
        )
    })
}

function external(url: string) {
    return { type: 'external', external: { url } }
}

test('links to files hosted elsewhere stay as written', async (t) => {
    const machine = await buildMachine(t)
    const urls = [
        'https://example.com/photo.png?size=large',
        'https://someone-else.s3.us-west-2.amazonaws.com/photo.png',
        'https://notnotion.so/photo.png',
        'https://s3.us-west-2.amazonaws.com/someone-else/photo.png',
        'https://s3.us-west-2.amazonaws.com/mine/prod-files-secure/photo.png',
        'https://img.notnotionusercontent.com/photo.png',
    ]

    const snapshot = await machine.crawl(postWithImages(...urls.map(external)))

    assert.deepEqual(links(snapshot.writing.blocks), urls)
    assert.deepEqual(machine.downloads, [])
})

test('a pasted link to a Notion-hosted file is downloaded too', async (t) => {
    const machine = await buildMachine(t)
    const urls = [
        `${NOTION_FILES}/a/pasted.png?X-Amz-Signature=secret`,
        'https://s3.us-west-2.amazonaws.com/secure.notion-static.com/old.png',
        'https://file.notion.so/f/shared.png?signature=secret',
        'https://s3.us-west-2.amazonaws.com/prod-files-secure/a/path.png?X-Amz-Signature=secret',
        'https://img.notionusercontent.com/s3/prod-files-secure%2Fa%2Fresized.png/size/w=1420?sig=secret',
    ]

    const snapshot = await machine.crawl(postWithImages(...urls.map(external)))

    const localPaths = links(snapshot.writing.blocks)
    assert.deepEqual(await Promise.all(localPaths.map(machine.served)), [
        '/a/pasted.png',
        '/secure.notion-static.com/old.png',
        '/f/shared.png',
        '/prod-files-secure/a/path.png',
        '/s3/prod-files-secure%2Fa%2Fresized.png/size/w=1420',
    ])
    assert.ok(localPaths.every((localPath) => localPath.endsWith('.png')))
})

test('an embed of a Notion-hosted file is downloaded, other embeds are not', async (t) => {
    const machine = await buildMachine(t)
    const embed = (id: string, url: string) => ({
        id,
        type: 'embed',
        embed: { caption: [], url },
    })
    const elsewhere = [
        'https://www.youtube.com/watch?v=abc',
        // Notion pages, not files.
        'https://www.notion.so/a-page',
        'https://someone.notion.site/a-page',
    ]
    const fake = new FakeNotion({
        writing: [titledPage('post', 'Post')],
        blocks: {
            post: [
                embed('hosted', `${NOTION_FILES}/a/demo.html?X-Amz-Expires=1`),
                ...elsewhere.map((url) => embed(url, url)),
            ],
        },
    })

    const snapshot = await machine.crawl(fake)

    const [localPath, ...others] = links(snapshot.writing.blocks)
    assert.equal(await machine.served(localPath), '/a/demo.html')
    assert.deepEqual(others, elsewhere)
})

const status = (code: number) => () => new Response('nope', { status: code })
const networkFailure = () => Promise.reject(new TypeError('fetch failed'))
/** The connection drops after part of the file has arrived. */
const interrupted = () =>
    new Response(
        new ReadableStream({
            start(controller) {
                controller.enqueue(new TextEncoder().encode('/a/pho'))
            },
            pull(controller) {
                controller.error(new TypeError('terminated'))
            },
        })
    )

for (const [name, failure] of Object.entries({
    'server error': status(503),
    'rate limit': status(429),
    'network failure': networkFailure,
    'interrupted transfer': interrupted,
})) {
    test(`a download recovers from a brief ${name}`, async (t) => {
        const machine = await buildMachine(t)

        const snapshot = await machine.crawl(
            postWithImages(hosted('/a/photo.png')),
            failure,
            failure
        )

        const [localPath] = links(snapshot.writing.blocks)
        assert.equal(await machine.served(localPath), '/a/photo.png')
        assert.equal(machine.waits.length, 2)
    })
}

test('a download that keeps failing stops the crawl and names its page', async (t) => {
    const machine = await buildMachine(t)

    await assert.rejects(
        machine.crawl(
            postWithImages(hosted('/a/photo.png')),
            ...Array.from({ length: 20 }, () => status(503))
        ),
        (error: Error) => {
            assert.match(error.message, /My holiday/)
            assert.match(error.message, /writing/)
            assert.match(error.message, /photo\.png/)
            assert.match(error.message, /503/)
            // Build logs must not hand out a working link to the file.
            assert.doesNotMatch(error.message, /X-Amz-Signature/)
            return true
        }
    )
    assert.ok(machine.downloads.length < 10, 'gives up in reasonable time')
})

test('a missing file stops the crawl without retrying', async (t) => {
    const machine = await buildMachine(t)

    await assert.rejects(
        machine.crawl(postWithImages(hosted('/a/photo.png')), status(404)),
        /My holiday.*404/
    )
    assert.equal(machine.downloads.length, 1)
})

test('an interrupted download is fetched again by the next crawl', async (t) => {
    const machine = await buildMachine(t)
    const fake = postWithImages(hosted('/a/photo.png'))
    await assert.rejects(
        machine.crawl(fake, ...Array.from({ length: 20 }, () => interrupted))
    )

    const snapshot = await machine.crawl(fake)

    const [localPath] = links(snapshot.writing.blocks)
    assert.equal(await machine.served(localPath), '/a/photo.png')
})

test('a file is downloaded once, however often it is used or crawled', async (t) => {
    const machine = await buildMachine(t)
    const photo = hosted('/a/photo.png')
    const fake = postWithImages(photo, photo)

    const first = await machine.crawl(fake)
    const second = await machine.crawl(fake)

    assert.equal(machine.downloads.length, 1)
    assert.deepEqual(second.writing, first.writing)
})
