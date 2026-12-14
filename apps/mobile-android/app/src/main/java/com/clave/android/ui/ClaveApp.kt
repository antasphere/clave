package com.clave.android.ui

import android.Manifest
import android.content.ActivityNotFoundException
import android.content.pm.PackageManager
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.LocalViewModelStoreOwner
import androidx.lifecycle.viewmodel.compose.viewModel as entryViewModel
import androidx.navigation.NavBackStackEntry
import androidx.navigation.NavHostController
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import androidx.navigation.navDeepLink
import com.clave.android.AppServices
import com.clave.android.BuildConfig
import com.clave.android.Development
import com.clave.core.chat.FileLink
import com.clave.core.chat.PickedKind
import com.clave.core.chat.emptyConversation
import com.clave.core.chat.transcriptOf
import com.clave.core.notifications.DeepLink
import com.clave.core.notifications.PENDING_NOTIFICATION_KEY
import com.clave.core.notifications.parseDeepLink
import com.clave.core.state.LAST_MACHINE_KEY
import com.clave.core.state.RestartOutcome
import com.clave.core.state.conversationKey
import com.clave.ui.components.Notice
import com.clave.ui.components.NoticeAction
import com.clave.ui.screens.AppearanceScreen
import com.clave.ui.screens.ChatActions
import com.clave.ui.screens.ChatScreen
import com.clave.ui.screens.LaunchScreen
import com.clave.ui.screens.MachinesScreen
import com.clave.ui.screens.PairingScreen
import com.clave.ui.screens.RequestsScreen
import com.clave.ui.screens.basename
import com.clave.ui.screens.isChatProfile
import com.clave.ui.theme.Clave
import com.clave.ui.theme.ClaveTheme
import com.clave.ui.theme.Metrics
import com.clave.ui.theme.shadow
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.withTimeoutOrNull

/** How long a cold launch waits for the stored login before it opens on what it has. */
private const val RESTORE_WAIT_MS: Long = 5_000

/**
 * How long a launch may take to lay its stack once the login is known (the stores read, the
 * routes navigated, two frames drawn). Past it the app opens on what is laid: the cover and
 * the splash never wait on a read that does not answer or on a window that draws no frame.
 */
private const val LAY_WAIT_MS: Long = 3_000

/** How long the transient notice stays unless dismissed. */
private const val NOTICE_MS: Long = 10_000

/** The camera permission is declared, so the system's camera refuses to run without it. */
private const val CAMERA_REFUSED: String = "Clave may not use the camera. Allow it in the system settings to take a photo."

private fun NavBackStackEntry.arg(name: String): String = arguments?.getString(name).orEmpty()

private fun NavBackStackEntry.optionalArg(name: String): String? = arguments?.getString(name)?.takeIf { it.isNotEmpty() }

private val machineArg = navArgument(Routes.MACHINE_ID) { type = NavType.StringType }

private fun optional(name: String) = navArgument(name) {
    type = NavType.StringType
    nullable = true
    defaultValue = null
}

/** The wall clock, ticking every [periodMs]: the "seen 5 min ago" lines and the pairing's countdown. */
@Composable
internal fun rememberNow(periodMs: Long): Long {
    val now by produceState(System.currentTimeMillis()) {
        while (true) {
            delay(periodMs)
            value = System.currentTimeMillis()
        }
    }
    return now
}

/**
 * The app: the theme of the person's appearance, the navigation graph of the screens, and
 * the transient notice above them. Every screen is the design system's, fed by the pure
 * mapping from the store and the sign-in; each route's effects load what it shows. A cold
 * launch opens where the notification inbox says (Machines, the Workspaces of the last
 * machine, the conversation of a link); after it, the inbox and the activity's VIEW intents
 * navigate a warm app, and coming back to the foreground reads the current machine's
 * sessions and requests again. Until the launch's stack is laid a plain cover in the theme's ground is all
 * that is drawn, and [onStarted] then lets the activity take the system's splash away, so
 * Machines, which the graph starts on, is never seen on the way to Home.
 */
