/**
 * Runs the build's single Notion crawl and writes what the site is built from:
 *
 * - `public/notion-assets/` — every file Notion hosts. Its own links are signed
 *   and expire after ~1 h, so the site never uses them.
 * - `src/generated/notion-content.json` — the pages and blocks, already linking
 *   to those local files. The app reads this instead of querying Notion again.
 *
 * The snapshot exists because this script and `next build` used to crawl
 * Notion independently, back to back. ~184 requests against a ~3 req/s limit
 * meant the build got rate limited mid-prerender, and a post that failed to
 * render was cached as a permanent 404.
 *
 * It is written last: if a query or download keeps failing, the script exits
 * with an error and the build stops.
 */

import path from 'node:path'
import fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { loadEnvConfig } from '@next/env'
import { connectToNotion } from '../src/lib/notion/connection'
import { crawlContent } from '../src/lib/notion/crawl'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
loadEnvConfig(rootDir)

const ASSETS_DIR = path.join(rootDir, 'public', 'notion-assets')
const CONTENT_PATH = path.join(
    rootDir,
    'src',
    'generated',
    'notion-content.json'
)

async function sync(): Promise<void> {
    const notion = connectToNotion()
    await fs.mkdir(ASSETS_DIR, { recursive: true })
    await fs.mkdir(path.dirname(CONTENT_PATH), { recursive: true })

    console.log('Crawling Notion (writing, work, TIL)...')
    const snapshot = await crawlContent({
        notion,
        assetsDir: ASSETS_DIR,
        fetch: (url) => fetch(url),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        log: (message) => console.log(message),
    })

    const json = JSON.stringify(snapshot) + '\n'
    await fs.writeFile(CONTENT_PATH, json)
    console.log(
        `Content snapshot written (${(json.length / 1024 / 1024).toFixed(2)} MB)`
    )
}

sync().catch((err) => {
    console.error('sync-notion-assets failed:', err)
    process.exit(1)
})
