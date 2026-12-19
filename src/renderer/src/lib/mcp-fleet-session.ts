import { BUILT_IN_LAUNCH_PROFILES } from '../../../shared/agent-launch'
import {
  chatDefaultFor,
  openStyleField,
  resolveProfileRef,
  resolveSpawnModes,
  type OpenSessionMode
} from '../../../shared/open-session-modes'
import { startRefusalText } from './start-refusal'
import type { PiThinkingLevel } from '../../../shared/agent-launch'
import { afterSpawn, withWarnings } from '../../../shared/open-after-spawn'
import { useSessionStore } from '../store/session-store'
import { useFleetStore } from '../store/fleet-store'
import { describeServerState } from './server-connection-text'
import { ownerOf } from './fleet-identity'
import { useProviderConnectionsStore } from '../store/provider-connections-store'
import { HARNESS_BY_ID } from '../../../shared/harness'
import { accountArgumentRefusal } from '../../../shared/launch-options'
import type { ProviderConnectionView } from '@clave/contract/settings/connections'
import {
  providerConnectionSpawnFields,
  resolveProviderConnection
} from '../../../shared/provider-connection-pick'
import { antigravitySettingField } from './antigravity-setting-field'
import { launchModeFields } from '../../../shared/runtime-choices'

/** The state this window holds of a server, in the words its Servers page
 *  uses (PRDCT-4165): a tool that cannot reach a server says the same thing
 *  the person reads in Settings, the reason included, instead of a transport
 *  error. A server still connecting is let through: the fleet client waits
 *  for its welcome, as it always did. The fleet client's own refusal stays
 *  the last line of defence. */
export function assertServerConnected(serverId: string): void {
  const fleet = useFleetStore.getState()
  const connection = fleet.connections.find((c) => c.id === serverId)
  // A server this window has no saved connection for is left to the fleet
  // client's own refusal: the target was resolved from the saved list already.
  if (!connection) return
  const status = fleet.statuses[serverId]
  const { error } = describeServerState(status, connection.enabled)
  if (!connection.enabled)
    throw new Error(`${connection.name} is disconnected. Reconnect it in Settings → Servers.`)
  switch (status?.state) {
    case 'offline':
      throw new Error(`${connection.name} is unreachable. ${error ?? ''}`.trim())
    case 'unauthorized':
      throw new Error(`${connection.name} refused its token. ${error ?? ''}`.trim())
    default:
      // connected, or on its way there (connecting, reconnecting, not reported yet)
      return
  }
}

/** A machine's stored connections (lane B's store), read once when the
 *  window holds none of them yet or the entry it holds is still loading: the
 *  one read the window's open (`machineProviderConnection`) and its
 *  `clave_launch_options` make, so the listing suggests the connection
 *  `account: "any"` lands on even before the Connections page was opened. */
export async function readProviderConnections(machine: string): Promise<void> {
  const store = useProviderConnectionsStore.getState()
  const held = store.byMachine[machine]
  if (!held || held.loading) await store.load(machine)
}

/** The stored connection an agent's `account` names on a Pi or OpenCode open
 *  (PRDCT-4496), among that machine's (lane B's store, its list read first
 *  when the window holds none yet, as `withoutGoneConnection` does), by the
 *  one rule every road reads (`resolveProviderConnection`): its id and its
 *  name for the spawn, or the refusal in the sentence the other roads say. */
export async function machineProviderConnection(
  machine: string,
  harness: 'pi' | 'opencode',
  ref: string
): Promise<{ connectionId: string; connectionLabel: string }> {
  await readProviderConnections(machine)
  const entry = useProviderConnectionsStore.getState().byMachine[machine]
  if (!entry || entry.error)
    throw new Error(entry?.error ?? 'The connections could not be read from this machine.')
  const picked = resolveProviderConnection(
    HARNESS_BY_ID[harness],
    entry.connections as readonly ProviderConnectionView[],
    ref
  )
  if (!picked.ok) throw new Error(picked.reason)
  return providerConnectionSpawnFields(picked.connection) as {
    connectionId: string
    connectionLabel: string
  }
}

/** The server owns the executable and subscriptions. Never resolve these
 * against the Mac's profile or account stores for a remote launch. */
