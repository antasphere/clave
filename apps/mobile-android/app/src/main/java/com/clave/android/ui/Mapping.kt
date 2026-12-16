package com.clave.android.ui

import com.clave.core.auth.AuthPhase
import com.clave.core.auth.AuthStatus
import com.clave.core.chat.Conversation
import com.clave.core.chat.DeliveryMark
import com.clave.core.chat.PendingTurn
import com.clave.core.chat.Transcript
import com.clave.core.chat.UnknownSend
import com.clave.core.chat.attachmentKind
import com.clave.core.chat.echoed
import com.clave.core.chat.hasMore
import com.clave.core.chat.isQuestion
import com.clave.core.chat.markerOf
import com.clave.core.chat.phoneSessionState
import com.clave.core.chat.providerLabel
import com.clave.core.chat.describeRequest
import com.clave.core.chat.readingOf
import com.clave.core.chat.transcriptOf
import com.clave.core.chat.workingSince
import com.clave.core.contract.AgentState
import com.clave.core.contract.Attachment
import com.clave.core.contract.FileAttachment
import com.clave.core.contract.GroupAttachment
import com.clave.core.contract.LaunchProfilePreferencesView
import com.clave.core.contract.LaunchProfileView
import com.clave.core.contract.PendingRequest
import com.clave.core.contract.RequestKind
import com.clave.core.contract.SessionAttachment
import com.clave.core.contract.Transport
import com.clave.core.contract.SessionEvent
import com.clave.core.devices.MachineAddress
import com.clave.core.notifications.DeepLink
import com.clave.core.notifications.InitialRoute
import com.clave.core.state.ConversationState
import com.clave.core.state.StoreState
import com.clave.core.state.chatProfilesOf
import com.clave.core.state.conversationKey
import com.clave.core.state.orderProfiles
import com.clave.ui.screens.AccountState
import com.clave.ui.chat.FormDraft
import com.clave.ui.chat.PromptView
import com.clave.ui.screens.AddressRow
import com.clave.ui.screens.ChatComposerState
import com.clave.ui.screens.ChatScreenState
import com.clave.ui.screens.ComposerNoticeView
import com.clave.ui.screens.LaunchScreenState
import com.clave.ui.screens.MachineRow
import com.clave.ui.screens.MachinesScreenState
import com.clave.ui.screens.PendingTurnView
import com.clave.ui.screens.RequestSessionView
import com.clave.ui.screens.RequestsScreenState
import com.clave.ui.screens.UnknownSendView
import com.clave.ui.screens.AccountSwitchView
import com.clave.ui.screens.SessionBusy
import com.clave.ui.screens.SessionTarget
import com.clave.ui.screens.canSwitchAccount
import com.clave.ui.screens.turnUnderway
import com.clave.ui.screens.basename
import com.clave.ui.screens.isChatProfile
import com.clave.ui.screens.toReachability
import com.clave.ui.screens.toStatus
import com.clave.ui.theme.Reachability

/*
 * From the store's and the sign-in's values to the screens' states, as pure functions: no
 * Android type, no clock read, no store touched. The screens draw what these answer and
 * nothing else, so a JVM test of these functions is a test of what the person sees.
 */

