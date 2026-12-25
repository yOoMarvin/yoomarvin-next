import 'server-only'
import { cacheLife, cacheTag } from 'next/cache'
import { siteContent } from './snapshot'
import type { TilEntry } from './types'

export async function getTilEntries(): Promise<TilEntry[]> {
    'use cache'
    cacheLife('max')
    cacheTag('til')

    return siteContent.til
}
