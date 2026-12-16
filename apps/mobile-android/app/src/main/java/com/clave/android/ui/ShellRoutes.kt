package com.clave.android.ui

import android.content.ActivityNotFoundException
import android.content.Intent
import android.provider.Settings
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.platform.LocalContext
import androidx.core.app.NotificationManagerCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavHostController
import com.clave.android.BuildConfig
import com.clave.android.Development
import com.clave.core.state.MachineShell
import com.clave.core.state.ShellPrefs
import com.clave.core.state.StoreState
import com.clave.ui.screens.AccountsScreen
import com.clave.ui.screens.HomeScreen
import com.clave.ui.screens.MAC_ONLY_NOTICE
import com.clave.ui.screens.QuickComposerActions
import com.clave.ui.screens.SessionActionsHost
import com.clave.ui.screens.SessionsScreen
import com.clave.ui.screens.SettingsScreen
import com.clave.ui.screens.basename
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull

/** The chat a new session opens on, the composer's text sent in it once. */
private fun openNewChat(nav: NavHostController, machineId: String, sessionId: String, folderName: String, text: String) {
    nav.navigate(Routes.chat(machineId, sessionId, folderName, message = text)) { launchSingleTop = true }
}

/** How long a cold launch waits for Home's lists before it gives up raising the keyboard: late, it would land under a finger. */
private const val FOCUS_WAIT_MS: Long = 2_000

/**
 * The machine's landing screen: connects, remembers it as the one a cold launch opens on,
 * and reads what Home shows (workspaces, sessions, requests, profiles, the shell's reads).
 * Send starts a chat and opens it with the text, which the chat sends once (ChatRoute).
 * [coldLaunch] says this Home is where a plain cold launch landed: its composer takes the
 * focus once the lists are in and nothing waits for the person, and [onLaunchSettled] says
 * the question is closed, whichever way, so no later visit of Home asks it again.
 */
@Composable
internal fun HomeRoute(
    nav: NavHostController,
    viewModel: ClaveViewModel,
    machineId: String,
    coldLaunch: Boolean = false,
    onLaunchSettled: () -> Unit = {},
) {
    val store by viewModel.store.collectAsStateWithLifecycle()
    val owner by viewModel.owner.collectAsStateWithLifecycle()
    val shell by viewModel.shell.collectAsStateWithLifecycle()
    val prefs by viewModel.prefs.collectAsStateWithLifecycle()
    val drafts by viewModel.composer.collectAsStateWithLifecycle()
    val paired by viewModel.paired.collectAsStateWithLifecycle()
    val starting by viewModel.starting.collectAsStateWithLifecycle()
    val refusals by viewModel.refusals.collectAsStateWithLifecycle()
    val refreshing by viewModel.refreshing.collectAsStateWithLifecycle()
    val lastReachable by viewModel.lastReachable.collectAsStateWithLifecycle()
    val now = rememberNow(30_000)
    val source = launchSourceOf(store, machineId)
    LaunchedEffect(machineId, owner) {
        viewModel.openMachine(machineId)
        viewModel.loadPrefs(machineId)
        viewModel.loadWorkspaces(machineId)
        viewModel.loadSessions(machineId)
        viewModel.loadRequests(machineId)
        viewModel.loadShell(machineId)
    }
    LaunchedEffect(source, owner) { viewModel.loadProfiles(source) }
    val draft = drafts[machineId] ?: ComposerDraft()
    val pick = composerPick(store, machineId, draft, prefs[machineId] ?: ShellPrefs())
    var autoFocus by rememberSaveable { mutableStateOf(false) }
    val state = homeState(
        store, shell[machineId], machineId, paired, draft, prefs[machineId] ?: ShellPrefs(),
        starting[machineId], refusals[machineId], now, autoFocus = autoFocus,
        refreshing = machineId in refreshing, lastReachable = lastReachable[machineId],
    )
    if (coldLaunch) {
        // The sessions and the requests have both answered: what waits for the person is known.
        val loaded = store.sessions[machineId] != null && store.requests[machineId]?.let { !it.loading } == true
        val settled by rememberUpdatedState(Triple(loaded, state.needsYou.size, state.pendingRequests))
        LaunchedEffect(machineId) {
            val known = withTimeoutOrNull(FOCUS_WAIT_MS) { snapshotFlow { settled }.first { it.first } }
            autoFocus = known != null && focusComposerOnLaunch(coldLaunch = true, loaded = true, needsYou = known.second, pendingRequests = known.third)
            onLaunchSettled()
        }
        // Left before the lists were in: coming back is a return, which never raises the keyboard.
        DisposableEffect(machineId) { onDispose { onLaunchSettled() } }
    }
    HomeScreen(
        state = state,
        onTextChange = { viewModel.setComposerText(machineId, it) },
        onSend = {
            viewModel.quickStart(machineId) { info, text -> openNewChat(nav, machineId, info.id, info.folderName, text) }
        },
        onPickWorkspace = { viewModel.pickComposerWorkspace(machineId, it) },
        onPickProfile = { viewModel.pickComposerProfile(machineId, it) },
        onMoreOptions = { pick.workspace?.let { nav.navigate(Routes.launch(machineId, it.id)) } },
        onOpenSession = { s -> nav.navigate(Routes.chat(machineId, s.id, s.title.ifEmpty { basename(s.cwd) })) },
        onAllSessions = { nav.navigate(Routes.sessions(machineId)) },
        onRequests = { nav.navigate(Routes.requests(machineId)) },
        onLimits = { nav.navigate(Routes.accounts(machineId)) },
        onSettings = { nav.navigate(Routes.settings(machineId)) },
        onSwitchMachine = { openRoot(nav, Routes.home(it)) },
        onRefresh = { viewModel.pullMachine(machineId) },
        onRetry = { viewModel.retryMachine(machineId) },
        onMacOnly = { viewModel.showNotice(MAC_ONLY_NOTICE) },
        sessionActions = listActions(viewModel, store, shell[machineId], machineId, now),
    )
}

