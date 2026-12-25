import 'server-only'
import { cacheLife, cacheTag } from 'next/cache'
import { siteContent } from './snapshot'
import type { CaseStudy, CaseStudyMeta, WorkMeta, WorkType } from './types'

/** Every work item the site lists, with where it links. */
export async function getWorkItems(): Promise<WorkMeta[]> {
    'use cache'
    cacheLife('max')
    cacheTag('work')

    return siteContent.work
}

/** The work items that have a page at `/work/[slug]`. */
export async function getCaseStudies(): Promise<CaseStudyMeta[]> {
    'use cache'
    cacheLife('max')
    cacheTag('work')

    return siteContent.caseStudies.map(({ blocks: _blocks, ...meta }) => meta)
}

export async function getWorkItem(slug: string): Promise<CaseStudy | null> {
    'use cache'
    cacheLife('max')
    cacheTag('work', `work:${slug}`)

    // Null only ever means "no such case study" — see the note in writing.ts.
    return siteContent.caseStudies.find((item) => item.slug === slug) ?? null
}

export function groupWorkSections(
    items: WorkMeta[]
): Record<WorkType, WorkMeta[]> {
    const groups: Record<WorkType, WorkMeta[]> = {
        Personal: [],
        Inhouse: [],
        Freelance: [],
        Others: [],
    }
    for (const item of items) groups[item.type].push(item)
    return groups
}
