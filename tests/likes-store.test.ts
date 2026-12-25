import assert from 'node:assert/strict'
import { afterEach, beforeEach, mock, test } from 'node:test'
import { createLikesStore, type LikesSnapshot } from '../src/lib/likes-store'
import type { LikeableType } from '../src/lib/notion/types'

/**
 * Stands in for /api/likes: same URLs, bodies and status codes. Tests make it
 * fail or hold replies back with `fail` and `hold`.
 */
function createFakeServer(counts: Record<string, number>) {
    const requests: { method: string; url: string; count?: number }[] = []
    const keepalive: boolean[] = []
    const postTimes: number[] = []
    const failures: (number | 'network')[] = []
    const held: (() => void)[] = []
    const heldWrites: (() => void)[] = []
    let holding = false
    let holdingWrites = false
    let garbled = false

    async function answer(
        method: string,
        url: string,
        count: number
    ): Promise<Response> {
        const { pathname } = new URL(url, 'http://test')
        if (method === 'GET') return Response.json({ likes: { ...counts } })

        const key = pathname.replace('/api/likes/', '')
        if (!(key in counts)) {
            return Response.json({ error: 'Post not found' }, { status: 404 })
        }
        // Like the real endpoint: Notion can't increment, so overlapping
        // requests overwrite each other.
        const likes = counts[key] + count
        if (holdingWrites) {
            await new Promise<void>((done) => heldWrites.push(done))
        }
        counts[key] = likes
        return Response.json({ likes })
    }

    return {
        requests,
        postTimes,
        /** Whether each POST survives the page closing. */
        keepalive,
        posts: () => requests.filter((r) => r.method === 'POST'),
        gets: () => requests.filter((r) => r.method === 'GET'),
        /** The next requests get these errors, one each. */
        fail: (...errors: (number | 'network')[]) => failures.push(...errors),
        recover: () => void (failures.length = 0),
        garbleNextReply: () => (garbled = true),
        /** From now on, work out replies but don't deliver them. */
        hold: () => (holding = true),
        /** Deliver held reply number `index`, in the order they were asked. */
        async release(index = 0) {
            held.splice(index, 1)[0]()
            await settle()
        },
        stopHolding: () => (holding = false),
        /** From now on, POSTs have read the count but not written it. */
        holdWrites: () => (holdingWrites = true),
        async releaseWrites() {
            holdingWrites = false
            heldWrites.splice(0).forEach((write) => write())
            await settle()
        },
        async fetch(url: string, init?: RequestInit): Promise<Response> {
            const method = init?.method ?? 'GET'
            const count = init?.body
                ? (JSON.parse(String(init.body)) as { count: number }).count
                : 0
            requests.push(
                method === 'POST' ? { method, url, count } : { method, url }
            )

            if (method === 'POST') {
                postTimes.push(Date.now())
                keepalive.push(init?.keepalive ?? false)
            }

            const failure = failures.shift()
            const response =
                typeof failure === 'number'
                    ? Response.json({ error: 'Failed' }, { status: failure })
                    : failure
                      ? null
                      : await answer(method, url, count)

            if (holding) await new Promise<void>((done) => held.push(done))
            if (!response) throw new TypeError('Failed to fetch')
            if (garbled) {
                garbled = false
                return new Response('<html>')
            }
            return response
        },
    }
}

function createStorage(initial: Record<string, string> = {}) {
    const values = new Map(Object.entries(initial))
    return {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => void values.set(key, value),
        removeItem: (key: string) => void values.delete(key),
    }
}

/** Lets every promise that can already resolve do so. Not a mocked timer. */
const settle = () => new Promise<void>((done) => setImmediate(done))

async function pass(ms: number) {
    for (let elapsed = 0; elapsed < ms; elapsed += 100) {
        mock.timers.tick(100)
        await settle()
    }
}

interface Browser {
    storage?: Parameters<typeof createLikesStore>[0]['storage']
    server?: ReturnType<typeof createFakeServer>
    online?: boolean
}

