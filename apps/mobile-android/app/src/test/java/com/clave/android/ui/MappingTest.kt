package com.clave.android.ui

import com.clave.core.auth.AuthFailure
import com.clave.core.auth.AuthPhase
import com.clave.core.auth.AuthStatus
import com.clave.core.auth.StoredAccount
import com.clave.core.chat.Block
import com.clave.core.chat.Conversation
import com.clave.core.chat.DeliveryMark
import com.clave.core.chat.Entry
import com.clave.core.chat.HistoryCursor
import com.clave.core.chat.PendingTurn
import com.clave.core.chat.markOf
import com.clave.core.chat.transcriptOf
import com.clave.core.chat.Reachability as CoreReachability
import com.clave.core.chat.UnknownSend
import com.clave.core.contract.AgentQuestion
import com.clave.core.contract.AgentState
import com.clave.core.contract.FileAttachment
import com.clave.core.contract.FileDelivery
import com.clave.core.contract.IdLabel
import com.clave.core.contract.RiskLevel
import com.clave.core.contract.SessionEvent
import com.clave.core.contract.LaunchProfilePreferencesView
import com.clave.core.contract.LaunchProfileView
import com.clave.core.contract.LauncherFamily
import com.clave.core.contract.MachinePlatform
import com.clave.core.contract.PendingRequest
import com.clave.core.contract.RequestKind
import com.clave.core.contract.RequestSnapshot
import com.clave.core.contract.Session
import com.clave.core.contract.Transport
import com.clave.core.contract.WorkspaceView
import com.clave.core.devices.BuildKind
import com.clave.core.devices.Machine
import com.clave.core.devices.AddressListing
import com.clave.core.devices.MachineAddress
import com.clave.core.devices.normalizeMachineAddress
import com.clave.core.notifications.DeepLink
import com.clave.core.notifications.initialLaunchState
import com.clave.core.notifications.toUri
import com.clave.core.state.ConversationState
import com.clave.core.state.RequestsState
import com.clave.core.state.StoreState
import com.clave.core.state.conversationKey
import com.clave.ui.screens.AddressRow
import com.clave.ui.screens.ComposerNoticeView
import com.clave.ui.screens.PendingTurnView
import com.clave.ui.screens.RequestSessionView
import com.clave.ui.screens.UnknownSendView
import kotlinx.serialization.json.Json
import com.clave.ui.theme.Reachability
import com.clave.ui.theme.SessionStatus
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The mapping from the core's values to the screens' states, built from the core's own types. */
class MappingTest {
    private val now = 1_800_000_000_000L

    private fun machine(id: String, name: String = id, online: Boolean = true, address: String? = null) = Machine(
        id = id,
        name = name,
        platform = MachinePlatform.Macos,
        version = "1.2.3",
        online = online,
        lastSeen = null,
        baseUrl = "https://relay.example/m/$id",
        pushUrl = "wss://relay.example/m/$id/push",
        address = address,
    )

    private fun session(
        id: String,
        state: AgentState = AgentState.Idle,
        transport: Transport = Transport.Events,
        createdAt: Long = 0,
        workspaceId: String? = null,
        title: String = id,
    ) = Session(
        id = id,
        provider = "claude",
        transport = transport,
        cwd = "/Users/me/code/$id",
        windowKey = "w",
        workspaceId = workspaceId,
        state = state,
        createdAt = createdAt,
        adapterId = "claude-chat",
        title = title,
    )

    private val workspaces = listOf(
        WorkspaceView("w1", "Parser", "/Users/me/code/parser", null, 0),
        WorkspaceView("w2", "Site", "/Users/me/code/site", null, 0),
    )

    private val signedOut = AuthStatus(
        phase = AuthPhase.SignedOut,
        account = null,
        clientId = null,
        expiresAt = null,
        renewable = false,
        issuer = "https://account.antasphere.com",
        lastFailure = null,
    )

    private val signedIn = signedOut.copy(phase = AuthPhase.SignedIn, account = StoredAccount("sub", "Ada", "ada@example.com", true))