/** What one open conversation's composer holds beside the store: the chat's own state. */
data class ChatSessionState(
    /** The field's text. A send takes its text out of the field at once ([pending] holds it). */
    val draft: String = "",
    val attachments: List<Attachment> = emptyList(),
    val sending: Boolean = false,
    /** How many picked files are still being read and uploaded; Send waits for them. */
    val uploads: Int = 0,
    /** The last send's or attachment's sentence: a refusal, a note, a failure. */
    val error: String? = null,
    /** [error] is a failed send's: its text is back in the field and can go again. */
    val errorRetry: Boolean = false,
    /** The last word of information said in [error] (messages handed back to the field): while
     *  [error] is still it, the notice is not a failure's. */
    val infoText: String? = null,
    /** The waiting messages whose take-back is on its way, by id. */
    val takingBack: Set<String> = emptySet(),
    /**
     * The message on its way, or accepted and not said by the conversation yet: the transcript
     * draws it until [echoed], dimmed over "Sending…" only while its write is out. A send that
     * did not land gives its text back to the field and leaves nothing here.
     */
    val pending: PendingTurn? = null,
    /** What the person has filled in on each open form of this conversation, by request id. */
    val forms: Map<String, FormDraft> = emptyMap(),
    /** The send of this conversation whose delivery the phone could not confirm. */
    val unknownSend: UnknownSend? = null,
    /** [unknownSend] is a notice an older build left without its send: its card stands for the draft itself. */
    val unknownOrphan: Boolean = false,
    val deliveryMark: DeliveryMark? = null,
    val expanded: Set<String> = emptySet(),
    /** The session's provider takes pictures; false until the server said so. */
    val imagesSupported: Boolean = false,
    /** The machine's server has the files route; true until an upload says it has none. */
    val filesRoute: Boolean = true,
)

/** The sentence a refused or failed address change shows on the Machines screen: the core's own words. */
fun addressErrorOf(error: Throwable): String = error.message?.takeIf { it.isNotEmpty() } ?: "The address could not be saved."

/** What a paired machine's row says when no address lists it any more. */
const val PAIRED_NOT_LISTED: String = "Paired, not listed by any address"

/**
 * The Machines screen: the account as the sign-in says it (its last failure by its wire
 * word); one row per address in the person's order, joined on its url with how the last
 * listing answered (an address not read yet has no error and no machine); and every machine
 * with whether this phone holds a credential for it, whether it is the main one, the
 * reachability the phone measured (null until the phone has tried, so the address's online
 * flag stands in) and the label of the address that lists it. [addressError] is the
 * sentence of an address change that was refused; the store's error is only its own, since
 * every address says its failure on its row.
 */
fun machinesState(
    store: StoreState,
    auth: AuthStatus,
    paired: Set<String>,
    addresses: List<MachineAddress>,
    signingOut: Boolean,
    now: Long,
    addressError: String? = null,
    adding: Boolean = false,
): MachinesScreenState {
    val listings = store.addresses.associateBy { it.address.url }
    return MachinesScreenState(
        account = AccountState(
            signedIn = auth.account != null,
            name = auth.account?.name,
            email = auth.account?.email,
            signingIn = auth.phase == AuthPhase.SigningIn,
            signingOut = signingOut,
            lastFailure = auth.lastFailure?.wire,
        ),
        machines = store.machines.map { m ->
            val listedBy = m.address?.let { url ->
                (addresses.firstOrNull { it.url == url } ?: listings[url]?.address ?: MachineAddress(url)).label
            } ?: PAIRED_NOT_LISTED.takeIf { m.id in paired && !m.id.startsWith("dev:") }
            MachineRow(
                machine = m,
                paired = m.id in paired,
                main = m.id == store.mainMachineId,
                reachability = store.reachability[m.id]?.toReachability(),
                listedBy = listedBy,
            )
        },
        loading = store.machinesLoading,
        error = store.machinesError,
        now = now,
        addresses = addresses.map { a ->
            val listing = listings[a.url]
            AddressRow(a, listing?.machineIds?.size ?: 0, listing?.error, listing?.fromCache ?: false, listing?.pending ?: false)
        },
        addressError = addressError,
        adding = adding,
    )
}

/** The pending requests of a machine, as its last snapshot listed them; none before one. */
internal fun pendingOf(store: StoreState, machineId: String) = store.requests[machineId]?.snapshot?.pending.orEmpty()

internal fun reachabilityOf(store: StoreState, machineId: String): Reachability =
    store.reachability[machineId]?.toReachability() ?: Reachability.Connecting

/** The machine whose saved profiles the launch form lists: the main one when it is listed, else the target. */
fun launchSourceOf(store: StoreState, machineId: String): String {
    val main = store.mainMachineId
    return if (main != null && store.machines.any { it.id == main }) main else machineId
}

/**
 * Every profile the launch form offers: the chat profiles as the quick composer lists them
 * (the built-ins, each saved profile's chat twin, the saved chats), then the saved terminal
 * profiles by name.
 */