/** One open page. Pass another page's storage and server to share them. */
function setup(
    counts: Record<string, number>,
    {
        storage = createStorage(),
        server = createFakeServer(counts),
        online = true,
    }: Browser = {}
) {
    let closed = false
    const store = createLikesStore({
        fetch: async (url, init) => {
            if (closed) return new Promise<never>(() => {})
            const request = server.fetch(url, init)
            const response = await request
            return closed ? new Promise<never>(() => {}) : response
        },
        storage: {
            getItem: (key) => (closed ? null : storage.getItem(key)),
            setItem: (key, value) => {
                if (!closed) storage.setItem(key, value)
            },
            removeItem: (key) => {
                if (!closed) storage.removeItem(key)
            },
        },
        isOnline: () => online,
    })

    /** What one mounted like button sees. */
    function mount(
        key: string,
        initialLikes = counts[key] ?? 0,
        type: LikeableType = 'writing'
    ) {
        const seen: LikesSnapshot[] = []
        const leave = store.watch({ type, key }, initialLikes, (s) =>
            seen.push(s)
        )
        return {
            leave,
            like: () => store.like({ type, key }),
            counts: () => seen.map((s) => s.count),
            get now() {
                return seen[seen.length - 1]
            },
        }
    }

    return {
        counts,
        server,
        store,
        mount,
        /** Closes the page for real: nothing in it runs or hears back again. */
        close() {
            store.flush()
            store.flush() // pagehide and visibilitychange both fire
            closed = true
        },
        /** Opens a new page in the same browser. */
        open: (online = true) => setup(counts, { storage, server, online }),
    }
}

beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'] }))
afterEach(() => mock.timers.reset())

test('clicks show at once and reach the server as one batch', async () => {
    const { counts, server, mount } = setup({ post: 5 })
    const button = mount('post')
    await settle()

    button.like()
    button.like()
    button.like()
    assert.equal(button.now.count, 8)
    assert.equal(server.posts().length, 0)

    await pass(1000)

    assert.deepEqual(server.posts(), [
        { method: 'POST', url: '/api/likes/post', count: 3 },
    ])
    assert.equal(counts.post, 8)
    assert.equal(button.now.count, 8)
})

test('a page of like buttons makes one count request', async () => {
    const { server, mount } = setup({ a: 3, b: 7 })
    const a = mount('a', 1)
    const b = mount('b', 7)
    await settle()

    assert.deepEqual(server.gets(), [
        { method: 'GET', url: '/api/likes?type=writing' },
    ])
    assert.deepEqual(a.now, { count: 3, userLikes: 0, settled: true })
    assert.deepEqual(b.now, { count: 7, userLikes: 0, settled: true })
})

test('counts are shared for 30 seconds, then requested again', async () => {
    const { server, mount } = setup({ a: 3 })
    mount('a')
    await pass(29_000)
    mount('a')
    await settle()
    assert.equal(server.gets().length, 1)

    await pass(2000)
    mount('a')
    await settle()
    assert.equal(server.gets().length, 2)
})

test('writing and TIL likes use their own urls', async () => {
    const { server, mount } = setup({ entry: 1 })
    mount('entry', 1, 'til').like()
    await pass(1000)

    assert.deepEqual(
        server.requests.map((r) => r.url),
        ['/api/likes?type=til', '/api/likes/entry?type=til']
    )
})

for (const failure of [500, 'network'] as const) {
    test(`a count request that fails (${failure}) is not cached`, async () => {
        const { server, mount } = setup({ post: 9 })
        server.fail(failure)
        const button = mount('post', 5)
        await settle()
        assert.deepEqual(button.now, { count: 5, userLikes: 0, settled: true })

        button.leave()
        const returned = mount('post', 5)
        await settle()
        assert.equal(returned.now.count, 9)
    })
}

test('a visitor can like an item 10 times', async () => {
    const { counts, mount } = setup({ post: 0 })
    const button = mount('post')
    await settle()

    for (let i = 1; i <= 10; i++) assert.equal(button.like(), i)
    assert.equal(button.like(), null)
    await pass(1000)

    assert.equal(counts.post, 10)
    assert.equal(button.now.count, 10)
})