@Composable
fun ClaveApp(services: AppServices, launchUrl: String?, viewModel: ClaveViewModel, onStarted: () -> Unit = {}) {
    val appearance by viewModel.appearance.collectAsStateWithLifecycle()
    ClaveTheme(appearance) {
        val nav = rememberNavController()
        val owner by viewModel.owner.collectAsStateWithLifecycle()
        val notice by viewModel.notice.collectAsStateWithLifecycle()
        val links = remember { Channel<DeepLink>(Channel.BUFFERED) }
        var started by remember { mutableStateOf(false) }
        // The launch's routes are laid once per fresh launch. A recreation (a configuration
        // change, a restore after the process died) finds the back stack the nav controller
        // saved, and laying them again would put Home over the open chat.
        var launched by rememberSaveable { mutableStateOf(false) }
        // The machine whose Home a plain cold launch landed on, until that Home has settled its focus.
        var launchHome by remember { mutableStateOf<String?>(null) }
        // Nothing moves while the launch lays its stack: the screens slide once it is on screen.
        val motion = remember { Motion(animate = { started }) }

        LaunchedEffect(Unit) {
            val first = withTimeoutOrNull(RESTORE_WAIT_MS) { services.restoredOwner() } ?: services.owner.value
            try {
                // Bounded, and whatever happens in it the cover and the splash go: a store that
                // does not answer, a route the graph refuses or a window that draws no frame
                // leaves the person on what is laid (Machines at the least), never on a splash.
                withTimeoutOrNull(LAY_WAIT_MS) {
                    if (first != null && !launched) {
                        val last = first.kv.get(LAST_MACHINE_KEY)
                        val notified = first.kv.get(PENDING_NOTIFICATION_KEY) != null
                        val routes = routesFor(first.inbox.initialState(last, launchUrl))
                        launchHome = coldLaunchHome(routes, last, launchUrl, notified)
                        for (route in routes.drop(1)) {
                            // A machine's Home is the root of its stack: back from it leaves the app, not to Machines.
                            nav.navigate(route) { if (route.startsWith("home/")) popUpTo(Routes.MACHINES) { inclusive = true } }
                        }
                    } else if (first != null) {
                        // Restored: only a notification's link left pending meanwhile opens, over the restored stack
                        // as a warm link does (with no link, the launch state is Machines alone, already beneath).
                        routesFor(first.inbox.initialState(null, null)).drop(1).lastOrNull()?.let { route ->
                            nav.navigate(route) { launchSingleTop = true }
                        }
                    }
                    // The laid stack is composed and has settled before the cover and the splash go.
                    repeat(2) { withFrameNanos { } }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                services.log.event("launch.lay_failed", mapOf("error" to e::class.simpleName))
            }
            launched = true
            started = true
            onStarted()
        }
        LaunchedEffect(owner, started) {
            if (started) owner?.inbox?.ready { link -> links.trySend(link) }
        }
        LaunchedEffect(Unit) {
            for (link in links) open(nav, viewModel, link)
        }
        LaunchedEffect(Unit) {
            viewModel.incomingUrls.collect { url -> parseDeepLink(url)?.let { open(nav, viewModel, it) } }
        }
        DisposableEffect(Unit) {
            val off = services.foreground.onForegroundChange { foreground ->
                if (foreground) nav.currentBackStackEntry?.optionalArg(Routes.MACHINE_ID)?.let(viewModel::refreshMachine)
            }
            onDispose { off() }
        }

        // The ground under two screens in motion is the theme's, never the window's dark one.
        Box(Modifier.fillMaxSize().background(Clave.colors.theme.surface0)) {
            NavHost(
                navController = nav,
                startDestination = Routes.MACHINES,
                enterTransition = motion.enter,
                exitTransition = motion.exit,
                popEnterTransition = motion.popEnter,
                popExitTransition = motion.popExit,
                predictivePopEnterTransition = motion.predictivePopEnter,
                predictivePopExitTransition = motion.predictivePopExit,
            ) {
                composable(Routes.MACHINES, deepLinks = listOf(navDeepLink { uriPattern = Routes.LINK_MACHINES })) {
                    MachinesRoute(nav, viewModel)
                }
                composable(Routes.PAIRING, arguments = listOf(machineArg)) { entry ->
                    PairingRoute(nav, viewModel, entry.arg(Routes.MACHINE_ID))
                }
                composable(
                    Routes.HOME,
                    arguments = listOf(machineArg),
                    deepLinks = listOf(navDeepLink { uriPattern = Routes.LINK_WORKSPACES }),
                ) { entry ->
                    val machineId = entry.arg(Routes.MACHINE_ID)
                    HomeRoute(nav, viewModel, machineId, coldLaunch = launchHome == machineId, onLaunchSettled = { launchHome = null })
                }
                composable(
                    Routes.SESSIONS,
                    arguments = listOf(machineArg, optional(Routes.WORKSPACE_ID)),
                ) { entry -> SessionsRoute(nav, viewModel, entry.arg(Routes.MACHINE_ID), entry.optionalArg(Routes.WORKSPACE_ID)) }
                composable(Routes.SETTINGS, arguments = listOf(machineArg)) { entry ->
                    SettingsRoute(nav, viewModel, entry.arg(Routes.MACHINE_ID))
                }
                composable(Routes.ACCOUNTS, arguments = listOf(machineArg)) { entry ->
                    AccountsRoute(nav, viewModel, entry.arg(Routes.MACHINE_ID))
                }
                composable(
                    Routes.LAUNCH,
                    arguments = listOf(machineArg, navArgument(Routes.WORKSPACE_ID) { type = NavType.StringType }),
                ) { entry -> LaunchRoute(nav, viewModel, entry.arg(Routes.MACHINE_ID), entry.arg(Routes.WORKSPACE_ID)) }
                composable(
                    Routes.CHAT,
                    arguments = listOf(
                        machineArg,
                        navArgument(Routes.SESSION_ID) { type = NavType.StringType },
                        optional(Routes.TITLE),
                        optional(Routes.MESSAGE),
                    ),
                    deepLinks = listOf(navDeepLink { uriPattern = Routes.LINK_CHAT }),
                ) { entry ->
                    ChatRoute(
                        nav,
                        services,
                        viewModel,
                        entry.arg(Routes.MACHINE_ID),
                        entry.arg(Routes.SESSION_ID),
                        entry.optionalArg(Routes.TITLE),
                        entry.optionalArg(Routes.MESSAGE),
                    )
                }
                composable(
                    Routes.REQUESTS,
                    arguments = listOf(machineArg, optional(Routes.REQUEST_ID)),
                    deepLinks = listOf(
                        navDeepLink { uriPattern = Routes.LINK_REQUESTS },
                        navDeepLink { uriPattern = Routes.LINK_REQUEST },
                    ),
                ) { entry -> RequestsRoute(nav, viewModel, entry.arg(Routes.MACHINE_ID)) }
                composable(
                    Routes.SUBAGENT,
                    arguments = listOf(
                        machineArg,
                        navArgument(Routes.SESSION_ID) { type = NavType.StringType },
                        navArgument(Routes.AGENT_ID) { type = NavType.StringType },
                    ),
                ) { entry ->
                    SubagentRoute(nav, viewModel, entry.arg(Routes.MACHINE_ID), entry.arg(Routes.SESSION_ID), entry.arg(Routes.AGENT_ID))
                }
                composable(
                    Routes.FILE,
                    arguments = listOf(
                        machineArg,
                        navArgument(Routes.SESSION_ID) { type = NavType.StringType },
                        optional(Routes.ROOT),
                        optional(Routes.PATH),
                        optional(Routes.SHOWN),
                        optional(Routes.LINE),
                    ),
                ) { entry ->
                    val path = entry.arg(Routes.PATH)
                    val link = FileLink(entry.arg(Routes.ROOT), path, entry.optionalArg(Routes.SHOWN) ?: path, entry.optionalArg(Routes.LINE)?.toIntOrNull())
                    FileRoute(nav, viewModel, entry.arg(Routes.MACHINE_ID), entry.arg(Routes.SESSION_ID), link)
                }
                composable(Routes.APPEARANCE) {
                    val current by viewModel.appearance.collectAsStateWithLifecycle()
                    AppearanceScreen(appearance = current, onAppearance = viewModel::setAppearance, onBack = { nav.popBackStack() })
                }
                Development.routes(this, services, viewModel, nav)
            }
            if (!started) LaunchCover()
            val text = notice
            if (text != null) {
                LaunchedEffect(text) {
                    delay(NOTICE_MS)
                    viewModel.dismissNotice(text)
                }
                // Under the pane header, floating over the content: the bottom of a screen is its composer's.
                val shape = RoundedCornerShape(Metrics.radiusLg)
                Notice(
                    text,
                    action = NoticeAction("Dismiss") { viewModel.dismissNotice(text) },
                    modifier = Modifier
                        .align(Alignment.TopCenter)
                        .windowInsetsPadding(WindowInsets.safeDrawing)
                        .padding(horizontal = Metrics.gutter)
                        .padding(top = Metrics.paneHeaderHeight + Metrics.space(2))
                        .shadow(Clave.shadows.overlay, shape)
                        .border(Metrics.hairline, Clave.colors.theme.border, shape),
                )
            }
        }
    }
}

/** The test tag of the cover a launch draws until its stack is laid. */
const val LAUNCH_COVER: String = "launch-cover"

/** The theme's ground over the whole window, taking every touch: what is beneath is not the launch's screen yet. */
@Composable
private fun LaunchCover() {
    Box(
        Modifier
            .fillMaxSize()
            .background(Clave.colors.theme.surface0)
            .pointerInput(Unit) { detectTapGestures { } }
            .testTag(LAUNCH_COVER),
    )
}

/** A link on a warm app: its screen over the current stack; a Machines link goes back to Machines with its reason. */
private fun open(nav: NavHostController, viewModel: ClaveViewModel, link: DeepLink) {
    if (link is DeepLink.Machines) {
        if (!nav.popBackStack(Routes.MACHINES, inclusive = false)) openRoot(nav, Routes.MACHINES)
        viewModel.showNotice(link.reason)
        return
    }
    nav.navigate(routeFor(link)) { launchSingleTop = true }
}

/** [route] as the only screen of the stack: a machine's Home, or Machines after a sign-out. */
internal fun openRoot(nav: NavHostController, route: String) {
    nav.navigate(route) {
        popUpTo(nav.graph.id) { inclusive = true }
        launchSingleTop = true
    }
}

@Composable
private fun MachinesRoute(nav: NavHostController, viewModel: ClaveViewModel) {
    val store by viewModel.store.collectAsStateWithLifecycle()
    val auth by viewModel.auth.collectAsStateWithLifecycle()
    val paired by viewModel.paired.collectAsStateWithLifecycle()
    val addresses by viewModel.addresses.collectAsStateWithLifecycle()
    val addressError by viewModel.addressError.collectAsStateWithLifecycle()
    val adding by viewModel.addingAddress.collectAsStateWithLifecycle()
    val signingOut by viewModel.signingOut.collectAsStateWithLifecycle()
    val now = rememberNow(30_000)
    var shown by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        if (!shown) viewModel.loadMachines()
        shown = true
    }
    val card = Development.machinesCard
    MachinesScreen(
        state = machinesState(store, auth, paired, addresses, signingOut, now, addressError, adding).copy(development = BuildConfig.DEVELOPMENT),
        onSignIn = viewModel::signIn,
        onSignOut = viewModel::signOut,
        onAddAddress = viewModel::addAddress,
        onRenameAddress = { address, name -> viewModel.renameAddress(address.url, name) },
        onRemoveAddress = { viewModel.removeAddress(it.url) },
        onRefresh = viewModel::loadMachines,
        onOpen = { openRoot(nav, Routes.home(it.id)) },
        onPair = { nav.navigate(Routes.pairing(it.id)) },
        onMakeMain = { viewModel.setMainMachine(it.id) },
        // A development build's server goes with its entry; any other machine stays listed and
        // loses its pairing.
        onForget = { machine ->
            if (BuildConfig.DEVELOPMENT && machine.id.startsWith("dev:")) {
                viewModel.removeDeveloperMachine(machine.id)
            } else {
                viewModel.forgetMachine(machine)
            }
        },
        onAppearance = { nav.navigate(Routes.APPEARANCE) },
        developer = card?.let { { it { nav.navigate(Routes.DEVELOPER) } } },
    )
}