fun launchProfilesOf(prefs: LaunchProfilePreferencesView): List<LaunchProfileView> =
    chatProfilesOf(prefs) + orderProfiles(prefs.customProfiles.filterNot(::isChatProfile))

/**
 * The launch form on [machineId]: the source machine's profiles (launchProfilesOf), chats
 * first; [starting] the profile being started, [refusal] the server's own sentence.
 */
fun launchState(
    store: StoreState,
    machineId: String,
    workspaceId: String,
    starting: String?,
    refusal: String?,
): LaunchScreenState {
    val source = launchSourceOf(store, machineId)
    return LaunchScreenState(
        workspaceName = store.workspaces[machineId]?.firstOrNull { it.id == workspaceId }?.name,
        targetName = store.machines.firstOrNull { it.id == machineId }?.name,
        sourceName = store.machines.firstOrNull { it.id == source }?.name,
        profiles = store.profiles[source]?.let { launchProfilesOf(it) },
        error = store.profilesError[source],
        starting = starting,
        refusal = refusal,
    )
}

/**
 * A pending request as the session's own stream would say it: the chat's reading of a
 * permission (its sentence in the reader's words, its command or change as code) is written
 * for that shape, and the request list carries the same fields under the same names.
 */
private fun asSessionRequest(request: PendingRequest): SessionEvent.PermissionRequest = SessionEvent.PermissionRequest(
    id = request.providerRequestId ?: request.id,
    description = request.description,
    options = request.options.orEmpty(),
    toolName = request.toolName,
    input = request.input,
    detail = request.detail,
    questions = request.questions,
)

/**
 * A listed permission as the chat's docked card draws it, so the place a notification opens
 * says as much as the chat does: the request in the reader's words, its path, its command or
 * change as code, and the host's reading of what it does when [conversation] (the session's,
 * if this phone has it open) heard one. Null for a question or a secret, which have their own
 * forms. [busy]: its answer is on its way.
 */
fun requestPrompt(request: PendingRequest, provider: String, conversation: Conversation?, busy: Boolean): PromptView? {
    if (request.kind == RequestKind.Secret || !request.questions.isNullOrEmpty() || request.options.isNullOrEmpty()) return null
    val asked = asSessionRequest(request)
    if (isQuestion(asked)) return null
    val described = describeRequest(asked, if (provider.isEmpty()) "the agent" else providerLabel(provider))
    // The reading comes on the session's stream: with no conversation it never will, so nothing is promised.
    val reading = conversation?.let { readingOf(asked, it.explained[asked.id], open = true) }
    return PromptView(
        id = request.id,
        title = described.title,
        target = described.target.ifEmpty { null },
        // A request that carries neither a path nor a command still says what it asks in its own words.
        detail = request.detail
            ?: request.description.takeIf { described.code == null && described.target.isEmpty() && it != described.title },
        code = described.code,
        language = described.language,
        level = reading?.level,
        levelLabel = reading?.levelLabel,
        sentence = reading?.sentence,
        mismatch = reading?.mismatch == true,
        note = reading?.note,
        options = request.options.orEmpty().map { it.id to it.label },
        count = 1,
        answering = busy,
    )
}

/**
 * A machine's pending requests; loading until the first answer is in. Each request's session is
 * named (its title and its workspace) so the list says who asks, and each permission carries
 * what the chat's card shows for it. [highlighted] is the request a link named.
 */