test("the visitor's likes are stored and restored", async () => {
    // The key existing visitors already have in their browser.
    const storage = createStorage({ 'likes:writing:post': '8' })
    const first = setup({ post: 20 }, { storage }).mount('post')
    await settle()
    assert.equal(first.now.userLikes, 8)
    assert.equal(first.like(), 9)

    const reloaded = setup({ post: 21 }, { storage }).mount('post')
    await settle()
    assert.equal(reloaded.now.userLikes, 9)
    assert.equal(reloaded.like(), 10)
    assert.equal(reloaded.like(), null)
})

test('likes work when browser storage is unavailable', async () => {
    const unavailable = () => {
        throw new Error('SecurityError')
    }
    const { counts, mount } = setup(
        { post: 2 },
        {
            storage: {
                getItem: unavailable,
                setItem: unavailable,
                removeItem: unavailable,
            },
        }
    )
    const button = mount('post')
    button.like()
    await pass(1000)

    assert.equal(counts.post, 3)
    assert.deepEqual(button.now, { count: 3, userLikes: 1, settled: true })
})

for (const failure of [500, 503, 429, 'network'] as const) {
    test(`a like that fails (${failure}) is kept and retried`, async () => {
        const { counts, server, mount } = setup({ post: 5 })
        const button = mount('post')
        await settle()
        button.like()
        button.like()
        server.fail(failure, failure)
        await pass(1000)
        assert.equal(counts.post, 5)
        assert.equal(button.now.count, 7)

        await pass(10_000)

        assert.equal(counts.post, 7)
        assert.equal(server.posts().length, 3)
        assert.deepEqual(button.now, { count: 7, userLikes: 2, settled: true })
        assert.ok(button.counts().every((c, i, all) => c >= (all[i - 1] ?? 0)))
    })
}

test('retries back off and stop, and a new click starts them again', async () => {
    const { counts, server, mount } = setup({ post: 5 })
    const button = mount('post')
    await settle()
    server.fail(...Array<number>(100).fill(500))
    button.like()
    await pass(600_000)

    const attempts = server.postTimes.length
    assert.ok(attempts > 2 && attempts < 15, `${attempts} attempts`)
    const gaps = server.postTimes
        .slice(1)
        .map((t, i) => t - server.postTimes[i])
    assert.ok(gaps.every((gap, i) => i === 0 || gap > gaps[i - 1]))
    assert.equal(button.now.count, 6)

    server.recover()
    button.like()
    await pass(1000)
    assert.equal(counts.post, 7)
    assert.equal(button.now.count, 7)
})

test('clicking during an outage does not hurry the next retry', async () => {
    const { server, mount } = setup({ post: 5 })
    const button = mount('post')
    await settle()
    server.fail(500, 500, 500)
    button.like()
    await pass(4000)
    assert.equal(server.posts().length, 3)

    button.like()
    await pass(1000)
    assert.equal(server.posts().length, 3)
    await pass(5000)
    assert.equal(server.posts().at(-1)?.count, 2)
})

test('a like for an unknown item is taken back, not retried', async () => {
    const storage = createStorage({ 'likes:writing:gone': '3' })
    const { server, mount } = setup({}, { storage })
    const button = mount('gone', 4)
    await settle()
    button.like()
    assert.equal(button.now.count, 5)
    await pass(600_000)

    assert.equal(server.posts().length, 1)
    assert.deepEqual(button.now, { count: 4, userLikes: 3, settled: true })
    assert.equal(storage.getItem('likes:writing:gone'), '3')
})

test('a like is not sent twice when only its reply is unreadable', async () => {
    const { counts, server, mount } = setup({ post: 5 })
    const button = mount('post')
    await settle()
    server.garbleNextReply()
    button.like()
    await pass(60_000)

    assert.equal(server.posts().length, 1)
    assert.equal(counts.post, 6)
    assert.equal(button.now.count, 6)
})

