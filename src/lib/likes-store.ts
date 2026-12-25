import { MAX_LIKES } from '@/lib/config'
import { isTemporaryStatus } from '@/lib/http'
import type { LikeableItem, LikeableType } from '@/lib/notion/types'

// Clicks closer together than this are sent as one request.
const BATCH_MS = 500

// Long enough that every like button mounting on the same page shares one
// request, short enough that counts still look live when you navigate back.
const COUNTS_TTL_MS = 30_000

// 1s, 2s, 4s … 32s: about a minute in all, then wait for the visitor.
const FIRST_RETRY_MS = 1000
const MAX_RETRIES = 6

// How long a new page trusts the count the last one showed over the server's:
// enough for a like to get through Notion, short if it never arrived after all.
const EXPECTED_TTL_MS = 30_000

type Counts = Record<string, number>

export interface LikesSnapshot {
    /** Every visitor's likes, including this visitor's unconfirmed ones. */
    count: number
    /** This visitor's own likes. */
    userLikes: number
    /** Whether the count request this watcher waited for has finished. */
    settled: boolean
}

interface Watcher {
    onChange: (snapshot: LikesSnapshot) => void
    settled: boolean
}

interface ItemState extends LikeableItem {
    /** The count on screen. Only a rejected like ever lowers it. */
    shown: number
    /** Whether a request is in flight. */
    sending: boolean
    /** Failed sends since the last success. */
    failures: number
    timer: ReturnType<typeof setTimeout> | null
    watchers: Set<Watcher>
}

type PostResult =
    | { outcome: 'accepted'; likes?: number }
    | { outcome: 'failed' }
    | { outcome: 'rejected' }

interface LikesStoreOptions {
    fetch: (url: string, init?: RequestInit) => Promise<Response>
    storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
    isOnline: () => boolean
}

/**
 * A visitor's likes, from click to server. Browser storage is the truth, shared
 * by every tab and visit. It holds per item:
 *
 * - `likes:` how many likes the visitor gave
 * - `likes-unsent:` those that are not delivered yet
 * - `likes-expected:` the count shown when some were sent, for a short time, in
 *   case the next page asks the server before they got there
 *
 * Likes leave `likes-unsent:` just before they are sent and return to it if that
 * fails. So no other tab sends them too, and if the page closes in between they
 * count as delivered: keepalive makes that likely, and sending them again on
 * the next visit would count most of them twice.
 *
 * A steady count matters more than an exact one: while a page is open its count
 * never goes down, unless the server rejects a like for good.
 */
