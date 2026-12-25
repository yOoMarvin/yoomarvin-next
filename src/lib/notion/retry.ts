import {
    APIErrorCode,
    ClientErrorCode,
    isHTTPResponseError,
    isNotionClientError,
} from '@notionhq/client'

// Waits of roughly 1, 2 and 4 seconds: long enough to outlast a brief outage,
// short enough that a request-time like count doesn't hang on a real one.
const MAX_ATTEMPTS = 4
const BASE_DELAY_MS = 1000
const MAX_RETRY_AFTER_MS = 60_000

export type Sleep = (ms: number) => Promise<void>

/** Transient failures of a read: 5xx, rate limits, timeouts and network errors. */
export function isTransient(error: unknown): boolean {
    if (isHTTPResponseError(error)) {
        return (
            error.status >= 500 ||
            error.status === 429 ||
            error.code === APIErrorCode.ConflictError
        )
    }
    if (isNotionClientError(error)) {
        return error.code === ClientErrorCode.RequestTimeout
    }
    // Network failures (`fetch failed`, DNS, socket resets) never reach the
    // SDK's error types.
    return true
}

/**
 * Runs a Notion call again while it fails with an error `canRetry` accepts.
 * The last error is thrown once the attempts run out — callers must not turn
 * it into an empty result, or a blip becomes a cached 404.
 */
export async function withRetries<T>(
    request: () => Promise<T>,
    canRetry: (error: unknown) => boolean,
    sleep: Sleep
): Promise<T> {
    for (let attempt = 1; ; attempt++) {
        try {
            return await request()
        } catch (error) {
            if (attempt >= MAX_ATTEMPTS || !canRetry(error)) throw error
            await sleep(retryAfterMs(error) ?? backoffMs(attempt))
        }
    }
}

function backoffMs(attempt: number): number {
    return BASE_DELAY_MS * 2 ** (attempt - 1) * (0.5 + Math.random())
}

/** How long Notion asked us to wait, which it does when rate limiting. */
function retryAfterMs(error: unknown): number | undefined {
    if (!isHTTPResponseError(error)) return undefined
    const headers = error.headers as Headers
    const seconds = Number.parseInt(headers.get('retry-after') ?? '', 10)
    return Number.isNaN(seconds)
        ? undefined
        : Math.min(seconds * 1000, MAX_RETRY_AFTER_MS)
}
