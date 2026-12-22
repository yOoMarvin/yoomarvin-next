/**
 * Invented Notion content, so CI can typecheck and build the site without
 * credentials. Nothing here is real. `scripts/write-sample-content.ts` installs
 * it in place of the snapshot that `scripts/sync-notion-assets.ts` crawls.
 *
 * Typed against the Notion SDK on purpose: if the response shape changes, the
 * typecheck fails here instead of the sample quietly drifting from reality.
 */

import type { RichTextItemResponse } from '@notionhq/client/build/src/api-endpoints'
import type {
    ContentSnapshot,
    NotionBlock,
    PageObjectResponse,
} from '../src/lib/notion/types'

const CREATED_AT = '2026-01-01T00:00:00.000Z'
const USER = {
    object: 'user',
    id: '00000000-0000-4000-8000-000000000001',
} as const
const DATA_SOURCE = {
    type: 'data_source_id',
    data_source_id: '00000000-0000-4000-8000-000000000002',
    database_id: '00000000-0000-4000-8000-000000000003',
} as const

const POST_ID = '00000000-0000-4000-8000-000000000101'
const INTERNAL_WORK_ID = '00000000-0000-4000-8000-000000000201'
const EXTERNAL_WORK_ID = '00000000-0000-4000-8000-000000000202'
const TIL_ID = '00000000-0000-4000-8000-000000000301'

const IMAGE_PATHNAME = '/sample/cover.png'
const IMAGE_URL = `https://prod-files-secure.s3.us-west-2.amazonaws.com${IMAGE_PATHNAME}`

type Properties = PageObjectResponse['properties']

function text(content: string): RichTextItemResponse[] {
    return [
        {
            type: 'text',
            text: { content, link: null },
            annotations: {
                bold: false,
                italic: false,
                strikethrough: false,
                underline: false,
                code: false,
                color: 'default',
            },
            plain_text: content,
            href: null,
        },
    ]
}

function title(value: string): Properties[string] {
    return { id: 'title', type: 'title', title: text(value) }
}

function richText(value: string): Properties[string] {
    return { id: 'text', type: 'rich_text', rich_text: text(value) }
}

function select(name: string): Properties[string] {
    return {
        id: 'select',
        type: 'select',
        select: { id: name, name, color: 'default' },
    }
}

function date(start: string, end: string | null = null): Properties[string] {
    return { id: 'date', type: 'date', date: { start, end, time_zone: null } }
}

function likes(value: number): Properties[string] {
    return { id: 'likes', type: 'number', number: value }
}

function page(id: string, properties: Properties): PageObjectResponse {
    return {
        object: 'page',
        id,
        created_time: CREATED_AT,
        last_edited_time: CREATED_AT,
        created_by: USER,
        last_edited_by: USER,
        cover: null,
        icon: null,
        parent: DATA_SOURCE,
        in_trash: false,
        archived: false,
        is_locked: false,
        properties,
        url: `https://example.com/${id}`,
        public_url: null,
    }
}

function blockBase(id: string, parentId: string) {
    return {
        object: 'block',
        id,
        parent: { type: 'page_id', page_id: parentId },
        created_time: CREATED_AT,
        last_edited_time: CREATED_AT,
        created_by: USER,
        last_edited_by: USER,
        has_children: false,
        archived: false,
        in_trash: false,
    } as const
}

function paragraph(id: string, parentId: string, value: string): NotionBlock {
    return {
        ...blockBase(id, parentId),
        type: 'paragraph',
        paragraph: { rich_text: text(value), color: 'default' },
    }
}

export const sampleContent: ContentSnapshot = {
    generatedAt: CREATED_AT,
    writing: {
        pages: [
            page(POST_ID, {
                Title: title('Sample post'),
                Slug: richText('sample-post'),
                Status: select('Published'),
                Date: date('2026-01-15'),
                Excerpt: richText('An invented post for CI builds.'),
                Likes: likes(3),
            }),
        ],
        blocks: {
            [POST_ID]: [
                paragraph('sample-post-intro', POST_ID, 'An invented post.'),
                {
                    ...blockBase('sample-post-image', POST_ID),
                    type: 'image',
                    image: {
                        type: 'file',
                        file: { url: IMAGE_URL, expiry_time: CREATED_AT },
                        caption: text('Sample image'),
                    },
                },
            ],
        },
    },
    work: {
        pages: [
            page(INTERNAL_WORK_ID, {
                Title: title('Sample case study'),
                slug: richText('sample-work'),
                Status: select('Published'),
                Type: select('Inhouse'),
                LinkMode: select('Internal'),
                Date: date('2025-03-01', '2025-09-01'),
                Excerpt: richText('An invented internal work item.'),
                CoverImage: {
                    id: 'cover',
                    type: 'files',
                    files: [
                        {
                            type: 'file',
                            name: 'cover.png',
                            file: { url: IMAGE_URL, expiry_time: CREATED_AT },
                        },
                    ],
                },
            }),
            page(EXTERNAL_WORK_ID, {
                Title: title('Sample side project'),
                Status: select('Published'),
                Type: select('Personal'),
                LinkMode: select('External'),
                ExternalUrl: {
                    id: 'url',
                    type: 'url',
                    url: 'https://example.com',
                },
                Date: date('2024-06-01'),
                Excerpt: richText('An invented external work item.'),
                Icon: richText('Code'),
            }),
        ],
        blocks: {
            [INTERNAL_WORK_ID]: [
                paragraph(
                    'sample-work-intro',
                    INTERNAL_WORK_ID,
                    'An invented case study.'
                ),
            ],
            [EXTERNAL_WORK_ID]: [],
        },
    },
    til: {
        pages: [
            page(TIL_ID, {
                Title: title('Sample TIL'),
                Status: select('Published'),
                Date: date('2026-01-10'),
                Likes: likes(1),
            }),
        ],
        blocks: {
            [TIL_ID]: [
                paragraph('sample-til-intro', TIL_ID, 'An invented learning.'),
            ],
        },
    },
}

/** Points the sample image at a file that is already committed in `public/`. */
export const sampleAssetManifest: Record<string, string> = {
    [IMAGE_PATHNAME]: '/web-app-manifest-512x512.png',
}
