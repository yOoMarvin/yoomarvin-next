/**
 * Local copies of the files Notion hosts. Notion only hands out signed links
 * that expire after about an hour, so a deployed page must never contain one.
 */

import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { isTemporaryStatus } from '../http'
import { withRetries, type Sleep } from './retry'

const PUBLIC_PATH = '/notion-assets'

/** Hosts that serve nothing but files. */
const STORAGE_HOSTS = [
    /(^|\.)notion-static\.com$/,
    /(^|\.)notionusercontent\.com$/,
    /^file\.notion\.so$/,
    /^prod-files-secure\.s3[.-][a-z0-9.-]*amazonaws\.com$/,
]

/** Hosts that also serve Notion's own pages. */
const APP_HOSTS = [/(^|\.)notion\.so$/, /(^|\.)notion\.site$/]

export interface AssetOptions {
    /** The folder served as `/notion-assets`. */
    assetsDir: string
    fetch: (url: string) => Promise<Response>
    sleep: Sleep
}

class DownloadError extends Error {
    constructor(readonly status: number) {
        super(`the server answered ${status}`)
    }
}

/**
 * Downloads every Notion-hosted file in `value` and points its links there.
 * Rejects if a download keeps failing: the alternative is shipping a link that
 * stops working within the hour.
 */
export async function localizeAssets<T>(
    value: T,
    options: AssetOptions
): Promise<T> {
    const copy = structuredClone(value)
    for (const link of findHostedLinks(copy)) {
        link.url = await store(link.url, options)
    }
    return copy
}

interface Link {
    url: string
}

/**
 * Notion describes a file the same way wherever it appears: `type: 'file'` if
 * it hosts it, `type: 'external'` for a link the author entered. Such a link
 * can still point at Notion, and then it can expire like any other.
 *
 * An embed is only a link, usually to a web page. It counts when it points at
 * Notion's file storage, but not when it points at a Notion page.
 */
function findHostedLinks(value: unknown): Link[] {
    if (!isRecord(value)) return []
    if (value.type === 'file' && isLink(value.file)) return [value.file]
    if (value.type === 'external' && isLink(value.external)) {
        const { url } = value.external
        const hosted = isNotionStorage(url) || isOnHost(url, APP_HOSTS)
        return hosted ? [value.external] : []
    }
    if (value.type === 'embed' && isLink(value.embed)) {
        return isNotionStorage(value.embed.url) ? [value.embed] : []
    }
    return Object.values(value).flatMap(findHostedLinks)
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null
}

function isLink(value: unknown): value is Link {
    return isRecord(value) && typeof value.url === 'string'
}

function isNotionStorage(url: string): boolean {
    if (isOnHost(url, STORAGE_HOSTS)) return true
    // S3 links can also name the bucket in the path instead of the host.
    return (
        isOnHost(url, [/^s3[.-][a-z0-9.-]*amazonaws\.com$/]) &&
        /^\/(prod-files-secure|[a-z-]+\.notion-static\.com)\//.test(
            new URL(url).pathname
        )
    )
}

function isOnHost(url: string, hosts: RegExp[]): boolean {
    if (!URL.canParse(url)) return false
    const { hostname } = new URL(url)
    return hosts.some((host) => host.test(hostname))
}

async function store(
    url: string,
    { assetsDir, fetch, sleep }: AssetOptions
): Promise<string> {
    // The signature changes on every crawl; the pathname identifies the file.
    const { pathname } = new URL(url)
    const filename = hash(pathname) + extensionOf(pathname)
    const destination = path.join(assetsDir, filename)

    if (!(await exists(destination))) {
        const content = await withRetries(
            () => download(url, fetch),
            isTransientDownload,
            sleep
        ).catch((error: Error) => {
            // Without the query: it holds the signature, and this gets logged.
            throw new Error(
                `Could not download ${pathname}: ${error.message}`,
                { cause: error }
            )
        })
        // Renamed into place once complete, so a build that dies halfway
        // leaves nothing the next one would mistake for the whole file.
        const partial = `${destination}.partial`
        await fs.writeFile(partial, content)
        await fs.rename(partial, destination)
    }
    return `${PUBLIC_PATH}/${filename}`
}

async function download(
    url: string,
    fetch: AssetOptions['fetch']
): Promise<Buffer> {
    const response = await fetch(url)
    if (!response.ok) throw new DownloadError(response.status)
    return Buffer.from(await response.arrayBuffer())
}

function isTransientDownload(error: unknown): boolean {
    // Anything but an answer from the server is a network failure.
    if (!(error instanceof DownloadError)) return true
    return isTemporaryStatus(error.status)
}

async function exists(file: string): Promise<boolean> {
    return fs.access(file).then(
        () => true,
        () => false
    )
}

function hash(value: string): string {
    return crypto.createHash('sha256').update(value).digest('hex').slice(0, 16)
}

function extensionOf(pathname: string): string {
    // Resized images end in a size after the file name: `photo.png/size/w=1420`.
    const file = pathname.replace(/\/size\/[^/]*$/, '')
    const extension = path.extname(file).toLowerCase()
    return /^\.[a-z0-9]{1,5}$/.test(extension) ? extension : '.bin'
}