    private fun request(id: String, sessionId: String, kind: RequestKind) =
        PendingRequest(id = id, sessionId = sessionId, kind = kind, description = "Run tests", createdAt = 0)

    private fun requests(vararg pending: PendingRequest) =
        RequestsState(snapshot = RequestSnapshot(1, pending.toList()), unavailable = false, error = null, loading = false)

    // ── sessions ──

    @Test
    fun sessionsListChatsFirstWithTheFiveStatesAndTheFatalErrorFoldedIn() {
        val store = StoreState(
            machines = listOf(machine("m")),
            workspaces = mapOf("m" to workspaces),
            sessions = mapOf(
                "m" to listOf(
                    session("term", AgentState.Working, Transport.Pty, createdAt = 50, workspaceId = "w1"),
                    session("working", AgentState.Working, createdAt = 10, workspaceId = "w1"),
                    session("blocked", AgentState.Blocked, createdAt = 20, workspaceId = "w1"),
                    session("idle", AgentState.Idle, createdAt = 30, workspaceId = "w1"),
                    session("done", AgentState.Done, createdAt = 40, workspaceId = "w1"),
                    session("broken", AgentState.Working, createdAt = 5, workspaceId = "w1"),
                ),
            ),
            stamps = mapOf("m" to mapOf("term" to "w1", "working" to "w1", "blocked" to "w1", "idle" to "w1", "done" to "w1", "broken" to "w1")),
            fatal = mapOf(conversationKey("m", "broken") to "The adapter crashed."),
        )
        val state = sessionsState(store, null, "m", "w1")
        // Without the desktop's groups every session is in the last section, newest first.
        val rows = state.sections!!.single().rows
        assertEquals(listOf("term", "done", "idle", "blocked", "working", "broken"), rows.map { it.session.id })
        assertEquals(
            listOf(SessionStatus.Working, SessionStatus.Finished, SessionStatus.Idle, SessionStatus.Waiting, SessionStatus.Working, SessionStatus.Error),
            rows.map { it.status },
        )
        assertEquals("Parser", state.workspaceName)
        assertEquals(Reachability.Connecting, state.reachability)
    }

    @Test
    fun anUnstampedSessionIsInEveryWorkspaceAndOneStampedElsewhereIsLeftOut() {
        val store = StoreState(
            workspaces = mapOf("m" to workspaces),
            sessions = mapOf("m" to listOf(session("here", workspaceId = "w1"), session("elsewhere", workspaceId = "w2"), session("unstamped"))),
            stamps = mapOf("m" to mapOf("here" to "w1", "elsewhere" to "w2", "unstamped" to null)),
        )
        fun ids(workspaceId: String?) = sessionsState(store, null, "m", workspaceId).sections!!.flatMap { it.rows }.map { it.session.id }.toSet()
        assertEquals(setOf("here", "unstamped"), ids("w1"))
        assertEquals(setOf("elsewhere", "unstamped"), ids("w2"))
        assertEquals(setOf("here", "elsewhere", "unstamped"), ids(null))
    }

    @Test
    fun sessionsAreNullUntilTheFirstAnswer() {
        assertNull(sessionsState(StoreState(), null, "m", "w1").sections)
    }

    // ── machines ──

    @Test
    fun machineRowsSayPairedMainAndTheMeasuredReachabilityElseNone() {
        val store = StoreState(
            machines = listOf(machine("a"), machine("b", online = false), machine("c")),
            mainMachineId = "b",
            reachability = mapOf("a" to CoreReachability.Reachable, "c" to CoreReachability.Refused),
        )
        val account = StoredAccount("sub", "Ada", "ada@example.com", true)
        val auth = signedOut.copy(phase = AuthPhase.SignedIn, account = account)
        val state = machinesState(store, auth, paired = setOf("a", "b"), addresses = emptyList(), signingOut = false, now = now)
        assertEquals(listOf(true, true, false), state.machines.map { it.paired })
        assertEquals(listOf(false, true, false), state.machines.map { it.main })
        assertEquals(listOf(Reachability.Reachable, null, Reachability.Refused), state.machines.map { it.reachability })
        // Not tried yet: no reachability, so the screen reads the address's flag off the machine.
        assertFalse(state.machines[1].machine.online)
        assertTrue(state.account.signedIn)
        assertEquals("Ada", state.account.name)
    }

