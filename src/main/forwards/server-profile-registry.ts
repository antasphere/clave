/**
 * The browser profiles of the servers' pages made this run (PRDCT-4500):
 * written by `server-profiles.ts` and read by the view guests' policy
 * (`view-guests.ts`), which lets a guest attach only on a partition it knows
 * and applies the server rules to a guest in one of these sessions. Apart
 * from both so neither imports the other.
 */
import type { Session } from 'electron'

const partitions = new Set<string>()
const sessions = new WeakSet<Session>()

export function rememberServerProfile(partition: string, session: Session): void {
  partitions.add(partition)
  sessions.add(session)
}

/** A partition `server-profiles.ts` made this run. */
export const isServerPartition = (partition: string): boolean => partitions.has(partition)

/** The session of a server's profile: its loopback is the server's. */
export const isServerProfile = (session: Session | null | undefined): boolean =>
  !!session && sessions.has(session)
