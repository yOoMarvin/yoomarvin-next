/**
 * Whether an HTTP error status is worth trying again: the server failed (5xx),
 * timed out waiting for the request (408) or is rate limiting (429). Any other
 * error would be answered the same way again.
 */
export function isTemporaryStatus(status: number): boolean {
    return status >= 500 || status === 408 || status === 429
}