    @Test
    fun theAccountSaysSigningInAndItsLastFailureByItsWireWord() {
        val state = machinesState(
            StoreState(),
            signedOut.copy(phase = AuthPhase.SigningIn, lastFailure = AuthFailure.Network),
            emptySet(),
            emptyList(),
            signingOut = false,
            now = now,
        )
        assertFalse(state.account.signedIn)
        assertTrue(state.account.signingIn)
        assertEquals("network", state.account.lastFailure)
    }

    @Test
    fun aRefusedAddressIsTheAddressErrorInTheCoresWordsNeverTheMachinesError() {
        val refused = runCatching { normalizeMachineAddress("http://relay.example", BuildKind.Release) }.exceptionOrNull()!!
        val sentence = addressErrorOf(refused)
        assertEquals("A credential never travels over plain http (relay.example); only https is used.", sentence)
        val store = StoreState(machinesError = "The development server could not be read.")
        val state = machinesState(store, signedOut, emptySet(), emptyList(), false, now, addressError = sentence)
        assertEquals(sentence, state.addressError)
        assertEquals(store.machinesError, state.error)
        assertEquals("The address could not be saved.", addressErrorOf(IllegalStateException()))
    }

    @Test
    fun addressRowsAreJoinedOnTheirUrlInTheListsOrderWithTheirOwnErrors() {
        val relay = MachineAddress("https://relay.example", "Team relay")
        val home = MachineAddress("https://home.example")
        val fresh = MachineAddress("https://fresh.example", "Not read yet")
        val slow = MachineAddress("https://slow.example", "Still asked")
        val store = StoreState(
            machines = listOf(machine("a", address = relay.url), machine("b", online = false, address = home.url)),
            // The listing comes in another order and with the name it had then.
            addresses = listOf(
                AddressListing(home, listOf("b"), error = "The address could not be reached.", fromCache = true),
                AddressListing(relay.copy(name = null), listOf("a"), error = null, fromCache = false),
                AddressListing(slow, emptyList(), error = null, fromCache = false, pending = true),
            ),
        )
        val state = machinesState(store, signedIn, emptySet(), listOf(relay, home, fresh, slow), false, now)
        assertEquals(
            listOf(
                AddressRow(relay, machineCount = 1, error = null, fromCache = false),
                AddressRow(home, machineCount = 1, error = "The address could not be reached.", fromCache = true),
                AddressRow(fresh, machineCount = 0, error = null, fromCache = false),
                // Still asked while the others answered: said as such, never as "0 machines".
                AddressRow(slow, machineCount = 0, error = null, fromCache = false, pending = true),
            ),
            state.addresses,
        )
        // Each machine says the address that lists it by the name the person gave it now.
        assertEquals(listOf("Team relay", "home.example"), state.machines.map { it.listedBy })
        // An address's failure is on its row, never the screen's error.
        assertNull(state.error)
        assertNull(state.addressError)
    }

    @Test
    fun aPairedMachineNoAddressListsSaysSoAndADeveloperMachineSaysNothing() {
        val store = StoreState(
            machines = listOf(
                machine("relay:gone", online = false),
                machine("dev:box"),
                machine("relay:unpaired"),
                machine("relay:removed", address = "https://removed.example"),
            ),
        )
        val state = machinesState(store, signedIn, paired = setOf("relay:gone", "dev:box"), addresses = emptyList(), false, now)
        assertEquals(
            listOf(PAIRED_NOT_LISTED, null, null, "removed.example"),
            state.machines.map { it.listedBy },
        )
        assertEquals("Paired, not listed by any address", PAIRED_NOT_LISTED)
    }

    // ── launch ──

