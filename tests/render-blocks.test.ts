import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { renderBlocks } from '../src/components/writing/render-blocks'
import type { NotionBlock } from '../src/lib/notion/types'
import assetManifest from '../src/generated/notion-asset-manifest.json'

let nextId = 0

// Only the fields the renderer reads; the rest of Notion's block envelope is
// irrelevant here.
function block(
    type: NotionBlock['type'],
    value: object,
    children?: NotionBlock[]
): NotionBlock {
    return {
        id: `block-${nextId++}`,
        type,
        [type]: value,
        children,
    } as unknown as NotionBlock
}

function text(content: string, annotations = {}, href: string | null = null) {
    return [{ plain_text: content, annotations, href }]
}

function render(...blocks: NotionBlock[]): string {
    return renderToStaticMarkup(renderBlocks(blocks))
}

test('consecutive list items share one list, and other blocks split it', () => {
    const html = render(
        block('bulleted_list_item', { rich_text: text('One') }),
        block('bulleted_list_item', { rich_text: text('Two') }),
        block('paragraph', { rich_text: text('Break') }),
        block('bulleted_list_item', { rich_text: text('Three') }),
        block('numbered_list_item', { rich_text: text('First') })
    )

    assert.equal(
        html,
        '<ul><li>One</li><li>Two</li></ul><p>Break</p>' +
            '<ul><li>Three</li></ul><ol><li>First</li></ol>'
    )
})

test('nested list items render inside their parent item', () => {
    const html = render(
        block('bulleted_list_item', { rich_text: text('Parent') }, [
            block('numbered_list_item', { rich_text: text('Child') }),
        ])
    )

    assert.match(
        html,
        /^<ul><li>Parent<div[^>]*><ol><li>Child<\/li><\/ol><\/div><\/li><\/ul>$/
    )
})

test('annotated and linked text keeps its formatting', () => {
    const html = render(
        block('paragraph', {
            rich_text: [
                ...text('npm test', { code: true }),
                ...text('docs', {}, 'https://example.com/docs'),
            ],
        })
    )

    assert.match(html, /<code>npm test<\/code>/)
    assert.match(html, /<a href="https:\/\/example\.com\/docs"[^>]*>docs<\/a>/)
})

test('video share links become embeddable players', () => {
    const cases = [
        [
            'https://www.youtube.com/watch?v=abc123',
            'https://www.youtube.com/embed/abc123',
        ],
        ['https://youtu.be/abc123?t=5', 'https://www.youtube.com/embed/abc123'],
        [
            'https://www.youtube.com/shorts/abc123',
            'https://www.youtube.com/embed/abc123',
        ],
        [
            'https://www.loom.com/share/abc123',
            'https://www.loom.com/embed/abc123',
        ],
    ]

    for (const [shared, embedded] of cases) {
        const html = render(
            block('video', { type: 'external', external: { url: shared } })
        )
        assert.ok(html.includes(`<iframe src="${embedded}"`), shared)
    }
})

test('Notion-hosted images are served from the downloaded copy', () => {
    // Taken from whichever manifest is installed: sample or a real crawl.
    const [entry] = Object.entries(assetManifest)
    assert.ok(entry, 'the installed asset manifest is empty')
    const [pathname, localPath] = entry

    const html = render(
        block('image', {
            type: 'file',
            file: {
                url: `https://notion-files.example${pathname}?X-Amz-Signature=expired`,
            },
            caption: text('A caption'),
        })
    )

    assert.ok(html.includes(`src="${localPath}"`))
    assert.ok(html.includes('alt="A caption"'))
    assert.doesNotMatch(html, /X-Amz-Signature/)
})
