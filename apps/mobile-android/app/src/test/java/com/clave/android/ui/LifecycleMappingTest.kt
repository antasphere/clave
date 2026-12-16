package com.clave.android.ui

import com.clave.core.chat.Conversation
import com.clave.core.chat.HistoryCursor
import com.clave.core.chat.ANONYMOUS_PROVENANCE_HEADER
import com.clave.core.contract.AccountOverride
import com.clave.core.contract.AgentState
import com.clave.core.contract.ClaudeAccountView
import com.clave.core.contract.CodexAccountView
import com.clave.core.contract.FileAttachment
import com.clave.core.contract.FileDelivery
import com.clave.core.contract.LimitScope
import com.clave.core.contract.MachinePlatform
import com.clave.core.contract.ReturnedMessages
import com.clave.core.contract.ReturnedWhy
import com.clave.core.contract.Session
import com.clave.core.contract.Transport
import com.clave.core.contract.UsageRead
import com.clave.core.contract.UsageWindow
import com.clave.core.contract.WaitingMessage
import com.clave.core.contract.WaitingTakes
import com.clave.core.devices.Machine
import com.clave.core.state.ConversationState
import com.clave.core.state.LimitReport
import com.clave.core.state.MachineShell
import com.clave.core.state.ShellRead
import com.clave.core.state.StoreState
import com.clave.core.state.conversationKey
import com.clave.ui.screens.AccountChoice
import com.clave.ui.screens.SessionBusy
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A session's life on the phone's screens (PRDCT-6331), from the store's and the shell's values. */
class LifecycleMappingTest {
    private val now = 1_900_000_000_000L
    private val hour = 3_600_000L
    private val machine = Machine(
        id = "m", name = "Studio Mac", platform = MachinePlatform.Unknown, version = "", online = true,
        lastSeen = null, baseUrl = "http://127.0.0.1:1", pushUrl = "http://127.0.0.1:1/push",
    )

    private fun session(provider: String = "claude", transport: Transport = Transport.Events, state: AgentState = AgentState.Idle) = Session(
        id = "s1", provider = provider, transport = transport, cwd = "/tmp/app", windowKey = "server",
        state = state, createdAt = 1, adapterId = "a", title = "Fix the build",
    )

    private fun store(session: Session, conversation: Conversation = Conversation(), limits: Map<String, LimitReport> = emptyMap(), accounts: Map<String, AccountOverride> = emptyMap()) =
        StoreState(
            machines = listOf(machine),
            sessions = mapOf("m" to listOf(session)),
            conversations = mapOf(conversationKey("m", "s1") to ConversationState(conversation, HistoryCursor(null, loaded = true, loading = false))),
            limits = mapOf("m" to limits),
            accounts = mapOf("m" to accounts),
        )

    @Test
    fun theChatNamesItsSessionForItsActionsAndSaysTheActUnderWay() {
        val working = chatState(store(session(), Conversation(state = AgentState.Working)), "m", "s1", ChatSessionState(), now, busy = SessionBusy.Closing)
        val target = working.session!!
        assertEquals("Fix the build", target.title)
        assertEquals("Studio Mac", target.machineName)
        assertTrue("a Claude chat's account can be switched", target.switchable)
        assertTrue("a switch would stop this turn", target.working)
        assertEquals(SessionBusy.Closing, target.busy)

        val pi = chatState(store(session(provider = "pi")), "m", "s1", ChatSessionState(), now)
        assertFalse("a Pi chat has no accounts to move to", pi.session!!.switchable)
        assertFalse(pi.session!!.working)
    }

    @Test
    fun resumeIsOfferedOnAnEndedChatOnly() {
        val ended = Conversation(state = AgentState.Ended, exitCode = 0)
        assertTrue(chatState(store(session(), ended), "m", "s1", ChatSessionState(), now).canResume)
        assertFalse("a live chat has nothing to resume", chatState(store(session()), "m", "s1", ChatSessionState(), now).canResume)
        assertFalse("a terminal is the Mac's to resume", chatState(store(session(transport = Transport.Pty), ended), "m", "s1", ChatSessionState(), now).canResume)
    }