    private fun profile(id: String, name: String) = LaunchProfileView(id, name, LauncherFamily.Claude, listOf("claude"), emptyList())

    private val prefs = LaunchProfilePreferencesView(
        customProfiles = listOf(profile("t-zed", "Zed terminal"), profile("claude-chat", "Claude chat"), profile("t-alpha", "Alpha terminal"), profile("chat:x", "Beta chat")),
        globalDefaults = emptyMap(),
        workspaceOverrides = emptyMap(),
    )

    @Test
    fun launchReadsTheMainMachinesProfilesWhenListedChatsFirst() {
        val store = StoreState(
            machines = listOf(machine("target", "Laptop"), machine("main", "Studio")),
            mainMachineId = "main",
            workspaces = mapOf("target" to workspaces),
            profiles = mapOf("main" to prefs),
        )
        val state = launchState(store, "target", "w1", starting = "claude-chat", refusal = "No such profile.")
        assertEquals("Studio", state.sourceName)
        assertEquals("Laptop", state.targetName)
        assertEquals("Parser", state.workspaceName)
        // The built-in chats, each saved profile's chat twin, the saved chats, then the terminals by name.
        assertEquals(
            listOf("claude-chat", "codex-chat", "chat:claude:t-zed", "chat:claude:t-alpha", "chat:x", "t-alpha", "t-zed"),
            state.profiles!!.map { it.id },
        )
        assertEquals("claude-chat", state.starting)
        assertEquals("No such profile.", state.refusal)
    }

    @Test
    fun launchReadsTheTargetsOwnProfilesWhenTheMainIsNotListed() {
        val store = StoreState(machines = listOf(machine("target")), mainMachineId = "gone", profiles = mapOf("target" to prefs))
        assertEquals("target", launchSourceOf(store, "target"))
        assertEquals(7, launchState(store, "target", "w1", null, null).profiles!!.size)
    }

    // ── requests ──

    @Test
    fun requestsCountTheMachinesPendingAndTheChatLabelsByKind() {
        val store = StoreState(
            machines = listOf(machine("m")),
            requests = mapOf(
                "m" to requests(
                    request("r1", "s1", RequestKind.Permission),
                    request("r2", "s2", RequestKind.Clarification),
                    request("r3", "s2", RequestKind.Secret),
                ),
            ),
        )
        assertEquals(3, pendingOf(store, "m").size)
        val listed = requestsState(store, "m", busy = setOf("r1"), notices = mapOf("r9" to SETTLED_ELSEWHERE))
        assertEquals(listOf("r1", "r2", "r3"), listed.pending.map { it.id })
        assertFalse(listed.loading)
        assertEquals(setOf("r1"), listed.busy)
        assertEquals(SETTLED_ELSEWHERE, listed.notices["r9"])
        val s1 = chatState(store, "m", "s1", ChatSessionState(), now)
        assertEquals(1, s1.pendingRequests)
        assertEquals("Waiting for your approval", s1.pendingLabel)
        val s2 = chatState(store, "m", "s2", ChatSessionState(), now)
        assertEquals(2, s2.pendingRequests)
        assertEquals("Waiting for your answer", s2.pendingLabel)
        assertNull(chatState(store, "m", "s3", ChatSessionState(), now).pendingLabel)
    }

    @Test
    fun requestsLoadUntilTheFirstAnswer() {
        assertTrue(requestsState(StoreState(), "m", emptySet(), emptyMap()).loading)
        assertEquals(0, pendingOf(StoreState(), "m").size)
    }

    // ── chat ──

    private val transcript = Conversation(
        entries = listOf(
            Entry.User("Fix the parser", final = true, at = 1),
            Entry.Assistant("Looking at it.", final = true, at = 2),
            Entry.Tool(id = "t1", name = "Read", complete = true, at = 3),
            Entry.Tool(id = "t2", name = "Edit", complete = false, at = 4),
            Entry.Assistant("   ", final = true, at = 5),
        ),
        state = AgentState.Working,
    )