fun requestsState(
    store: StoreState,
    machineId: String,
    busy: Set<String>,
    notices: Map<String, String>,
    highlighted: String? = null,
): RequestsScreenState {
    val requests = store.requests[machineId]
    val pending = requests?.snapshot?.pending.orEmpty()
    val sessions = store.sessions[machineId].orEmpty().associateBy { it.id }
    val workspaces = store.workspaces[machineId].orEmpty().associateBy { it.id }
    return RequestsScreenState(
        machineName = store.machines.firstOrNull { it.id == machineId }?.name,
        loading = requests == null || requests.loading,
        unavailable = requests?.unavailable ?: false,
        error = requests?.error,
        pending = pending,
        busy = busy,
        notices = notices,
        sessions = pending.map { it.sessionId }.distinct().mapNotNull { id ->
            val session = sessions[id] ?: return@mapNotNull null
            id to RequestSessionView(
                title = session.title.ifEmpty { basename(session.cwd) },
                workspace = session.workspaceId?.let { workspaces[it]?.name },
                opens = session.transport == Transport.Events,
            )
        }.toMap(),
        prompts = pending.mapNotNull { request ->
            val conversation = store.conversations[conversationKey(machineId, request.sessionId)]?.conversation
            requestPrompt(request, sessions[request.sessionId]?.provider.orEmpty(), conversation, request.id in busy)?.let { request.id to it }
        }.toMap(),
        highlighted = highlighted,
    )
}

/** An attachment as its chip says it: its marker ("[Image #1]") or its kind, then its name. */
fun attachmentChip(a: Attachment): String = when (a) {
    is FileAttachment -> "${markerOf(a) ?: attachmentKind(a).word} ${a.name}"
    is SessionAttachment -> "${markerOf(a) ?: "Session"} ${a.name}"
    is GroupAttachment -> "${markerOf(a) ?: "Group"} ${a.name}"
}

/**
 * Whether a conversation has ended: its process exited (an exit code, which the reducer
 * also records as [AgentState.Ended]) or its stream carried a fatal error (the reducer sets
 * Ended). [AgentState.Done] is not an end: the server reports it when a turn finishes and
 * the desktop reads it as idle, so the composer stays open for the next message.
 */
fun conversationEnded(state: ConversationState): Boolean =
    state.conversation.exitCode != null || state.conversation.state == AgentState.Ended

/**
 * One conversation: the transcript grouped as the desktop groups it, the session's state
 * with the fatal error folded in (the session list's state until the first page is in), the
 * page cursor, the composer, the send whose delivery is unknown (hidden while a send is in
 * flight, which records one of its own), and the requests of this session waiting on the
 * person, labelled by the kind of the first: an approval or an answer. [title] is the route's,
 * used until the session list names the session.
 *
 * The message the chat just sent is drawn until the conversation says it; a failed send's or an
 * attachment's sentence goes above the composer, the conversation's own error (a page that
 * did not load) stays over the transcript. [transcript] is the conversation's, handed in by a
 * caller that keeps it across the recompositions that do not change the conversation.
 */
