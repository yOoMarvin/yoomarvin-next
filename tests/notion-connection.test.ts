import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RequestTimeoutError } from '@notionhq/client'
import { connectToNotion } from '../src/lib/notion/connection'
import { FakeNotion, fakePage, notionError } from './fake-notion'

function pages(count: number) {
    return Array.from({ length: count }, (_, i) => fakePage(`page-${i}`))
}

test('returns every published entry past the first 100', async () => {
    const fake = new FakeNotion({
        writing: [...pages(250), fakePage('draft', 'Draft')],
    })

    const found = await connectToNotion(fake.options).getPages('writing')

    assert.deepEqual(
        found.map((page) => page.id),
        pages(250).map((page) => page.id)
    )
})

const networkFailure = () => Promise.reject(new TypeError('fetch failed'))
const timeout = () => Promise.reject(new RequestTimeoutError())
const serverError = notionError(500, 'internal_server_error')
// A proxy in front of Notion answers without Notion's error format.
const badGateway = () => new Response('<html>', { status: 502 })

for (const [name, failure] of Object.entries({
    'server error': serverError,
    'bad gateway': badGateway,
    'rate limit': notionError(429, 'rate_limited'),
    timeout,
    'network failure': networkFailure,
})) {
    test(`a query recovers from a brief ${name}`, async () => {
        const fake = new FakeNotion({ writing: pages(150) })
        const notion = connectToNotion(fake.options)
        await notion.getPages('til')

        fake.failNext(failure, failure)
        const found = await notion.getPages('writing')

        assert.equal(found.length, 150)
        assert.equal(fake.waits.length, 2)
    })
}

test('a query that keeps failing reports the last error', async () => {
    const fake = new FakeNotion({ writing: pages(1) })
    const notion = connectToNotion(fake.options)

    fake.failNext(...Array.from({ length: 20 }, () => serverError))

    await assert.rejects(notion.getPages('writing'), {
        code: 'internal_server_error',
    })
    assert.ok(fake.requests.length < 10, 'gives up in reasonable time')
})

for (const [status, code] of [
    [401, 'unauthorized'],
    [403, 'restricted_resource'],
    [404, 'object_not_found'],
    [400, 'validation_error'],
] as const) {
    test(`a permanent ${code} error is not retried`, async () => {
        const fake = new FakeNotion({ writing: pages(1) })

        fake.failNext(notionError(status, code))

        await assert.rejects(
            connectToNotion(fake.options).getPages('writing'),
            { code }
        )
        assert.equal(fake.requests.length, 1)
    })
}

test('a rate limited query waits as long as Notion asks', async () => {
    const fake = new FakeNotion({ writing: pages(1) })

    fake.failNext(notionError(429, 'rate_limited', { 'retry-after': '17' }))
    await connectToNotion(fake.options).getPages('writing')

    assert.deepEqual(fake.waits, [17_000])
})

test('looks up only published pages matching a filter', async () => {
    const fake = new FakeNotion({
        writing: [
            fakePage('draft', 'Draft', 'hello'),
            fakePage('other', 'Published', 'other'),
            fakePage('post', 'Published', 'hello'),
        ],
    })

    const found = await connectToNotion(fake.options).getPages('writing', {
        property: 'Slug',
        rich_text: { equals: 'hello' },
    })

    assert.deepEqual(
        found.map((page) => page.id),
        ['post']
    )
})

test('work includes drafts, which the app hides itself', async () => {
    const fake = new FakeNotion({ work: [fakePage('draft', 'Draft')] })

    const found = await connectToNotion(fake.options).getPages('work')

    assert.equal(found.length, 1)
})

test('returns a whole block tree, one request at a time', async () => {
    const many = Array.from({ length: 150 }, (_, i) => ({ id: `block-${i}` }))
    const fake = new FakeNotion({
        blocks: {
            page: [
                { id: 'list', children: many },
                { id: 'toggle', children: [{ id: 'nested' }] },
                { id: 'last' },
            ],
        },
    })

    fake.failNext(serverError)
    const blocks = await connectToNotion(fake.options).getBlocks('page')

    assert.deepEqual(
        blocks.map((block) => [block.id, block.children?.length]),
        [
            ['list', 150],
            ['toggle', 1],
            ['last', undefined],
        ]
    )
    assert.equal(blocks[0].children?.at(-1)?.id, 'block-149')
    assert.equal(fake.maxConcurrentRequests, 1)
})

test('reading a single page recovers from a brief failure', async () => {
    const fake = new FakeNotion({ til: [fakePage('entry')] })

    fake.failNext(networkFailure)
    const page = await connectToNotion(fake.options).getPage('entry')

    assert.equal(page.id, 'entry')
})

for (const [name, failure] of Object.entries({
    'server error': serverError,
    'bad gateway': badGateway,
    timeout,
    'network failure': networkFailure,
})) {
    test(`a write is not repeated after a ${name}`, async () => {
        const fake = new FakeNotion({ writing: [fakePage('post')] })

        // Notion may have applied the write before the failure.
        fake.failNext(failure)

        await assert.rejects(
            connectToNotion(fake.options).updatePage('post', {
                Likes: { number: 3 },
            })
        )
        assert.equal(fake.requests.length, 1)
    })
}

test('a rate limited write is sent again, as Notion rejected the first', async () => {
    const fake = new FakeNotion({ writing: [fakePage('post')] })
    const notion = connectToNotion(fake.options)

    fake.failNext(notionError(429, 'rate_limited', { 'retry-after': '1' }))
    await notion.updatePage('post', { Likes: { number: 3 } })

    const page = await notion.getPage('post')
    assert.deepEqual(page.properties.Likes, { type: 'number', number: 3 })
})
