import type {
    PageObjectResponse,
    BlockObjectResponse,
} from '@notionhq/client/build/src/api-endpoints'

export interface PostMeta {
    id: string
    title: string
    slug: string
    date: string | null
    excerpt: string
    likes: number
}

export interface Post extends PostMeta {
    blocks: NotionBlock[]
}

export type WorkType = 'Personal' | 'Inhouse' | 'Freelance' | 'Others'
export interface WorkMeta {
    id: string
    title: string
    /** Where the item opens: its case study page or an external URL. */
    href: string
    type: WorkType
    date: string | null
    dateEnd: string | null
    excerpt: string
    coverImage: string | null
    icon: string
}

/** A work item with a page of its own at `/work/[slug]`. */
export interface CaseStudyMeta extends WorkMeta {
    slug: string
}

export interface CaseStudy extends CaseStudyMeta {
    blocks: NotionBlock[]
}

export interface TilMeta {
    id: string
    title: string
    date: string | null
    likes: number
}

export interface TilEntry extends TilMeta {
    blocks: NotionBlock[]
}

export type NotionBlock = BlockObjectResponse & {
    children?: NotionBlock[]
}

export type { PageObjectResponse, BlockObjectResponse }

export type LikeableType = 'writing' | 'til'

export interface LikeableItem {
    type: LikeableType
    /** Slug for writing, page id for TIL. */
    key: string
}

/**
 * A build-time copy of everything the site renders from Notion. The prebuild
 * asset sync already walks every page and block, so it writes this out and the
 * app reads it instead of crawling Notion a second time — see the note in
 * `snapshot.ts`.
 */
export interface DatabaseSnapshot {
    pages: PageObjectResponse[]
    /** Page id -> that page's block tree, nested children included. */
    blocks: Record<string, NotionBlock[]>
}

export interface ContentSnapshot {
    generatedAt: string
    writing: DatabaseSnapshot
    work: DatabaseSnapshot
    til: DatabaseSnapshot
}

export type SnapshotKey = 'writing' | 'work' | 'til'