    private fun chatStore(conversation: Conversation, cursor: HistoryCursor) = StoreState(
        machines = listOf(machine("m", "Studio")),
        sessions = mapOf("m" to listOf(session("s", AgentState.Idle, title = "Parser fix"))),
        conversations = mapOf(conversationKey("m", "s") to ConversationState(conversation, cursor)),
    )

    @Test
    fun chatGroupsTheTranscriptAndReadsTheCursor() {
        val state = chatState(chatStore(transcript, HistoryCursor(before = 42, loaded = true, loading = true)), "m", "s", ChatSessionState(), now)
        assertEquals(3, state.blocks.size)
        assertTrue(state.blocks[0] is Entry.User)
        assertTrue(state.blocks[1] is Entry.Assistant)
        val tools = state.blocks[2] as Block.ToolGroup
        assertEquals(listOf("t1", "t2"), tools.tools.map { it.id })
        assertTrue(state.working)
        assertEquals(SessionStatus.Working, state.status)
        assertFalse(state.ended)
        assertTrue(state.loaded)
        assertTrue(state.hasOlder)
        assertTrue(state.loadingOlder)
        assertEquals("Parser fix", state.title)
        assertEquals("Studio", state.machineName)
    }

    @Test
    fun chatHasNoOlderPageWhenThePastIsAllHere() {
        val state = chatState(chatStore(transcript, HistoryCursor(before = null, loaded = true, loading = false)), "m", "s", ChatSessionState(), now)
        assertFalse(state.hasOlder)
        assertFalse(state.loadingOlder)
    }

    @Test
    fun chatEndsOnAnExitCodeAndNotOnATurnDone() {
        val loaded = HistoryCursor(before = null, loaded = true, loading = false)
        val exited = chatState(chatStore(transcript.copy(state = AgentState.Ended, exitCode = 1), loaded), "m", "s", ChatSessionState(), now)
        assertTrue(exited.ended)
        assertEquals(1, exited.exitCode)
        assertFalse(exited.working)
        assertEquals(SessionStatus.Finished, exited.status)
        val done = chatState(chatStore(transcript.copy(state = AgentState.Done), loaded), "m", "s", ChatSessionState(), now)
        assertFalse(done.ended)
    }

    @Test
    fun chatShowsTheSessionListsStateUntilTheFirstPage() {
        val state = chatState(chatStore(Conversation(), HistoryCursor(null, loaded = false, loading = false)), "m", "s", ChatSessionState(), now)
        assertFalse(state.loaded)
        assertEquals(SessionStatus.Idle, state.status)
        assertEquals("Chat", chatState(StoreState(), "m", "x", ChatSessionState(), now).title)
        assertEquals("From the link", chatState(StoreState(), "m", "x", ChatSessionState(), now, title = "From the link").title)
    }

    @Test
    fun theUnknownSendIsAChoiceShownOnlyWhileNoSendIsInFlight() {
        val send = UnknownSend("m", "s", "m-0123456789abcdef01234567", "Bump the version", at = 1)
        val mark = DeliveryMark(DeliveryMark.Kind.Unknown, send.clientMessageId, "Delivery has not been confirmed.", 1)
        val chat = ChatSessionState(draft = "Bump the version", unknownSend = send, deliveryMark = mark)
        val idle = chatState(StoreState(), "m", "s", chat, now)
        assertEquals("Bump the version", idle.unknownSend?.text)
        // The card is where the message is, with its files: the field holds none of it.
        val doc = FileAttachment(id = "f-1", path = "/tmp/notes.txt", name = "notes.txt", mimeType = "text/plain", size = 3, delivery = FileDelivery.Reference)
        val carried = chatState(StoreState(), "m", "s", ChatSessionState(draft = "and more", unknownSend = send.copy(attachments = listOf(doc))), now)
        assertEquals(UnknownSendView("Bump the version", listOf("File notes.txt")), carried.unknownSend)
        assertEquals("and more", carried.composer.text)
        assertEquals("Delivery has not been confirmed.", idle.composer.deliveryMark)
        assertEquals("Bump the version", idle.composer.text)
        val sending = chatState(StoreState(), "m", "s", chat.copy(sending = true), now)
        assertNull(sending.unknownSend)
        assertNull(sending.composer.deliveryMark)
        assertTrue(sending.composer.sending)
        val rejected = chatState(StoreState(), "m", "s", ChatSessionState(deliveryMark = mark.copy(kind = DeliveryMark.Kind.Rejected, reason = "Too long.")), now)
        assertEquals("Not delivered: Too long.", rejected.composer.deliveryMark)
    }

