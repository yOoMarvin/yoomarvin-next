import 'server-only'
import { connectToNotion } from './connection'

/** The app's Notion connection, for likes: pages read the build snapshot. */
export const notion = connectToNotion()