export function createLikesStore({
    fetch,
    storage: browserStorage,
    isOnline,
}: LikesStoreOptions) {
    const storage = withMemoryFallback(browserStorage)
    const items = new Map<string, ItemState>()
    const countRequests = new Map<
        LikeableType,
        { counts: Promise<Counts>; startedAt: number }
    >()

    /**
     * Every count for a content type. /til mounts one like button per entry,
     * and they all share this request.
     */
    function loadCounts(type: LikeableType): Promise<Counts> {
        const recent = countRequests.get(type)
        if (recent && Date.now() - recent.startedAt < COUNTS_TTL_MS) {
            return recent.counts
        }

        const request = { counts: requestCounts(type), startedAt: Date.now() }
        countRequests.set(type, request)
        // Never cache a failure: the next watcher should ask again.
        request.counts.catch(() => {
            if (countRequests.get(type) === request) countRequests.delete(type)
        })
        return request.counts
    }

    async function requestCounts(type: LikeableType): Promise<Counts> {
        const response = await fetch(`/api/likes?type=${type}`)
        if (!response.ok) throw new Error(`Like counts: ${response.status}`)
        const { likes } = (await response.json()) as { likes?: Counts }
        if (!likes) throw new Error('Like counts: missing from the reply')
        return likes
    }

    async function refresh(item: ItemState) {
        try {
            const count = (await loadCounts(item.type))[item.key]
            if (typeof count === 'number') raise(item, count)
        } catch {
            // Keep showing the count we have.
        }
    }

    function itemId({ type, key }: LikeableItem) {
        return `${type}:${key}`
    }

    function readLikes(name: string): number {
        const stored = Math.floor(Number(storage.get(name))) || 0
        return Math.min(Math.max(stored, 0), MAX_LIKES)
    }

    const userLikes = (item: LikeableItem) => readLikes(`likes:${itemId(item)}`)

    function setUserLikes(item: LikeableItem, count: number) {
        storage.set(`likes:${itemId(item)}`, String(count))
    }

    const unsentLikes = (item: LikeableItem) =>
        readLikes(`likes-unsent:${itemId(item)}`)

    function setUnsentLikes(item: LikeableItem, count: number) {
        storage.set(
            `likes-unsent:${itemId(item)}`,
            count > 0 ? String(count) : null
        )
    }

    /** The count shown when likes were last sent, or 0 once that is too old. */
    function expectedCount(item: LikeableItem): number {
        const stored = storage.get(`likes-expected:${itemId(item)}`) ?? ''
        const [count, until] = stored.split('@').map(Number)
        return Date.now() < until ? count : 0
    }

    function setExpectedCount(item: LikeableItem, count: number | null) {
        storage.set(
            `likes-expected:${itemId(item)}`,
            count === null ? null : `${count}@${Date.now() + EXPECTED_TTL_MS}`
        )
    }

    function itemFor(target: LikeableItem, initialLikes = 0): ItemState {
        const id = itemId(target)
        let item = items.get(id)
        if (!item) {
            item = {
                ...target,
                shown: 0,
                sending: false,
                failures: 0,
                timer: null,
                watchers: new Set(),
            }
            raise(item, Math.max(initialLikes, expectedCount(item)))
            items.set(id, item)
        }
        return item
    }

    /**
     * Takes a count from the server. A lower one than shown is a slow reply, or
     * comes from a cache that hasn't seen the latest like.
     */
    function raise(item: ItemState, count: number) {
        item.shown = Math.max(item.shown, count + unsentLikes(item))
    }

    function notify(item: ItemState) {
        const count = item.shown
        for (const { onChange, settled } of item.watchers) {
            onChange({ count, userLikes: userLikes(item), settled })
        }
    }

    function schedule(item: ItemState, delay: number) {
        if (item.timer) clearTimeout(item.timer)
        item.timer = setTimeout(() => {
            item.timer = null
            void send(item)
        }, delay)
    }

    /**
     * Sends an item's unsent likes, unless a request is in flight: the server
     * reads, adds and writes back, so overlapping requests could lose likes.
     * Whatever is left goes out when the current request is answered.
     */
    async function send(item: ItemState) {
        if (item.sending) return
        const count = unsentLikes(item)
        if (count === 0) {
            item.failures = 0 // another tab has sent them
            return
        }
        if (item.timer) clearTimeout(item.timer)
        item.timer = null

        setUnsentLikes(item, 0)
        setExpectedCount(item, item.shown)
        item.sending = true
        const result = await post(item, count)
        item.sending = false

        if (result.outcome === 'failed') {
            setUnsentLikes(item, unsentLikes(item) + count)
            setExpectedCount(item, null)
            item.failures += 1
            if (item.failures <= MAX_RETRIES) {
                schedule(item, FIRST_RETRY_MS * 2 ** (item.failures - 1))
            }
            return
        }

        item.failures = 0
        if (result.outcome === 'rejected') {
            // The server will never count these, so neither should we.
            setUserLikes(item, Math.max(userLikes(item) - count, 0))
            setExpectedCount(item, null)
            item.shown -= count
        } else if (result.likes !== undefined) {
            raise(item, result.likes)
            setExpectedCount(item, result.likes)
        }
        if (!item.timer) void send(item)
        notify(item)
    }

    async function post(item: ItemState, count: number): Promise<PostResult> {
        const query = item.type === 'til' ? '?type=til' : ''
        let response: Response
        try {
            response = await fetch(`/api/likes/${item.key}${query}`, {
                method: 'POST',
                // Lets the request outlive the page.
                keepalive: true,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ count }),
            })
        } catch {
            return { outcome: 'failed' }
        }
        if (!response.ok) {
            const temporary = isTemporaryStatus(response.status)
            return { outcome: temporary ? 'failed' : 'rejected' }
        }
        try {
            const { likes } = (await response.json()) as { likes?: unknown }
            if (typeof likes === 'number') return { outcome: 'accepted', likes }
        } catch {
            // Counted, but the reply is unreadable. Sending again would count
            // the like twice.
        }
        return { outcome: 'accepted' }
    }

    return {
        /**
         * Reports an item's likes now and on every change. Call the returned
         * function when leaving the page: it also sends any unsent likes.
         */
        watch(
            target: LikeableItem,
            initialLikes: number,
            onChange: Watcher['onChange']
        ): () => void {
            const item = itemFor(target, initialLikes)
            const watcher: Watcher = { onChange, settled: false }
            item.watchers.add(watcher)

            // Pick up likes that an earlier visit could not deliver.
            if (unsentLikes(item) > 0 && !item.timer && !item.sending) {
                item.failures = 1
                schedule(item, BATCH_MS)
            }
            notify(item)
            void refresh(item).then(() => {
                watcher.settled = true
                notify(item)
            })

            return () => {
                item.watchers.delete(watcher)
                if (isOnline()) void send(item)
            }
        },

        /** Returns the visitor's new like count, or null at the limit. */
        like(target: LikeableItem): number | null {
            const item = itemFor(target)
            const likes = userLikes(item) + 1
            if (likes > MAX_LIKES) return null
            setUserLikes(item, likes)
            setUnsentLikes(item, unsentLikes(item) + 1)
            item.shown += 1

            if (item.failures > MAX_RETRIES) item.failures = 0
            // While a retry is waiting, the like joins it.
            if (item.failures === 0) schedule(item, BATCH_MS)
            notify(item)
            return likes
        },

        /**
         * Sends what it can, for when the page may be about to close. Likes
         * that just failed stay stored instead: if they failed again now,
         * nobody would be there to notice.
         */
        flush() {
            if (!isOnline()) return
            for (const item of items.values()) {
                if (item.failures === 0) void send(item)
            }
        },
    }
}

/** Keeps values in memory while the browser refuses to store them. */
function withMemoryFallback(storage: LikesStoreOptions['storage']) {
    const memory = new Map<string, string | null>()
    return {
        get(name: string): string | null {
            const kept = memory.get(name)
            if (kept !== undefined) return kept
            try {
                return storage.getItem(name)
            } catch {
                return null // private browsing or unavailable
            }
        },
        set(name: string, value: string | null) {
            try {
                if (value === null) storage.removeItem(name)
                else storage.setItem(name, value)
                memory.delete(name)
            } catch {
                memory.set(name, value)
            }
        },
    }
}

/** The store every like button on the site shares. */
export const likesStore = createLikesStore({
    fetch: (url, init) => fetch(url, init),
    storage: {
        getItem: (name) => localStorage.getItem(name),
        setItem: (name, value) => localStorage.setItem(name, value),
        removeItem: (name) => localStorage.removeItem(name),
    },
    isOnline: () => navigator.onLine,
})

if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', () => likesStore.flush())
    // Mobile browsers can drop a hidden tab without firing pagehide.
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') likesStore.flush()
    })
}