    @Test
    fun theConversationsErrorStaysOverTheTranscriptAndTheChatsSentenceGoesAboveTheComposer() {
        val store = StoreState(conversations = mapOf(conversationKey("m", "s") to ConversationState(error = "Snapshot failed.")))
        val quiet = chatState(store, "m", "s", ChatSessionState(), now)
        assertEquals("Snapshot failed.", quiet.error)
        assertNull(quiet.notice)
        val attached = chatState(store, "m", "s", ChatSessionState(error = ATTACH_FAILED), now)
        assertEquals("Snapshot failed.", attached.error)
        assertEquals(ComposerNoticeView(ATTACH_FAILED, retry = false), attached.notice)
    }

    @Test
    fun aFailedSendOffersRetryUnlessAChoiceIsStillOwedOrASendIsOut() {
        val failed = ChatSessionState(draft = "Bump the version", error = "The machine did not answer.", errorRetry = true)
        assertEquals(ComposerNoticeView("The machine did not answer.", retry = true), chatState(StoreState(), "m", "s", failed, now).notice)
        assertFalse(chatState(StoreState(), "m", "s", failed.copy(sending = true), now).notice!!.retry)
        val owed = failed.copy(unknownSend = UnknownSend("m", "s", "m-0123456789abcdef01234567", "Bump the version", at = 1))
        assertFalse(chatState(StoreState(), "m", "s", owed, now).notice!!.retry)
    }

    @Test
    fun theMessageOnItsWayIsDrawnUntilTheConversationSaysIt() {
        val loaded = HistoryCursor(before = null, loaded = true, loading = false)
        val before = Conversation(entries = listOf(Entry.User("Fix the parser", final = true, at = 1)))
        val pending = PendingTurn("Also bump the version", startedAt = 9_000, mark = markOf(before))
        val chat = ChatSessionState(sending = true, pending = pending)
        val waiting = chatState(chatStore(before, loaded), "m", "s", chat, now)
        assertEquals(PendingTurnView("Also bump the version", sending = true), waiting.pendingTurn)
        // Accepted by the machine and not said by the conversation yet: still drawn, no longer "being sent".
        val accepted = chatState(chatStore(before, loaded), "m", "s", ChatSessionState(pending = pending.copy(clientMessageId = "m-1")), now)
        assertEquals(PendingTurnView("Also bump the version", sending = false), accepted.pendingTurn)
        assertFalse(accepted.composer.sending)
        // The field is free for the next draft while the message is out.
        assertEquals("", waiting.composer.text)
        assertTrue(waiting.composer.sending)
        assertEquals(9_000L, waiting.workingSince)
        val echoed = before.copy(entries = before.entries + Entry.User("Also bump the version", final = true, at = 9_500))
        val said = chatState(chatStore(echoed, loaded), "m", "s", chat, now)
        assertNull(said.pendingTurn)
        assertEquals(9_500L, said.workingSince)
    }

    @Test
    fun filesBeingUploadedAreCountedForTheComposer() {
        assertEquals(2, chatState(StoreState(), "m", "s", ChatSessionState(uploads = 2), now).composer.uploading)
    }