/**
 * The session list, grouped as on the desktop, with the quick composer a tap away. The
 * "New chat" sheet is this route's to open and close: it closes once its send has created
 * the session, so a return from the new chat finds the list, not the sheet.
 */
@Composable
internal fun SessionsRoute(nav: NavHostController, viewModel: ClaveViewModel, machineId: String, workspaceId: String?) {
    val store by viewModel.store.collectAsStateWithLifecycle()
    val owner by viewModel.owner.collectAsStateWithLifecycle()
    val shell by viewModel.shell.collectAsStateWithLifecycle()
    val prefs by viewModel.prefs.collectAsStateWithLifecycle()
    val drafts by viewModel.composer.collectAsStateWithLifecycle()
    val starting by viewModel.starting.collectAsStateWithLifecycle()
    val refusals by viewModel.refusals.collectAsStateWithLifecycle()
    val refreshing by viewModel.refreshing.collectAsStateWithLifecycle()
    val lastReachable by viewModel.lastReachable.collectAsStateWithLifecycle()
    val now = rememberNow(30_000)
    var selected by rememberSaveable { mutableStateOf(workspaceId) }
    var composing by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(machineId, owner) {
        viewModel.loadPrefs(machineId)
        if (viewModel.store.value.workspaces[machineId] == null) viewModel.loadWorkspaces(machineId)
        viewModel.loadSessions(machineId)
        viewModel.loadRequests(machineId)
        viewModel.refreshGroups(machineId)
    }
    // The list's workspace is where its "New chat" starts.
    LaunchedEffect(selected) { selected?.let { viewModel.pickComposerWorkspace(machineId, it) } }
    val machinePrefs = prefs[machineId] ?: ShellPrefs()
    val draft = drafts[machineId] ?: ComposerDraft()
    val pick = composerPick(store, machineId, draft, machinePrefs)
    SessionsScreen(
        state = sessionsState(
            store, shell[machineId], machineId, selected, machinePrefs, now,
            refreshing = machineId in refreshing, lastReachable = lastReachable[machineId],
        ),
        onOpen = { s -> nav.navigate(Routes.chat(machineId, s.id, s.title.ifEmpty { basename(s.cwd) })) },
        onPickWorkspace = { selected = it },
        onToggleGroup = { group, folded -> viewModel.setGroupFolded(machineId, group, folded) },
        onRefresh = { viewModel.pullSessions(machineId) },
        onBack = { nav.popBackStack() },
        composer = composerState(store, machineId, draft, machinePrefs, starting[machineId], refusals[machineId]),
        composerActions = QuickComposerActions(
            onTextChange = { viewModel.setComposerText(machineId, it) },
            onSend = {
                viewModel.quickStart(machineId) { info, text ->
                    composing = false
                    openNewChat(nav, machineId, info.id, info.folderName, text)
                }
            },
            onPickWorkspace = { viewModel.pickComposerWorkspace(machineId, it) },
            onPickProfile = { viewModel.pickComposerProfile(machineId, it) },
            onMoreOptions = { pick.workspace?.let { nav.navigate(Routes.launch(machineId, it.id)) } },
        ),
        composing = composing,
        onComposing = { composing = it },
        onRetry = { viewModel.retryMachine(machineId) },
        onMacOnly = { viewModel.showNotice(MAC_ONLY_NOTICE) },
        sessionActions = listActions(viewModel, store, shell[machineId], machineId, now),
    )
}