test('a slow count reply does not replace a newer count', async () => {
    const { server, mount } = setup({ post: 5 })
    server.hold()
    const button = mount('post')
    button.like()
    await pass(1000)

    await server.release(1) // the like's reply overtakes the count's
    assert.equal(button.now.count, 6)
    await server.release(0)
    assert.deepEqual(button.now, { count: 6, userLikes: 1, settled: true })
})

test('a count that already includes a like being sent is not added to it', async () => {
    const { server, mount } = setup({ post: 5 })
    const button = mount('post')
    await pass(31_000)

    server.hold()
    button.like()
    await pass(500)
    mount('post')
    await settle()
    await server.release(1) // counted 6, asked after the like arrived
    assert.equal(button.now.count, 6)
    await server.release(0)
    assert.equal(button.now.count, 6)
})

test('a count that arrives while a like fails is still used', async () => {
    const { server, mount } = setup({ post: 50 })
    server.hold()
    const button = mount('post', 5)
    button.like()
    server.fail(500)
    await pass(500)
    await server.release(0)
    assert.equal(button.now.count, 50)
    server.stopHolding()
    await server.release(0)
    await pass(2000)
    assert.equal(button.now.count, 51)
})

test('likes for one item are sent one request at a time', async () => {
    const { counts, server, mount } = setup({ post: 5 })
    const button = mount('post')
    await settle()
    server.hold()
    button.like()
    await pass(500)
    button.like()
    await pass(1000)
    assert.equal(server.posts().length, 1)
    assert.equal(button.now.count, 7)

    server.stopHolding()
    await server.release()
    assert.equal(server.posts().length, 2)
    assert.equal(counts.post, 7)
    assert.equal(button.now.count, 7)
})

test('leaving sends pending likes, and returning includes them', async () => {
    const { counts, server, mount } = setup({ post: 5 })
    const button = mount('post')
    await settle()
    button.like()
    button.leave()
    assert.deepEqual(server.keepalive, [true])

    const returned = mount('post')
    await settle()
    assert.equal(counts.post, 6)
    assert.deepEqual(returned.now, { count: 6, userLikes: 1, settled: true })
})

test('a returning visitor keeps their like when the counts lag behind', async () => {
    const { counts, mount } = setup({ post: 5 })
    const button = mount('post')
    await settle()
    button.like()
    button.leave()
    await pass(31_000)

    counts.post = 5 // the endpoint's own cache has not caught up
    const returned = mount('post')
    await settle()
    assert.equal(returned.now.count, 6)
})

test('a returning visitor sees their stored likes at once', () => {
    const storage = createStorage({ 'likes:writing:post': '4' })
    const button = setup({ post: 5 }, { storage }).mount('post')
    assert.deepEqual(button.now, { count: 5, userLikes: 4, settled: false })
})

test('leaving does not wait for the next retry', async () => {
    const { counts, server, mount } = setup({ post: 5 })
    const button = mount('post')
    await settle()
    server.fail(500, 500, 500, 500)
    button.like()
    await pass(8000)
    server.recover()
    assert.equal(counts.post, 5)

    button.leave()
    await settle()
    assert.equal(counts.post, 6)
    await pass(60_000)
    assert.equal(counts.post, 6)
})

test('returning retries a like that had given up', async () => {
    const { counts, server, mount } = setup({ post: 5 })
    const button = mount('post')
    await settle()
    server.fail(...Array<number>(100).fill(500))
    button.like()
    await pass(120_000)
    button.leave()
    await settle()
    server.recover()

    mount('post')
    await pass(1000)
    assert.equal(counts.post, 6)
})