    @Test
    fun theTranscriptsKeysSurviveAPageOfThePastAndTheHandedInTranscriptIsTheOneDrawn() {
        val loaded = HistoryCursor(before = null, loaded = true, loading = false)
        val recent = Conversation(entries = listOf(Entry.User("three", final = true, at = 3), Entry.User("four", final = true, at = 4)))
        val paged = recent.copy(entries = listOf(Entry.User("one", final = true, at = 1), Entry.User("two", final = true, at = 2)) + recent.entries, first = -2)
        val a = chatState(chatStore(recent, loaded), "m", "s", ChatSessionState(), now)
        val b = chatState(chatStore(paged, loaded), "m", "s", ChatSessionState(), now)
        assertEquals(a.blocks.size, a.blockKeys.size)
        assertEquals(a.blockKeys, b.blockKeys.takeLast(2))
        val handed = transcriptOf(recent)
        assertTrue(chatState(chatStore(paged, loaded), "m", "s", ChatSessionState(), now, transcript = handed).blocks === handed.blocks)
    }

    @Test
    fun anEndedSessionKnowsItsWorkspaceByName() {
        val store = StoreState(
            machines = listOf(machine("m")),
            sessions = mapOf("m" to listOf(session("s", workspaceId = "w2"), session("loose"))),
            workspaces = mapOf("m" to workspaces),
        )
        assertEquals("Site", chatState(store, "m", "s", ChatSessionState(), now).workspaceName)
        assertNull(chatState(store, "m", "loose", ChatSessionState(), now).workspaceName)
    }

    // ── the requests as the chat's card says them ──

    @Test
    fun eachRequestNamesItsSessionAndItsWorkspace() {
        val store = StoreState(
            machines = listOf(machine("m")),
            sessions = mapOf(
                "m" to listOf(session("s1", workspaceId = "w1", title = "Fix the parser"), session("s2", transport = Transport.Pty, title = "")),
            ),
            workspaces = mapOf("m" to workspaces),
            requests = mapOf("m" to requests(request("r1", "s1", RequestKind.Permission), request("r2", "s2", RequestKind.Secret), request("r3", "gone", RequestKind.Secret))),
        )
        val listed = requestsState(store, "m", emptySet(), emptyMap(), highlighted = "r2")
        assertEquals(RequestSessionView("Fix the parser", "Parser", opens = true), listed.sessions["s1"])
        // A session with no title is named by its folder; a terminal is not a chat the phone opens.
        assertEquals(RequestSessionView("s2", null, opens = false), listed.sessions["s2"])
        assertNull(listed.sessions["gone"])
        assertEquals("r2", listed.highlighted)
    }

    @Test
    fun aListedPermissionSaysWhatTheChatsCardSays() {
        val edit = PendingRequest(
            id = "r1", sessionId = "s1", kind = RequestKind.Permission, description = "Edit", createdAt = 0,
            providerRequestId = "p1", toolName = "Edit",
            options = listOf(IdLabel("allow", "Allow"), IdLabel("deny", "Deny")),
            input = Json.parseToJsonElement("""{"file_path":"/repo/Parser.kt","old_string":"a","new_string":"b"}"""),
        )
        val explained = SessionEvent.PermissionExplained(id = "p1", level = RiskLevel.Project, sentence = "Changes one line of Parser.kt.")
        val heard = Conversation(explained = mapOf("p1" to explained))
        val view = requestPrompt(edit, "claude", heard, busy = true)!!
        assertEquals("r1", view.id)
        assertEquals("Allow Claude to edit Parser.kt?", view.title)
        assertEquals("/repo/Parser.kt", view.target)
        assertEquals("- a\n+ b", view.code)
        assertEquals("diff", view.language)
        assertEquals("Changes files of the project", view.levelLabel)
        assertEquals("Changes one line of Parser.kt.", view.sentence)
        assertTrue(view.answering)
        // No conversation on this phone: no reading will come, so none is promised.
        val unread = requestPrompt(edit, "claude", null, busy = false)!!
        assertNull(unread.note)
        assertNull(unread.sentence)
        // A request that carries neither a path nor a command keeps its own words.
        val bare = requestPrompt(edit.copy(toolName = "Bash", input = null, description = "Run ./gradlew test"), "", null, busy = false)!!
        assertEquals("Allow the agent to run a command?", bare.title)
        assertEquals("Run ./gradlew test", bare.detail)
        // A question and a secret have their own forms.
        assertNull(requestPrompt(edit.copy(kind = RequestKind.Secret), "claude", null, busy = false))
        assertNull(requestPrompt(edit.copy(questions = listOf(AgentQuestion(question = "Which?", options = emptyList()))), "claude", null, busy = false))
    }