/**
 * What a long press on a session's row acts with, on [machineId]: close it, switch its account.
 * The row says the act under way with a spinner; the lists change once the server says so.
 */
@Composable
private fun listActions(viewModel: ClaveViewModel, store: StoreState, shell: MachineShell?, machineId: String, now: Long): SessionActionsHost {
    val ops by viewModel.sessionOps.collectAsStateWithLifecycle()
    return sessionActionsHost(
        store, shell, machineId, ops, now,
        onClose = { s -> viewModel.closeSession(machineId, s.id) },
        onOpenAccounts = { viewModel.refreshLimits(machineId) },
        onSwitch = { s, account -> viewModel.switchAccount(machineId, s.id, s.provider, account, fromLimit = false) },
    )
}

/** Settings of the current machine; Machines and Sign out reach the phone's whole account. */
@Composable
internal fun SettingsRoute(nav: NavHostController, viewModel: ClaveViewModel, machineId: String) {
    val context = LocalContext.current
    val store by viewModel.store.collectAsStateWithLifecycle()
    val owner by viewModel.owner.collectAsStateWithLifecycle()
    val shell by viewModel.shell.collectAsStateWithLifecycle()
    val prefs by viewModel.prefs.collectAsStateWithLifecycle()
    val paired by viewModel.paired.collectAsStateWithLifecycle()
    val auth by viewModel.auth.collectAsStateWithLifecycle()
    val appearance by viewModel.appearance.collectAsStateWithLifecycle()
    val signingOut by viewModel.signingOut.collectAsStateWithLifecycle()
    // Read again on every composition: the person may come back from the system settings.
    val notificationsAllowed = NotificationManagerCompat.from(context).areNotificationsEnabled()
    LaunchedEffect(machineId, owner) {
        viewModel.loadPrefs(machineId)
        viewModel.loadShell(machineId)
    }
    val card = Development.machinesCard
    SettingsScreen(
        state = settingsState(
            store, shell[machineId], machineId, paired, prefs[machineId] ?: ShellPrefs(), auth,
            appearance.label, notificationsAllowed, "${BuildConfig.VERSION_NAME} (${BuildConfig.VERSION_CODE})", signingOut,
        ),
        onMachines = { nav.navigate(Routes.MACHINES) { launchSingleTop = true } },
        onAccounts = { nav.navigate(Routes.accounts(machineId)) },
        onDefaultWorkspace = { viewModel.setDefaultWorkspace(machineId, it) },
        onDefaultProfile = { viewModel.setDefaultProfile(machineId, it) },
        onAppearance = { nav.navigate(Routes.APPEARANCE) },
        onNotificationSettings = {
            val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
            try {
                context.startActivity(intent)
            } catch (_: ActivityNotFoundException) {
                viewModel.showNotice("This phone has no notification settings to open.")
            }
        },
        onSignOut = {
            viewModel.signOut()
            openRoot(nav, Routes.MACHINES)
        },
        onBack = { nav.popBackStack() },
        developer = card?.let { { it { nav.navigate(Routes.DEVELOPER) } } },
    )
}

/** The machine's agent accounts and their limits, read again as the page opens. */
@Composable
internal fun AccountsRoute(nav: NavHostController, viewModel: ClaveViewModel, machineId: String) {
    val store by viewModel.store.collectAsStateWithLifecycle()
    val owner by viewModel.owner.collectAsStateWithLifecycle()
    val shell by viewModel.shell.collectAsStateWithLifecycle()
    val refreshing by viewModel.refreshing.collectAsStateWithLifecycle()
    val now = rememberNow(30_000)
    LaunchedEffect(machineId, owner) { viewModel.refreshLimits(machineId) }
    AccountsScreen(
        state = accountsState(store, shell[machineId], machineId, now).copy(refreshing = machineId in refreshing),
        onRefresh = { viewModel.pullLimits(machineId) },
        onBack = { nav.popBackStack() },
    )
}

/**
 * The quick composer's message, sent once through the chat's own send path as the chat opens:
 * the draft set, then [ChatSession.send], so the delivery, its ledger and its unknown-outcome
 * choice are the chat's, never a second path. Kept as sent across a recreation of the screen
 * (saved with the back stack entry), so a rotation or a return never sends it again.
 */
@Composable
internal fun SendOnce(chat: ChatSession?, message: String?) {
    var sent by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(chat, message) {
        if (chat == null || message.isNullOrBlank() || sent) return@LaunchedEffect
        sent = true
        chat.setDraft(message)
        chat.send()
    }
}
