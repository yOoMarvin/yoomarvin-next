import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addLikes, readLikes } from '../src/lib/notion/likes'
import { handleLike } from '../src/app/api/likes/handle-like'
import { connectToNotion } from '../src/lib/notion/connection'
import type { LikeableType } from '../src/lib/notion/types'
import { FakeNotion, fakePage, notionError } from './fake-notion'

/** Sends a like the way the site does, and records which counts it refreshed. */
async function like(
    fake: FakeNotion,
    path: string,
    body: string = JSON.stringify({ count: 1 })
) {
    const notion = connectToNotion(fake.options)
    const refreshed: LikeableType[] = []
    const url = new URL(path, 'https://site.example/api/likes/')
    const response = await handleLike(
        new Request(url, { method: 'POST', body }),
        url.pathname.split('/').at(-1)!,
        {
            addLikes: (...like) => addLikes(notion, ...like),
            refreshCounts: (type) => refreshed.push(type),
        }
    )
    return { status: response.status, body: await response.json(), refreshed }
}

function writes(fake: FakeNotion) {
    return fake.requests.filter(({ method }) => method === 'PATCH')
}

test('a page outside the TIL database is not found and not changed', async () => {
    const fake = new FakeNotion({
        writing: [fakePage('post')],
        work: [fakePage('work-item')],
        til: [fakePage('entry')],
    })

    for (const id of ['post', 'work-item']) {
        const { status, refreshed } = await like(fake, `${id}?type=til`)
        assert.equal(status, 404)
        assert.deepEqual(refreshed, [])
    }
    assert.deepEqual(writes(fake), [])
})

for (const type of ['writing', 'til'] as const) {
    test(`a ${type} item that is unknown or a draft is not found`, async () => {
        const fake = new FakeNotion({ [type]: [fakePage('draft', 'Draft')] })

        for (const key of ['draft', 'unknown']) {
            const { status, refreshed } = await like(
                fake,
                `${key}?type=${type}`
            )
            assert.equal(status, 404)
            assert.deepEqual(refreshed, [])
        }
        assert.deepEqual(writes(fake), [])
    })

    test(`a ${type} like is added to the count and refreshes it`, async () => {
        const fake = new FakeNotion({
            [type]: [fakePage('other'), fakePage('item')],
        })

        await like(fake, `item?type=${type}`, '{"count":3}')
        const { status, body, refreshed } = await like(
            fake,
            `item?type=${type}`,
            '{"count":2}'
        )

        assert.equal(status, 200)
        assert.deepEqual(body, { likes: 5 })
        assert.deepEqual(refreshed, [type])
        assert.deepEqual(await readLikes(connectToNotion(fake.options), type), {
            other: 0,
            item: 5,
        })
    })
}

test('a post is liked by the slug the site gives it', async () => {
    const post = fakePage('page-id')
    // Notion splits text at formatting changes; the site joins and trims it.
    post.properties.Slug.rich_text = [
        { plain_text: ' my-' },
        { plain_text: 'post ' },
    ]
    const fake = new FakeNotion({ writing: [post] })

    const { status } = await like(fake, 'my-post')

    assert.equal(status, 200)
    assert.deepEqual(
        await readLikes(connectToNotion(fake.options), 'writing'),
        { 'my-post': 1 }
    )
})

test('a post without a slug has no count, as it has no page', async () => {
    const fake = new FakeNotion({
        writing: [fakePage('post'), fakePage('unnamed', 'Published', '')],
    })

    assert.deepEqual(
        await readLikes(connectToNotion(fake.options), 'writing'),
        { post: 0 }
    )
})

// The browser gives up on a like for good after a 4xx, so none of Notion's own
// 4xx errors may be passed on.
for (const [status, code] of [
    [500, 'internal_server_error'],
    [429, 'rate_limited'],
    [401, 'unauthorized'],
    // The integration lost access to the whole database.
    [404, 'object_not_found'],
] as const) {
    for (const type of ['writing', 'til'] as const) {
        test(`a ${type} like is a server error when Notion answers ${code}`, async (t) => {
            t.mock.method(console, 'error', () => {})
            const fake = new FakeNotion({ [type]: [fakePage('item')] })
            fake.failNext(...Array(4).fill(notionError(status, code)))

            const response = await like(fake, `item?type=${type}`)

            assert.equal(response.status, 500)
            assert.deepEqual(response.refreshed, [])
            assert.deepEqual(writes(fake), [])
        })
    }
}

test('a like whose write fails is a server error', async (t) => {
    t.mock.method(console, 'error', () => {})
    const fake = new FakeNotion({ til: [fakePage('entry')] })
    fake.failWrites(notionError(500, 'internal_server_error'))

    const { status, refreshed } = await like(fake, 'entry?type=til')

    assert.equal(status, 500)
    assert.deepEqual(refreshed, [])
    assert.equal(writes(fake).length, 1)
})

for (const [name, failure] of Object.entries({
    'gateway timeout': () => new Response('<html>', { status: 504 }),
    'network failure': () => Promise.reject(new TypeError('fetch failed')),
})) {
    test(`a like Notion counted before a ${name} is reported as counted`, async () => {
        const fake = new FakeNotion({ til: [fakePage('entry')] })
        fake.loseWriteReplies(failure)

        const { status, body, refreshed } = await like(
            fake,
            'entry?type=til',
            '{"count":2}'
        )

        assert.equal(status, 200)
        assert.deepEqual(body, { likes: 2 })
        assert.deepEqual(refreshed, ['til'])
        assert.equal(writes(fake).length, 1)
    })
}

test('a like Notion refused is not mistaken for one from someone else', async (t) => {
    t.mock.method(console, 'error', () => {})
    const entry = fakePage('entry')
    const fake = new FakeNotion({ til: [entry] })
    // Refused for certain, while another visitor's like brings the count to
    // exactly what this one would have.
    fake.failWrites(() => {
        entry.properties.Likes.number = 1
        return notionError(409, 'conflict_error')()
    })

    const { status } = await like(fake, 'entry?type=til')

    assert.equal(status, 500)
})

for (const body of [
    '',
    '{"count":',
    'null',
    '{}',
    '{"count":0}',
    '{"count":11}',
    '{"count":1.5}',
    '{"count":"1"}',
]) {
    test(`a request with the body ${JSON.stringify(body)} is rejected`, async () => {
        const fake = new FakeNotion({ writing: [fakePage('post')] })

        const { status } = await like(fake, 'post', body)

        assert.equal(status, 400)
        assert.deepEqual(fake.requests, [])
    })
}