@Composable
private fun PairingRoute(nav: NavHostController, viewModel: ClaveViewModel, machineId: String) {
    val store by viewModel.store.collectAsStateWithLifecycle()
    val pairing by viewModel.pairing.collectAsStateWithLifecycle()
    val now = rememberNow(1_000)
    val machine = store.machines.firstOrNull { it.id == machineId }
    LaunchedEffect(machineId) {
        viewModel.resetPairing()
        viewModel.pair(machine)
    }
    DisposableEffect(machineId) { onDispose { viewModel.cancelPairing() } }
    PairingScreen(
        machineName = machine?.name ?: "this machine",
        state = pairing,
        now = now,
        // Cancel is a way out: the pairing stops (leaving the screen does it) and the person is back on Machines.
        onCancel = { nav.popBackStack() },
        onRetry = { viewModel.pair(store.machines.firstOrNull { it.id == machineId }) },
        onDone = { openRoot(nav, Routes.home(machineId)) },
        onBack = { nav.popBackStack() },
    )
}

@Composable
private fun LaunchRoute(nav: NavHostController, viewModel: ClaveViewModel, machineId: String, workspaceId: String) {
    val store by viewModel.store.collectAsStateWithLifecycle()
    val owner by viewModel.owner.collectAsStateWithLifecycle()
    val starting by viewModel.starting.collectAsStateWithLifecycle()
    val refusals by viewModel.refusals.collectAsStateWithLifecycle()
    val source = launchSourceOf(store, machineId)
    LaunchedEffect(machineId, workspaceId, source, owner) {
        viewModel.loadProfiles(source)
        if (viewModel.store.value.workspaces[machineId] == null) viewModel.loadWorkspaces(machineId)
    }
    LaunchScreen(
        state = launchState(store, machineId, workspaceId, starting[machineId], refusals[machineId]),
        onStart = { profile ->
            val workspace = store.workspaces[machineId]?.firstOrNull { it.id == workspaceId }
            if (workspace != null) {
                viewModel.startSession(machineId, workspace, profile) { info ->
                    if (isChatProfile(profile)) {
                        nav.navigate(Routes.chat(machineId, info.id, info.folderName)) { popUpTo(Routes.LAUNCH) { inclusive = true } }
                    } else {
                        // A terminal opens nothing on the phone: say that it started, and where.
                        viewModel.showNotice(startedNotice(profile.name, store.machines.firstOrNull { it.id == machineId }?.name))
                        nav.popBackStack()
                    }
                }
            }
        },
        onBack = { nav.popBackStack() },
    )
}