test('switching tabs sends likes at once, but never two requests for one item', async () => {
    const { counts, server, store, mount } = setup({ a: 1, b: 1 })
    const a = mount('a')
    const b = mount('b')
    await settle()
    server.holdWrites()
    a.like()
    await pass(500)
    a.like()
    b.like()

    store.flush()
    await settle()
    assert.deepEqual(
        server.posts().map(({ url, count }) => [url, count]),
        [
            ['/api/likes/a', 1],
            ['/api/likes/b', 1],
        ]
    )
    assert.deepEqual(server.keepalive, [true, true])

    // The page is still there, so the rest follows.
    await server.releaseWrites()
    await pass(1000)
    assert.deepEqual(counts, { a: 3, b: 2 })
    assert.ok(a.counts().every((c, i, all) => c >= (all[i - 1] ?? 0)))
    assert.equal(a.now.count, 3)
})

test('likes behind a request in flight are sent on the next visit', async () => {
    const page = setup({ post: 5 })
    const button = page.mount('post')
    await settle()
    page.server.holdWrites()
    button.like()
    await pass(500)
    button.like()
    page.close()
    await page.server.releaseWrites()
    assert.equal(page.server.posts().length, 1)

    const returned = page.open().mount('post', 5)
    await settle()
    assert.deepEqual(returned.now, { count: 7, userLikes: 2, settled: true })
    await pass(60_000)
    assert.equal(page.counts.post, 7)
    assert.equal(returned.now.count, 7)
})

for (const failure of [500, 'network'] as const) {
    test(`a like that failed (${failure}) survives reloads and is sent on a later visit`, async () => {
        const page = setup({ post: 5 })
        const button = page.mount('post')
        await settle()
        page.server.fail(...Array(50).fill(failure))
        button.like()
        await pass(1000)
        page.close()

        // Reloading again before anything is sent must not lose it either.
        const impatient = page.open()
        impatient.mount('post', 5)
        await pass(200)
        impatient.close()

        page.server.recover()
        const returned = page.open().mount('post', 5)
        await settle()
        assert.deepEqual(returned.now, {
            count: 6,
            userLikes: 1,
            settled: true,
        })
        await pass(60_000)
        assert.equal(page.counts.post, 6)
        assert.equal(returned.now.count, 6)
        assert.ok(returned.counts().every((count) => count === 6))
    })
}

test('likes given offline are kept when the page closes', async () => {
    const page = setup({ post: 5 }, { online: false })
    page.mount('post').like()
    page.close()
    assert.equal(page.server.posts().length, 0)

    page.open().mount('post', 5)
    await pass(1000)
    assert.equal(page.counts.post, 6)
})

test('a second tab does not send the same likes again', async () => {
    const page = setup({ post: 5 })
    const first = page.mount('post')
    await settle()
    page.server.fail(500)
    first.like()
    await pass(600)

    // It takes over the like that is waiting for a retry.
    const second = page.open().mount('post', 5)
    await pass(60_000)

    assert.equal(page.counts.post, 6)
    assert.equal(page.server.posts().length, 2)
    assert.equal(first.now.count, 6)
    assert.equal(second.now.count, 6)

    first.like()
    await pass(1000)
    assert.equal(page.counts.post, 7)
    assert.equal(first.now.count, 7)
})

test('a like sent while closing the page is not sent again', async () => {
    const page = setup({ post: 5 })
    page.mount('post').like()
    page.close()
    await settle()
    assert.equal(page.counts.post, 6)

    const returned = page.open().mount('post', 5)
    await pass(60_000)
    assert.equal(page.server.posts().length, 1)
    assert.deepEqual(returned.now, { count: 6, userLikes: 1, settled: true })
})

test('a reload shows a like whose request is still being handled', async () => {
    const page = setup({ post: 5 })
    const button = page.mount('post')
    await settle()
    page.server.holdWrites()
    button.like()
    page.close()

    const returned = page.open().mount('post', 5)
    await settle()
    assert.equal(returned.now.count, 6)

    await page.server.releaseWrites()
    page.counts.post += 1 // someone else's
    await pass(60_000)
    assert.deepEqual(display(returned), [6])

    const later = page.open().mount('post', 5)
    await settle()
    assert.equal(later.now.count, 7)
})