    // ── routes ──

    @Test
    fun eachLinkOpensItsRoute() {
        assertEquals("chat/dev%3A127.0.0.1%3A47201/s%201?title=Fix%20it", routeFor(DeepLink.Chat("dev:127.0.0.1:47201", "s 1", "Fix it")))
        assertEquals("chat/m/s", routeFor(DeepLink.Chat("m", "s", "")))
        assertEquals("requests/m?requestId=r1", routeFor(DeepLink.Requests("m", "r1")))
        assertEquals("requests/m", routeFor(DeepLink.Requests("m", null)))
        assertEquals("home/m", routeFor(DeepLink.Workspaces("m")))
        assertEquals(Routes.MACHINES, routeFor(DeepLink.Machines("Studio is not paired with this phone.")))
    }

    @Test
    fun aColdLaunchOpensMachinesThenTheLastMachinesHome() {
        assertEquals(listOf("machines"), routesFor(initialLaunchState(null, null)))
        assertEquals(listOf("machines", "home/m"), routesFor(initialLaunchState("m", null)))
    }

    @Test
    fun aChatRouteCarriesTheMessageToSendOnce() {
        assertEquals("chat/m/s?title=clave&message=Fix%20it%20%26%20ship", Routes.chat("m", "s", "clave", "Fix it & ship"))
        assertEquals("chat/m/s?message=hi", Routes.chat("m", "s", null, "hi"))
        assertEquals("sessions/m", Routes.sessions("m"))
        assertEquals("sessions/m?workspaceId=w%201", Routes.sessions("m", "w 1"))
        assertEquals("settings/dev%3A1", Routes.settings("dev:1"))
        assertEquals("accounts/m", Routes.accounts("m"))
    }

    @Test
    fun aChatLinkOpensOverItsMachinesHome() {
        val link = DeepLink.Chat("m2", "s", "Fix it")
        assertEquals(
            listOf("machines", "home/m2", "chat/m2/s?title=Fix%20it"),
            routesFor(initialLaunchState("m", link.toUri())),
        )
        assertEquals(
            listOf("machines", "home/m", "requests/m?requestId=r1"),
            routesFor(initialLaunchState(null, DeepLink.Requests("m", "r1").toUri())),
        )
    }

    /** The launch form on dev: its five built-in chats are chats (listed once, first), the saved
     *  terminal profile comes after them. */
    @Test
    fun devsBuiltInChatsAreNotListedAsTerminals() {
        fun p(id: String, family: LauncherFamily) = LaunchProfileView(id, id, family, listOf(family.wire), emptyList())
        val answered = LaunchProfilePreferencesView(
            listOf(
                p("work", LauncherFamily.Claude),
                p("claude-chat", LauncherFamily.Claude),
                p("codex-chat", LauncherFamily.Codex),
                p("antigravity-chat", LauncherFamily.Antigravity),
                p("opencode-chat", LauncherFamily.OpenCode),
                p("pi-chat", LauncherFamily.Pi),
            ),
            emptyMap(),
            emptyMap(),
        )
        val ids = launchProfilesOf(answered).map { it.id }
        assertEquals(
            listOf("claude-chat", "codex-chat", "chat:claude:work", "antigravity-chat", "opencode-chat", "pi-chat", "work"),
            ids,
        )
    }

    /** dev's group attachment shows as a chip with the group's name, its marker first when it has one. */
    @Test
    fun aGroupAttachmentIsAChipWithItsName() {
        val group = com.clave.core.contract.GroupAttachment(id = "g1", groupId = "grp-1", name = "Review", sessions = emptyList())
        assertEquals("Group Review", attachmentChip(group))
        assertEquals("[Group #1] Review", attachmentChip(group.copy(label = "Group #1")))
    }
}