/** How long the request a link named stays ringed once it is listed. */
private const val REQUEST_HIGHLIGHT_MS: Long = 4_000

/**
 * The route's own back stack entry. Navigation hands a destination's content its entry as the
 * view model store owner, which is how a route reads an argument its caller does not pass and
 * keeps a holder for as long as its place in the stack lives.
 */
@Composable
private fun routeEntry(): NavBackStackEntry? = LocalViewModelStoreOwner.current as? NavBackStackEntry

@Composable
private fun RequestsRoute(nav: NavHostController, viewModel: ClaveViewModel, machineId: String) {
    val store by viewModel.store.collectAsStateWithLifecycle()
    val owner by viewModel.owner.collectAsStateWithLifecycle()
    val busy by viewModel.busy.collectAsStateWithLifecycle()
    val notices by viewModel.requestNotices.collectAsStateWithLifecycle()
    // The request a notification's link named: brought into view and ringed for a moment.
    val linked = routeEntry()?.optionalArg(Routes.REQUEST_ID)
    var highlighted by rememberSaveable { mutableStateOf(linked) }
    // A second link onto the open list names another request: that one is ringed, once.
    var ringedFor by rememberSaveable { mutableStateOf(linked) }
    if (linked != ringedFor) {
        ringedFor = linked
        highlighted = linked
    }
    val listed = highlighted != null && pendingOf(store, machineId).any { it.id == highlighted }
    LaunchedEffect(highlighted, listed) {
        if (listed) {
            delay(REQUEST_HIGHLIGHT_MS)
            highlighted = null
        }
    }
    LaunchedEffect(machineId, owner) {
        viewModel.loadRequests(machineId)
        // The list names each request's session and its workspace.
        if (viewModel.store.value.sessions[machineId] == null) viewModel.loadSessions(machineId)
        if (viewModel.store.value.workspaces[machineId] == null) viewModel.loadWorkspaces(machineId)
    }
    RequestsScreen(
        state = requestsState(store, machineId, busy[machineId].orEmpty(), notices[machineId].orEmpty(), highlighted),
        onResolve = { requestId, response -> viewModel.resolveRequest(machineId, requestId, response) },
        onRefresh = { viewModel.loadRequests(machineId) },
        onBack = { nav.popBackStack() },
        onOpenChat = { sessionId ->
            // Come from that very chat: back is the way in, not a second copy of it over the list.
            val under = nav.previousBackStackEntry
            val cameFromIt = under?.destination?.route == Routes.CHAT &&
                under.arg(Routes.MACHINE_ID) == machineId && under.arg(Routes.SESSION_ID) == sessionId
            if (cameFromIt) {
                nav.popBackStack()
            } else {
                val title = store.sessions[machineId]?.firstOrNull { it.id == sessionId }?.title
                nav.navigate(Routes.chat(machineId, sessionId, title)) { launchSingleTop = true }
            }
        },
    )
}

