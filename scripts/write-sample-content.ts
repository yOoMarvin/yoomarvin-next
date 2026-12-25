/**
 * Installs the invented content from `fixtures/` where the Notion crawl would
 * write the real snapshot, so CI can typecheck and build without credentials.
 *
 * Never part of a deploy: it refuses to run on Vercel, and `npm run build`
 * always crawls Notion first and overwrites this file.
 */

import path from 'node:path'
import fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { sampleContent } from '../fixtures/sample-content'

const generatedDir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
    'src',
    'generated'
)

async function writeSampleContent(): Promise<void> {
    if (process.env.VERCEL) {
        throw new Error('Refusing to install sample content on Vercel.')
    }

    await fs.mkdir(generatedDir, { recursive: true })
    await fs.writeFile(
        path.join(generatedDir, 'notion-content.json'),
        JSON.stringify(sampleContent) + '\n'
    )
    console.log('Sample content installed in src/generated/')
}

writeSampleContent().catch((err) => {
    console.error('write-sample-content failed:', err)
    process.exit(1)
})
