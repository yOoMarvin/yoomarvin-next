import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

const rootDir = path.resolve(import.meta.dirname, '..')
const contentPath = path.join(rootDir, 'src/generated/notion-content.json')

function runScript(name: string, env: Record<string, string>) {
    return spawnSync('npm', ['run', name], {
        cwd: rootDir,
        env: { ...process.env, ...env },
        encoding: 'utf8',
    })
}

// The write time, not the content: CI installs the sample before testing, so an
// unwanted rewrite would leave identical content behind.
function contentWrittenAt(): number | null {
    return fs.existsSync(contentPath) ? fs.statSync(contentPath).mtimeMs : null
}

test('sample content refuses to install on Vercel', () => {
    const before = contentWrittenAt()

    const result = runScript('sample-content', { VERCEL: '1' })

    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /sample content.*Vercel/i)
    assert.equal(contentWrittenAt(), before)
})

test('the normal build stops before building without a Notion token', () => {
    const before = contentWrittenAt()

    // Empty rather than unset, so a local .env.local cannot fill it back in.
    const result = runScript('build', { NOTION_TOKEN: '' })

    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /NOTION_TOKEN/)
    assert.doesNotMatch(result.stdout, /next build/)
    assert.equal(contentWrittenAt(), before)
})

test('the normal build stops before building when the crawl fails', () => {
    const before = contentWrittenAt()

    // Fails every request locally, so the test never contacts Notion.
    const offline =
        'data:text/javascript,globalThis.fetch=()=>Promise.reject(Error("simulated-outage"))'
    const result = runScript('build', {
        NODE_OPTIONS: `--import=${offline}`,
        NOTION_TOKEN: 'dummy',
        NOTION_WRITING_DB_ID: 'dummy',
        NOTION_WORK_DB_ID: 'dummy',
        NOTION_TIL_DB_ID: 'dummy',
    })

    assert.notEqual(result.status, 0)
    assert.match(result.stdout, /Crawling Notion/)
    assert.match(result.stderr, /simulated-outage/)
    assert.doesNotMatch(result.stdout, /next build/)
    assert.equal(contentWrittenAt(), before)
})
