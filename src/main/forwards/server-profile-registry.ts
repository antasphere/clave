/**
 * The browser profiles of the servers' pages made this run (PRDCT-4500):
 * written by `server-profiles.ts` and read by the view guests' policy
 * (`view-guests.ts`), which lets a guest attach only on a partition it knows
 * and applies the server rules to a guest in one of these sessions, and by
 * the quit (`flush-storage.ts`), which writes their storage to disk. Apart
 * from both so neither imports the other.
 */
import type { Session } from 'electron'

const partitions = new Set<string>()
const sessions = new WeakSet<Session>()
/** The same sessions, listed: the quit flushes each one's storage. A session
 *  of a partition lives as long as the app, so holding it keeps nothing extra. */
const listed = new Map<string, Session>()

export function rememberServerProfile(partition: string, session: Session): void {
  partitions.add(partition)
  sessions.add(session)
  listed.set(partition, session)
}

/** Every server profile's session made this run, never one that was not. */
export const serverProfileSessions = (): Session[] => [...listed.values()]

/** A partition `server-profiles.ts` made this run. */
export const isServerPartition = (partition: string): boolean => partitions.has(partition)

/** The session of a server's profile: its loopback is the server's. */
export const isServerProfile = (session: Session | null | undefined): boolean =>
  !!session && sessions.has(session)