@Composable
private fun ChatRoute(
    nav: NavHostController,
    services: AppServices,
    viewModel: ClaveViewModel,
    machineId: String,
    sessionId: String,
    title: String?,
    message: String? = null,
) {
    val context = LocalContext.current
    val store by viewModel.store.collectAsStateWithLifecycle()
    val owner by viewModel.owner.collectAsStateWithLifecycle()
    // The session belongs to the chat's place in the back stack, not to this composition: the
    // requests opened over the chat leave it as it is, and it closes when the chat is left.
    val holder: ChatHolder = entryViewModel()
    val chat = remember(holder, owner, machineId, sessionId) { holder.session(owner) { viewModel.chat(machineId, sessionId) } }
    val chatFlow = remember(chat) { chat?.state ?: MutableStateFlow(ChatSessionState()) }
    val chatState by chatFlow.collectAsStateWithLifecycle()
    val controlsFlow = remember(chat) { chat?.controls ?: MutableStateFlow(ChatControlsState()) }
    val controls by controlsFlow.collectAsStateWithLifecycle()
    val ops by viewModel.sessionOps.collectAsStateWithLifecycle()
    val shells by viewModel.shell.collectAsStateWithLifecycle()
    val entry = routeEntry()
    val now = rememberNow(30_000)
    // Back on screen: a subscription another screen's retry let go is taken again.
    LaunchedEffect(chat) { chat?.ensureSubscribed() }
    SendOnce(chat, message)
    LaunchedEffect(machineId, owner) {
        if (viewModel.store.value.sessions[machineId] == null) viewModel.loadSessions(machineId)
        // An ended session offers a new chat in its workspace, by its name.
        if (viewModel.store.value.workspaces[machineId] == null) viewModel.loadWorkspaces(machineId)
    }

    val photos = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(maxItems = 10)) { uris ->
        for (uri in uris) {
            val video = context.contentResolver.getType(uri)?.startsWith("video/") == true
            chat?.attach(uri, if (video) PickedKind.Video else PickedKind.Image)
        }
    }
    var cameraTarget by rememberSaveable { mutableStateOf<String?>(null) }
    val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { taken ->
        val target = cameraTarget
        cameraTarget = null
        if (taken && target != null) chat?.attach(Uri.parse(target), PickedKind.Image)
    }
    val takePhoto = {
        val target = services.files.cameraTarget()
        cameraTarget = target.toString()
        try {
            camera.launch(target)
        } catch (_: ActivityNotFoundException) {
            cameraTarget = null
            chat?.showError("No camera app is available on this phone.")
        }
    }
    val cameraPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) takePhoto() else chat?.showError(CAMERA_REFUSED)
    }
    val documents = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        for (uri in uris) chat?.attach(uri, null)
    }

    val conversation = store.conversations[conversationKey(machineId, sessionId)]?.conversation ?: emptyConversation
    // Grouped once per change of the conversation, not on every keystroke in the composer.
    val transcript = remember(conversation.entries, conversation.first) { transcriptOf(conversation) }
    val listed = store.sessions[machineId]?.firstOrNull { it.id == sessionId }
    val provider = listed?.provider.orEmpty()
    val screen = chatState(
        store, machineId, sessionId, chatState, now, title, transcript,
        busy = ops[conversationKey(machineId, sessionId)],
        accounts = accountSwitchState(shells[machineId], provider, currentAccountOf(store, machineId, sessionId), now),
    )
    val workspaceId = listed?.workspaceId
    // A restart answered: the session runs again under its id, so the conversation is subscribed
    // afresh; a Resume refused because it runs after all shows it as it runs, the same way.
    val restarted: (RestartOutcome) -> Unit = { outcome -> if (outcome !is RestartOutcome.Failed) chat?.resubscribe() }
    val fileOpener = rememberFileOpener()
    val openFile = openFileRoute(nav, machineId, sessionId)
    ChatScreen(
        state = screen.copy(
            controls = chatControlsView(screen.provider, conversation, controls),
            prompt = promptView(screen.provider, conversation, controls.answering),
            work = workCards(conversation),
            subagentLogs = conversation.subagents.keys,
            slashCommands = slashCommands(chatState.draft, controls.commands),
            answeredHere = controls.answeredHere,
            answering = controls.answering,
            attachmentThumbnails = attachmentThumbnails(chatState.attachments, controls),
        ),
        actions = ChatActions(
            onOpenControls = { chat?.refreshControls() },
            onPickModel = { chat?.pickModel(it) },
            onPickEffort = { chat?.pickEffort(it) },
            onPickMode = { chat?.pickMode(it) },
            onDismissRefusal = { chat?.dismissRefusal() },
            onStopTask = { chat?.stopTask(it) },
            onAnswerForm = { requestId, optionId, answers -> chat?.answerForm(requestId, optionId, answers) },
            onFormChange = { requestId, change -> chat?.changeForm(requestId, change) },
            onDismissNotice = { chat?.dismissError() },
            onRetryConnection = { chat?.retryConnection() },
            onNewChat = workspaceId?.let { id -> { nav.navigate(Routes.launch(machineId, id)) } },
            onCloseSession = {
                viewModel.closeSession(machineId, sessionId) {
                    // Back to where the chat was opened from, which lists it no more; a chat the
                    // person has left meanwhile, or one opened over nothing, is not popped from under them.
                    if (nav.currentBackStackEntry === entry && !nav.popBackStack()) openRoot(nav, Routes.home(machineId))
                }
            },
            onResume = { viewModel.resumeSession(machineId, sessionId, restarted) },
            onOpenAccounts = { viewModel.refreshLimits(machineId) },
            onSwitchAccount = { account, fromLimit -> viewModel.switchAccount(machineId, sessionId, provider, account, fromLimit, restarted) },
            onTakeBack = { chat?.takeBack(it) },
            onOpenSubagent = { agentId -> nav.navigate(Routes.subagent(machineId, sessionId, agentId)) },
        ),
        onBack = { nav.popBackStack() },
        onRequests = { nav.navigate(Routes.requests(machineId)) },
        onLoadOlder = { chat?.loadOlder() },
        onTextChange = { chat?.setDraft(it) },
        onSend = { chat?.send() },
        onStop = { chat?.interrupt() },
        onPickPhotos = { photos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageAndVideo)) },
        onTakePhoto = {
            if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                takePhoto()
            } else {
                cameraPermission.launch(Manifest.permission.CAMERA)
            }
        },
        onPickDocuments = { documents.launch(arrayOf("*/*")) },
        onRemoveAttachment = { chat?.removeAttachment(it) },
        onAnswer = { requestId, optionId, answers -> chat?.answer(requestId, optionId, answers) },
        onToggle = { chat?.toggle(it) },
        onResend = { chat?.resend() },
        onDiscard = { chat?.discard() },
        // A file the agent names opens on the file screen, a relative path read from the session's
        // working folder; a file outside that folder asks first (FileOpener).
        onLink = { url ->
            openLink(context, url, viewModel::showNotice, folder = listed?.cwd, openFile = { fileOpener.tap(it, openFile) })
        },
    )
    FileAskSheet(fileOpener, store.machines.firstOrNull { it.id == machineId }?.name, openFile)
}