fun chatState(
    store: StoreState,
    machineId: String,
    sessionId: String,
    chat: ChatSessionState,
    now: Long,
    title: String? = null,
    transcript: Transcript? = null,
    /** The act under way on the session (a close, a resume, a switch), from the view model. */
    busy: SessionBusy? = null,
    /** The accounts the session may move to, once the switch sheet asked for them. */
    accounts: AccountSwitchView? = null,
): ChatScreenState {
    val key = conversationKey(machineId, sessionId)
    val conversationState = store.conversations[key] ?: ConversationState()
    val conversation = conversationState.conversation
    val drawn = transcript ?: transcriptOf(conversation)
    // The phone's message the machine holds in its agent's waiting list shows in the stack alone.
    val pending = chat.pending?.takeUnless { p ->
        echoed(conversation, p) || (p.clientMessageId != null && conversation.waiting.any { it.clientMessageId == p.clientMessageId })
    }
    val cursor = conversationState.cursor
    val session = store.sessions[machineId]?.firstOrNull { it.id == sessionId }
    val serverState = if (cursor.loaded || session == null) conversation.state else session.state
    val waiting = pendingOf(store, machineId).filter { it.sessionId == sessionId }
    val mark = chat.deliveryMark?.takeIf { !chat.sending }
    val shownTitle = session?.let { it.title.ifEmpty { basename(it.cwd) } } ?: title?.takeIf { it.isNotEmpty() } ?: "Chat"
    val machineName = store.machines.firstOrNull { it.id == machineId }?.name
    val provider = session?.provider ?: ""
    val ended = conversationEnded(conversationState)
    return ChatScreenState(
        title = shownTitle,
        machineName = machineName,
        provider = provider,
        blocks = drawn.blocks,
        status = phoneSessionState(serverState, store.fatal[key]).toStatus(),
        reachability = reachabilityOf(store, machineId),
        loaded = cursor.loaded,
        hasOlder = hasMore(cursor),
        loadingOlder = cursor.loading,
        error = conversationState.error,
        ended = ended,
        exitCode = conversation.exitCode,
        working = conversation.state == AgentState.Working,
        composer = ChatComposerState(
            text = chat.draft,
            attachments = chat.attachments.map(::attachmentChip),
            sending = chat.sending,
            uploading = chat.uploads,
            deliveryMark = when (mark?.kind) {
                null -> null
                DeliveryMark.Kind.Unknown -> mark.reason
                DeliveryMark.Kind.Rejected -> "Not delivered: ${mark.reason}"
            },
        ),
        unknownSend = chat.unknownSend?.takeIf { !chat.sending }?.let {
            UnknownSendView(it.text, it.attachments.orEmpty().map(::attachmentChip))
        },
        pendingRequests = waiting.size,
        pendingLabel = waiting.firstOrNull()?.let {
            if (it.kind == RequestKind.Permission) "Waiting for your approval" else "Waiting for your answer"
        },
        expanded = chat.expanded,
        now = now,
        blockKeys = drawn.keys,
        // The id is known once the machine accepted the write: from then on it is no longer being sent.
        pendingTurn = pending?.let {
            PendingTurnView(it.text, it.attachments.map(::attachmentChip), sending = it.clientMessageId == null)
        },
        workingSince = workingSince(conversation, pending),
        // Retry sends the draft again: not while a choice on an unknown delivery is still owed.
        notice = chat.error?.let {
            ComposerNoticeView(it, retry = chat.errorRetry && chat.unknownSend == null && !chat.sending, info = it == chat.infoText)
        },
        forms = chat.forms,
        workspaceName = session?.workspaceId?.let { id -> store.workspaces[machineId]?.firstOrNull { it.id == id }?.name },
        // The actions act on the session as the list holds it; before it is listed, on what the chat knows.
        session = SessionTarget(
            id = sessionId,
            title = shownTitle,
            machineName = machineName,
            switchable = canSwitchAccount(provider),
            working = turnUnderway(if (cursor.loaded || session == null) conversation.state else session.state),
            busy = busy,
        ),
        accounts = accounts,
        // A Resume brings back a chat this phone talks to; a terminal is the Mac's to resume.
        canResume = ended && session?.transport == Transport.Events,
        limit = if (ended) null else limitNotice(store.limits[machineId]?.get(sessionId), provider, now),
        waiting = if (ended) null else waitingStack(conversation, chat.takingBack, provider),
    )
}

/** The route a link opens on a warm app: the screen it names, the back stack kept. */
fun routeFor(link: DeepLink): String = when (link) {
    is DeepLink.Chat -> Routes.chat(link.machineId, link.sessionId, link.title)
    is DeepLink.Requests -> Routes.requests(link.machineId, link.requestId)
    is DeepLink.Workspaces -> Routes.home(link.machineId)
    is DeepLink.Machines -> Routes.MACHINES
}

/**
 * The routes a cold launch opens, root first: Machines, then the Home of the current machine
 * (the core names it Workspaces, the screen it replaced), then the conversation or the
 * requests of a link. A route of a name this app does not know, or missing its machine, is
 * skipped rather than guessed. The app drops Machines under a Home, so back from Home leaves.
 */
fun routesFor(initial: InitialRoute): List<String> = initial.routes.mapNotNull { route ->
    val machineId = route.params["machineId"]
    when (route.name) {
        "Machines" -> Routes.MACHINES
        "Workspaces" -> machineId?.let(Routes::home)
        "Chat" -> {
            val sessionId = route.params["sessionId"]
            if (machineId != null && sessionId != null) Routes.chat(machineId, sessionId, route.params["title"]) else null
        }
        "Requests" -> machineId?.let { Routes.requests(it, route.params["requestId"]) }
        else -> null
    }
}
