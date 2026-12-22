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

function readContent(): string | null {
    return fs.existsSync(contentPath)
        ? fs.readFileSync(contentPath, 'utf8')
        : null
}

test('sample content refuses to install on Vercel', () => {
    const before = readContent()

    const result = runScript('sample-content', { VERCEL: '1' })

    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /sample content.*Vercel/i)
    assert.equal(readContent(), before)
})

test('the normal build stops before building when it cannot reach Notion', () => {
    const before = readContent()

    // Empty rather than unset, so a local .env.local cannot fill it back in.
    const result = runScript('build', { NOTION_TOKEN: '' })

    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /NOTION_TOKEN/)
    assert.doesNotMatch(result.stdout, /next build/)
    assert.equal(readContent(), before)
})