    @Test
    fun theLimitNoticeSaysWhoHitItWhichCapAndWhenItComesBack() {
        val report = LimitReport(LimitScope.Family("Fable"), now + 2 * hour + 5 * 60_000, "Work")
        val limit = chatState(store(session(), limits = mapOf("s1" to report)), "m", "s1", ChatSessionState(), now).limit!!
        assertEquals("Work hit its limit", limit.title)
        assertEquals("Fable limit · Back in 2 h 05", limit.detail)
        assertTrue(limit.canSwitch)

        val bare = limitNotice(LimitReport(LimitScope.Shared), "claude", now)!!
        assertEquals("This session's account hit its limit", bare.title)
        assertNull(bare.detail)
        assertEquals("Back in 3 h", limitNotice(LimitReport(LimitScope.Credits, now + 3 * hour, "Play"), "claude", now)!!.detail)
        assertFalse("no switch on a provider without accounts", limitNotice(LimitReport(LimitScope.Unknown), "opencode", now)!!.canSwitch)
        assertNull(limitNotice(null, "claude", now))

        // Another session's report is not this chat's; an ended chat offers Resume instead.
        assertNull(chatState(store(session(), limits = mapOf("s2" to report)), "m", "s1", ChatSessionState(), now).limit)
        assertNull(chatState(store(session(), Conversation(state = AgentState.Ended), limits = mapOf("s1" to report)), "m", "s1", ChatSessionState(), now).limit)
    }

    @Test
    fun theWaitingStackCountsTheMessagesAndShowsEachFirstLine() {
        val file = FileAttachment(id = "f1", label = "File #1", path = "/tmp/a.txt", name = "notes.txt", mimeType = "text/plain", size = 3, delivery = FileDelivery.Reference)
        val conversation = Conversation(
            state = AgentState.Working,
            takes = WaitingTakes.Step,
            waiting = listOf(
                WaitingMessage("w1", "Also check the tests\nand the lint"),
                WaitingMessage("w2", "Read [File #1] first", attachments = listOf(file)),
                WaitingMessage("w3", "$ANONYMOUS_PROVENANCE_HEADER\nFrom the lead"),
            ),
        )
        val stack = chatState(store(session(), conversation), "m", "s1", ChatSessionState(takingBack = setOf("w2")), now).waiting!!
        assertEquals("3 messages waiting · Claude takes it at its next step", stack.countLine)
        assertEquals(listOf("w1", "w2", "w3"), stack.rows.map { it.id })
        assertEquals("Also check the tests", stack.rows[0].gist)
        assertEquals("Also check the tests\nand the lint", stack.rows[0].whole)
        assertEquals("a file's marker reads as its name", "Read notes.txt first", stack.rows[1].gist)
        assertTrue(stack.rows[1].takingBack)
        assertEquals("Another agent", stack.rows[2].from)
        assertEquals("From the lead", stack.rows[2].gist)

        assertNull("nothing waits", chatState(store(session()), "m", "s1", ChatSessionState(), now).waiting)
    }

    @Test
    fun messagesHandedBackComeAheadOfTheFieldSaidAsInformation() {
        val returned = ReturnedMessages(ReturnedWhy.Withdrawn, listOf(WaitingMessage("w2", "And the README")))
        val after = composerAfterReturned(returned, emptySet(), "typed since", emptyList(), withdrawnHere = setOf("w2"))!!
        assertEquals("And the README\n\ntyped since", after.draft)
        assertEquals("Withdrawn before the agent read it.", after.error)
        assertEquals("And the README", composerAfterReturned(returned, emptySet(), "", emptyList(), withdrawnHere = setOf("w2"))!!.draft)

        // The chat says it without the failure's triangle while that sentence stands.
        val shown = chatState(store(session()), "m", "s1", ChatSessionState(error = after.error, infoText = after.error), now)
        assertTrue(shown.notice!!.info)
        assertFalse(chatState(store(session()), "m", "s1", ChatSessionState(error = "Refused.", infoText = after.error), now).notice!!.info)
    }