test('a like that never arrived is only remembered for a short time', async () => {
    const page = setup({ post: 5 })
    const button = page.mount('post')
    await settle()
    page.server.fail(500)
    button.like()
    page.close()

    const soon = page.open()
    const returned = soon.mount('post', 5)
    await pass(60_000)
    assert.deepEqual(new Set(returned.counts()), new Set([6]))
    soon.close()

    const later = page.open().mount('post', 5)
    await settle()
    assert.equal(later.now.count, 5)
})

test('liking again after a reload counts each like once', async () => {
    const page = setup({ post: 5 })
    const button = page.mount('post')
    await settle()
    page.server.holdWrites()
    button.like()
    page.close()

    const returned = page.open().mount('post', 5)
    await settle()
    page.server.fail(500)
    returned.like()
    await pass(600)
    assert.equal(returned.now.count, 7)

    await page.server.releaseWrites()
    await pass(60_000)
    assert.equal(page.counts.post, 7)
    assert.ok(returned.counts().every((count) => count <= 7))
    assert.equal(returned.now.count, 7)
})

/** Every count the visitor saw, without repeats. */
function display(button: { counts: () => number[] }) {
    return button.counts().filter((count, i, all) => count !== all[i - 1])
}

test('the count holds steady while a like fails, is retried and gives up', async () => {
    const { server, mount } = setup({ post: 5 })
    const button = mount('post')
    await settle()
    server.fail(...Array<number>(100).fill(503))
    button.like()
    await pass(120_000)
    assert.deepEqual(display(button), [5, 6])

    button.leave()
    const returned = mount('post')
    await pass(120_000)
    server.recover()
    returned.like()
    await pass(10_000)
    assert.deepEqual(display(returned), [6, 7])
})

test('the count holds steady when the server answers a lower one', async () => {
    // As when another visitor's like overwrote some in Notion.
    const { counts, mount } = setup({ post: 20 })
    const button = mount('post')
    await settle()
    counts.post = 12
    button.like()
    await pass(1000)
    assert.deepEqual(display(button), [20, 21])

    button.leave()
    await pass(31_000)
    const returned = mount('post', 5)
    await settle()
    returned.like()
    await pass(1000)
    assert.deepEqual(display(returned), [21, 22])
})

test('the count holds steady when tabs are switched during a request', async () => {
    const { server, store, mount } = setup({ post: 5 })
    const button = mount('post')
    await settle()
    server.holdWrites()
    button.like()
    await pass(500)
    button.like()
    store.flush()
    await settle()
    await server.releaseWrites()
    store.flush()
    await pass(60_000)
    assert.deepEqual(display(button), [5, 6, 7])
})

test("the count only goes up when a page's first count arrives late", async () => {
    const { server, mount } = setup({ post: 50 })
    server.hold()
    const button = mount('post', 5) // the page was built long ago
    button.like()
    await settle()
    await server.release()
    assert.deepEqual(display(button), [5, 6, 51])
})

test('only a rejected like lowers the count', async () => {
    const { server, mount } = setup({ post: 5 })
    const button = mount('post')
    await settle()
    server.fail(500, 404)
    button.like()
    button.like()
    await pass(60_000)
    assert.deepEqual(display(button), [5, 6, 7, 5])
    assert.equal(button.now.userLikes, 0)
})

test('a click after a rejected retry is sent', async () => {
    const { server, mount } = setup({ post: 5 })
    const button = mount('post')
    await settle()
    server.fail(500, 404)
    button.like()
    await pass(5000)
    assert.equal(button.now.count, 5)

    button.like()
    await pass(1000)
    assert.equal(server.posts().length, 3)
    assert.equal(button.now.count, 6)
})

test("likes given in another tab count towards this visitor's limit", async () => {
    const storage = createStorage()
    const { mount } = setup({ post: 0 }, { storage })
    mount('post').leave()
    storage.setItem('likes:writing:post', '9')

    const returned = mount('post')
    assert.equal(returned.like(), 10)
    assert.equal(returned.like(), null)
})
