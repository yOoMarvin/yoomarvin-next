import type { LikeableType } from '@/lib/notion/types'

// Clicks closer together than this are sent as one request.
const BATCH_MS = 500

export const MAX_LIKES = 10

// Long enough that every like button mounting on the same page shares one
// request, short enough that counts still look live when you navigate back.
const COUNTS_TTL_MS = 30_000

// 1s, 2s, 4s … 32s: about a minute in all, then wait for the visitor.
const FIRST_RETRY_MS = 1000
const MAX_RETRIES = 6

type Counts = Record<string, number>

export interface LikeableItem {
    type: LikeableType
    /** Slug for writing, page id for TIL. */
    slug: string
}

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
    initialLikes: number
    /** Latest count from the server; null until it has sent one. */
    confirmed: number | null
    userLikes: number
    /** Likes not sent yet. */
    pending: number
    /** Likes sent but not answered yet. */
    inFlight: number
    /** A count that arrived while likes were in flight. */
    held: number | null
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
    storage: Pick<Storage, 'getItem' | 'setItem'>
}

export function createLikesStore({ fetch, storage }: LikesStoreOptions) {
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

    async function refresh(item: ItemState, watcher: Watcher) {
        try {
            const count = (await loadCounts(item.type))[item.slug]
            if (typeof count === 'number') {
                // It may or may not include likes that are in flight. Wait for
                // their own reply rather than risk showing them twice.
                if (item.inFlight > 0) item.held = count
                else confirm(item, count)
            }
        } catch {
            // Keep showing the count we have.
        }
        watcher.settled = true
        notify(item)
    }

    function storageKey({ type, slug }: LikeableItem) {
        return `likes:${type}:${slug}`
    }

    function readUserLikes(item: LikeableItem): number {
        try {
            const stored = Number(storage.getItem(storageKey(item))) || 0
            return Math.min(Math.max(stored, 0), MAX_LIKES)
        } catch {
            return 0 // private browsing or unavailable
        }
    }

    function setUserLikes(item: ItemState, userLikes: number) {
        item.userLikes = userLikes
        try {
            storage.setItem(storageKey(item), String(userLikes))
        } catch {
            // private browsing or unavailable
        }
    }

    function itemFor(target: LikeableItem, initialLikes = 0): ItemState {
        const key = storageKey(target)
        let item = items.get(key)
        if (!item) {
            item = {
                ...target,
                initialLikes,
                confirmed: null,
                userLikes: 0,
                pending: 0,
                inFlight: 0,
                held: null,
                failures: 0,
                timer: null,
                watchers: new Set(),
            }
            items.set(key, item)
        }
        return item
    }

    function currentCount(item: ItemState): number {
        return item.confirmed ?? item.initialLikes
    }

    /**
     * Takes a count from the server. Counts only grow, so a lower one is an
     * older one: a slow reply, or a cache that hasn't seen the latest like.
     */
    function confirm(item: ItemState, count: number) {
        item.confirmed = Math.max(item.confirmed ?? 0, count)
    }

    function notify(item: ItemState) {
        const count = currentCount(item) + item.inFlight + item.pending
        for (const { onChange, settled } of item.watchers) {
            onChange({ count, userLikes: item.userLikes, settled })
        }
    }

    function schedule(item: ItemState, delay: number) {
        if (item.timer) clearTimeout(item.timer)
        item.timer = setTimeout(() => {
            item.timer = null
            sendNext(item)
        }, delay)
    }

    /**
     * Sends one request at a time per item: the server reads, adds and writes
     * back, so overlapping requests could lose likes. Whatever is pending goes
     * out when the current request is answered.
     */
    function sendNext(item: ItemState) {
        if (item.inFlight === 0) void send(item)
    }

    async function send(item: ItemState) {
        const count = item.pending
        if (count === 0) return
        if (item.timer) clearTimeout(item.timer)
        item.timer = null
        item.pending = 0
        item.inFlight += count
        const result = await post(item, count)
        item.inFlight -= count

        if (result.outcome === 'accepted') {
            item.failures = 0
            confirm(item, result.likes ?? currentCount(item) + count)
        } else if (result.outcome === 'rejected') {
            // The server will never count these, so neither should we.
            item.failures = 0
            setUserLikes(item, Math.max(item.userLikes - count, 0))
        } else {
            item.pending += count
            item.failures += 1
            if (item.failures <= MAX_RETRIES) {
                schedule(item, FIRST_RETRY_MS * 2 ** (item.failures - 1))
            }
        }
        if (item.held !== null && item.inFlight === 0) {
            confirm(item, item.held)
            item.held = null
        }
        if (result.outcome !== 'failed' && !item.timer) sendNext(item)
        notify(item)
    }

    async function post(item: ItemState, count: number): Promise<PostResult> {
        const query = item.type === 'til' ? '?type=til' : ''
        let response: Response
        try {
            response = await fetch(`/api/likes/${item.slug}${query}`, {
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
            const { status } = response
            const temporary = status >= 500 || status === 408 || status === 429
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
         * function when leaving the page: it also sends any pending likes.
         */
        watch(
            target: LikeableItem,
            initialLikes: number,
            onChange: Watcher['onChange']
        ): () => void {
            const item = itemFor(target, initialLikes)
            const watcher: Watcher = { onChange, settled: false }
            item.watchers.add(watcher)
            // Another tab may have added some since.
            item.userLikes = Math.max(item.userLikes, readUserLikes(item))

            // Pick up likes that ran out of retries on an earlier visit.
            if (item.failures > MAX_RETRIES) {
                item.failures = 0
                schedule(item, BATCH_MS)
            }
            notify(item)
            void refresh(item, watcher)

            return () => {
                item.watchers.delete(watcher)
                sendNext(item)
            }
        },

        /** Returns the visitor's new like count, or null at the limit. */
        like(target: LikeableItem): number | null {
            const item = itemFor(target)
            if (item.userLikes >= MAX_LIKES) return null
            setUserLikes(item, item.userLikes + 1)
            item.pending += 1

            if (item.failures > MAX_RETRIES) item.failures = 0
            // While a retry is waiting, the like joins it.
            if (item.failures === 0) schedule(item, BATCH_MS)
            notify(item)
            return item.userLikes
        },

        /**
         * Sends everything pending right away, for when the page may be about
         * to close and there is no later.
         */
        flush() {
            for (const item of items.values()) void send(item)
        },
    }
}

/** The store every like button on the site shares. */
export const likesStore = createLikesStore({
    fetch: (url, init) => fetch(url, init),
    storage: {
        getItem: (key) => localStorage.getItem(key),
        setItem: (key, value) => localStorage.setItem(key, value),
    },
})

if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', () => likesStore.flush())
    // Mobile browsers can drop a hidden tab without firing pagehide.
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') likesStore.flush()
    })
}