    @Test
    fun aMessageThisPhoneSentIsGivenBackByItsSendNeverTwice() {
        val mine = WaitingMessage("w1", "Mine", clientMessageId = "m-000000000000000000000001")
        val theirs = WaitingMessage("w2", "From the Mac")
        val returned = ReturnedMessages(ReturnedWhy.Stopped, listOf(mine, theirs))
        val after = composerAfterReturned(returned, setOf("m-000000000000000000000001"), "", emptyList())!!
        assertEquals("From the Mac", after.draft)
        assertEquals("The turn stopped before the agent read it.", after.error)
        assertNull("only this phone's own came back: nothing for the field", composerAfterReturned(ReturnedMessages(ReturnedWhy.Ended, listOf(mine)), setOf(mine.clientMessageId!!), "x", emptyList()))
    }

    @Test
    fun theFilesOfMessagesHandedBackComeBackOnceAheadOfTheChips() {
        val file = FileAttachment(id = "f1", label = "File #1", path = "/tmp/a.txt", name = "a.txt", mimeType = "text/plain", size = 3, delivery = FileDelivery.Reference)
        val other = file.copy(id = "f2", label = "File #2", name = "b.txt")
        val returned = ReturnedMessages(ReturnedWhy.Refused, listOf(WaitingMessage("w1", "[File #1]", attachments = listOf(file))))
        assertEquals(listOf(file, other), composerAfterReturned(returned, emptySet(), "", listOf(other))!!.attachments)
        assertEquals(listOf(file), composerAfterReturned(returned, emptySet(), "", listOf(file))!!.attachments)
    }

    private fun usage(used: Double, resetsAt: Long? = null) =
        UsageRead.Limits(listOf(UsageWindow("five_hour", "5-hour", "session", usedPercentage = used, resetsAt = resetsAt)), fetchedAt = now)

    @Test
    fun theSwitchSheetListsTheAccountsThatCanRunMarkingTheCurrentOne() {
        val shell = MachineShell(
            claudeAccounts = ShellRead.Loaded(
                listOf(
                    ClaudeAccountView("acct-work", "Work", hasToken = true, tokenInvalid = false),
                    ClaudeAccountView("acct-play", "Play", hasToken = true, tokenInvalid = false),
                    ClaudeAccountView("acct-old", "Old", hasToken = true, tokenInvalid = true),
                    ClaudeAccountView("acct-none", "None", hasToken = false, tokenInvalid = false),
                ),
            ),
            claudeUsage = ShellRead.Loaded(mapOf("acct-work" to usage(100.0, now + hour), "acct-play" to usage(42.0))),
        )
        val view = accountSwitchState(shell, "claude", "acct-work", now)!!
        assertEquals(listOf("Work", "Play"), view.accounts!!.map { it.label })
        assertTrue(view.currentKnown)
        assertEquals(AccountChoice("acct-work", "Work", left = "0% left", exhausted = true, resets = "resets in 1 h", current = true), view.accounts!![0])
        assertEquals(AccountChoice("acct-play", "Play", left = "58% left", exhausted = false, current = false), view.accounts!![1])

        val unknown = accountSwitchState(shell, "claude", null, now)!!
        assertFalse(unknown.currentKnown)
        assertTrue(unknown.accounts!!.none { it.current })

        val codex = accountSwitchState(
            MachineShell(codexAccounts = ShellRead.Loaded(listOf(CodexAccountView("cx-1", "Team", "chatgpt", hasCredential = true), CodexAccountView("cx-2", "Off", "apiKey", hasCredential = false)))),
            "codex", null, now,
        )!!
        assertEquals(listOf("Team"), codex.accounts!!.map { it.label })
        assertNull("still loading", accountSwitchState(MachineShell(), "claude", null, now)!!.accounts)
        assertEquals(UPDATE_FOR_ACCOUNTS, accountSwitchState(MachineShell(claudeAccounts = ShellRead.Unsupported), "claude", null, now)!!.note)
        assertNull("no accounts to move a Pi chat to", accountSwitchState(shell, "pi", null, now))
    }