export async function openFleetSession(
  serverId: string,
  workspaceId: string | undefined,
  groupId: string | undefined,
  payload: {
    cwd: string
    mode?: OpenSessionMode
    chat?: boolean
    profile?: string
    account?: string
    dangerous?: boolean
    model?: string
    /** The mode a Claude chat asks under short of bypass, or the one an
     *  Antigravity tab opens in (`shared/antigravity-mode.ts`). */
    permissionMode?: string
    /** The effort a Claude or Codex chat starts at (PRDCT-5678: a successor
     *  takes its predecessor's). */
    effort?: string
    allowDangerous?: boolean
    provider?: string
    thinking?: PiThinkingLevel
    command?: string
    autoRun?: boolean
    prompt?: string
    /** The writing style the tab starts with (PRDCT-5166), passed untouched. */
    style?: string
    name?: string
    /** A past conversation of this server to continue (PRDCT-4321). */
    resumeSessionId?: string
    /** The launch profile and the server's own account that conversation ran
     *  on (PRDCT-4321): used when the call names no profile, chat or account
     *  of its own. */
    resumeLaunchProfileId?: string
    resumeAccount?: { id: string; label?: string }
    callerSessionId?: string
    attachToParent?: boolean
  },
  /** A successor's links (PRDCT-5678): nested where the tab it takes over
   *  from sat and answering its opener, both tabs of this server; never the
   *  caller's. */
  successor?: { under?: string | undefined; openedBy?: string | undefined }
): Promise<{ sessionId: string; groupId: string | null; serverId: string; warnings?: string[] }> {
  assertServerConnected(serverId)
  const mode = payload.mode ?? 'claude'
  // A conversation a tab of this server still holds is answered by that tab
  // (PRDCT-4321): a stopped one restarted in place, never a second tab on
  // one conversation. A server with its own History says so itself; an older
  // one lists nothing, and this window's tabs are the only word.
  if (payload.resumeSessionId && mode !== 'terminal') {
    const holder = useSessionStore
      .getState()
      .sessions.find(
        (s) =>
          ownerOf(s.id) === serverId &&
          (s.claudeSessionId === payload.resumeSessionId ||
            s.piSessionId === payload.resumeSessionId)
      )
    if (holder) {
      if (!holder.alive) {
        const result = await window.electronAPI.restartSession(holder.id, { onlyIfStopped: true })
        if ('error' in result) throw new Error(result.error)
        await window.electronAPI.fleetSnapshot(serverId)
      }
      return { sessionId: holder.id, groupId: groupId ?? null, serverId }
    }
  }
  // The writing style, passed untouched: the server's spawn resolves it
  // against that server's styles (PRDCT-5166).
  const styleField = openStyleField(mode, payload.style)
  const { family, ...modes } = resolveSpawnModes(payload)
  const providerHarness = modes.piMode ? 'pi' : modes.opencodeMode ? 'opencode' : null
  if (payload.account && !modes.claudeMode && !modes.codexMode && !providerHarness)
    throw new Error(accountArgumentRefusal(mode))
  // Pi and OpenCode run on one of the server's stored connections when the
  // account names one (PRDCT-4496); with none, on the login inside the harness.
  const connection =
    payload.account && providerHarness
      ? await machineProviderConnection(serverId, providerHarness, payload.account)
      : {}
  const settings = family ? await window.electronAPI.fleetLaunchSettings(serverId) : null
  // The chat the server itself would open: its own global default's chat
  // form. A fleet server holds no per-workspace default the Mac could name
  // (the Mac's launcher keeps its server-workspace overrides in the Mac's own
  // file), so the workspace is not consulted here; an explicit profile still
  // names one of the server's by id.
  const profileRef = resolveProfileRef(
    payload,
    family && settings ? chatDefaultFor(settings.profiles, family, null) : undefined
  )
  const profile =
    profileRef && settings
      ? [...BUILT_IN_LAUNCH_PROFILES, ...settings.profiles.customProfiles].find(
          (p) =>
            p.family === family &&
            (p.id === profileRef || p.name.toLowerCase() === profileRef.toLowerCase())
        )
      : undefined
  if (profileRef && !profile)
    throw new Error(`Unknown ${family} launch profile "${profileRef}" on the server`)
  const accounts = modes.codexMode ? settings?.codexAccounts : settings?.claudeAccounts
  // A Pi or OpenCode account named a stored connection above, not an account.
  const accountRef = providerHarness ? undefined : payload.account
  const account =
    accountRef && accountRef !== 'any'
      ? accounts?.find((a) => a.id === accountRef || a.label === accountRef)
      : undefined
  if (accountRef && accountRef !== 'any' && !account)
    throw new Error(`Unknown account "${payload.account}" on the server`)
  // A resumed conversation of this server (PRDCT-4321) comes back on the
  // profile and the account it ran on, when nothing above chose one.
  const resumedAccount = !account && modes.claudeMode ? payload.resumeAccount : undefined
  // A start the server refuses (an unknown style, a folder that is not
  // there) is the tool's error in the server's own sentence.
  const starting = window.electronAPI.fleetStart(serverId, payload.cwd, {
    ...modes,
    ...(workspaceId ? { workspaceId } : {}),
    // Sending the server's profile also prevents the preload from substituting
    // a Mac profile with the same ID.
    ...(profile
      ? { launchProfileId: profile.id, launchProfile: profile }
      : payload.resumeLaunchProfileId
        ? { launchProfileId: payload.resumeLaunchProfileId }
        : {}),
    ...(account && modes.claudeMode
      ? { claudeProfileId: account.id, claudeProfileLabel: account.label }
      : {}),
    ...(resumedAccount
      ? { claudeProfileId: resumedAccount.id, claudeProfileLabel: resumedAccount.label }
      : {}),
    ...(account && modes.codexMode
      ? { codexAccountId: account.id, codexAccountLabel: account.label }
      : {}),
    ...(modes.piMode ? { piProvider: payload.provider, piThinking: payload.thinking } : {}),
    ...connection,
    // A mode named is a pick; this Mac's setting only a default. A Claude
    // chat's mode and a Claude or Codex chat's effort go as the Mac's own
    // open sends them (PRDCT-5678: a successor of a tab of this server starts
    // on what that tab was running on, its mode and effort included).
    ...launchModeFields({
      claudeMode: modes.claudeMode,
      codexMode: modes.codexMode,
      antigravityMode: modes.antigravityMode,
      vibeMode: modes.vibeMode,
      dangerousMode: modes.dangerousMode,
      permissionMode: payload.permissionMode,
      effort: payload.effort,
      allowDangerous: payload.allowDangerous
    }),
    ...antigravitySettingField(modes.antigravityMode),
    initialCommand: mode === 'terminal' ? payload.command : undefined,
    autoExecute: mode === 'terminal' && !!payload.command && payload.autoRun !== false,
    initialPrompt: mode !== 'terminal' ? payload.prompt : undefined,
    ...styleField,
    ...(mode !== 'terminal' && payload.resumeSessionId
      ? { resumeSessionId: payload.resumeSessionId }
      : {}),
    ...(successor
      ? {
          ...(successor.under ? { spawnedBy: successor.under } : {}),
          ...(successor.openedBy ? { openedBy: successor.openedBy } : {})
        }
      : payload.attachToParent && payload.callerSessionId
        ? { spawnedBy: payload.callerSessionId }
        : {})
  })
  const info = await starting.catch((err: unknown) => {
    throw new Error(startRefusalText(err))
  })
  // The tab exists from here on: every step after it is best effort, said in
  // the answer beside the tab's id, never thrown (PRDCT-4507).
  const warnings: string[] = []
  if (payload.name)
    await afterSpawn(warnings, 'name', () =>
      window.electronAPI.setSessionDisplayName(info.id, payload.name!, true)
    )
  await afterSpawn(warnings, 'records', () => window.electronAPI.fleetSnapshot(serverId))
  const placed = groupId
    ? await afterSpawn(warnings, 'group', () =>
        useSessionStore.getState().moveItems([info.id], groupId, 'inside')
      )
    : false
  await afterSpawn(warnings, 'size', () => window.electronAPI.resizeSession(info.id, 120, 30))
  return withWarnings({ sessionId: info.id, groupId: placed ? groupId! : null, serverId }, warnings)
}