    @Test
    fun aPickIsTheRestartsAccountOfItsProvider() {
        val pick = AccountChoice("acct-play", "Play")
        assertEquals(AccountOverride(claudeProfileId = "acct-play", claudeProfileLabel = "Play"), accountOverrideOf("claude", pick))
        assertEquals(AccountOverride(codexAccountId = "acct-play", codexAccountLabel = "Play"), accountOverrideOf("codex", pick))
        assertEquals("acct-play", currentAccountOf(store(session(), accounts = mapOf("s1" to AccountOverride(claudeProfileId = "acct-play"))), "m", "s1"))
    }

    @Test
    fun aListsLongPressKnowsTheActsUnderWayAndTheCurrentAccountsOfItsMachineOnly() {
        val host = sessionActionsHost(
            store(session(), accounts = mapOf("s1" to AccountOverride(claudeProfileId = "acct-play"))),
            MachineShell(claudeAccounts = ShellRead.Loaded(listOf(ClaudeAccountView("acct-play", "Play", hasToken = true, tokenInvalid = false)))),
            "m",
            mapOf(conversationKey("m", "s1") to SessionBusy.Switching, conversationKey("other", "s1") to SessionBusy.Closing),
            now,
            onClose = {}, onOpenAccounts = {}, onSwitch = { _, _ -> },
        )
        assertEquals(mapOf("s1" to SessionBusy.Switching), host.busy)
        assertEquals("Studio Mac", host.machineName)
        assertTrue(host.accountsFor(session())!!.accounts!!.single().current)
        assertNull(host.accountsFor(session(provider = "pi")))
    }

    @Test
    fun aMessageWithdrawnElsewhereStaysThereAndOneWithdrawnHereComesBack() {
        val returned = ReturnedMessages(ReturnedWhy.Withdrawn, listOf(WaitingMessage("w1", "Written on the Mac")))
        assertNull("withdrawn on the Mac: the Mac's composer has it", composerAfterReturned(returned, emptySet(), "typed", emptyList()))
        assertEquals("Written on the Mac\n\ntyped", composerAfterReturned(returned, emptySet(), "typed", emptyList(), withdrawnHere = setOf("w1"))!!.draft)
        // A stop, an end or a refusal hands everything back, whoever wrote it.
        val stopped = returned.copy(why = ReturnedWhy.Stopped)
        assertEquals("Written on the Mac", composerAfterReturned(stopped, emptySet(), "", emptyList())!!.draft)
    }

    @Test
    fun thePhonesOwnHandedBackSendComesAheadOfTheFieldOnceWithItsFiles() {
        val file = FileAttachment(id = "f1", label = "File #1", path = "/tmp/a.txt", name = "a.txt", mimeType = "text/plain", size = 3, delivery = FileDelivery.Reference)
        val send = com.clave.core.chat.UnknownSend("m", "s1", "m-1", "Also the tests", 1, draftText = "Also the tests", attachments = listOf(file))
        val once = composerAfterOwnReturned(listOf(send), "typed since", emptyList())
        assertEquals("Also the tests\n\ntyped since" to listOf(file), once)
        assertEquals("never twice", once, composerAfterOwnReturned(listOf(send), once.first, once.second))
    }

    @Test
    fun thePhonesMessageWaitingInTheListIsDrawnInTheStackAlone() {
        val waiting = Conversation(state = AgentState.Working, waiting = listOf(WaitingMessage("w1", "Also the tests", clientMessageId = "m-1")))
        val pending = com.clave.core.chat.PendingTurn(text = "Also the tests", attachments = emptyList(), startedAt = now, mark = null, clientMessageId = "m-1")
        val shown = chatState(store(session(), waiting), "m", "s1", ChatSessionState(pending = pending), now)
        assertNull("no second copy in the transcript", shown.pendingTurn)
        assertEquals(1, shown.waiting!!.rows.size)
        // Another message on its way, not in the list: drawn as it goes.
        val other = chatState(store(session(), waiting), "m", "s1", ChatSessionState(pending = pending.copy(clientMessageId = "m-2")), now)
        assertTrue(other.pendingTurn != null)
    }
}
