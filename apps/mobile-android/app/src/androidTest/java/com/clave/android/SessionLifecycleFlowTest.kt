package com.clave.android

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.longClick
import androidx.compose.ui.semantics.SemanticsActions
import androidx.test.espresso.Espresso
import com.clave.android.ui.ClaveViewModel
import kotlinx.coroutines.cancel
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.clave.android.fake.FakeMachineServer
import com.clave.core.chat.attachmentDraftKey
import com.clave.core.state.LAST_MACHINE_KEY
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.RuleChain
import org.junit.runner.RunWith

/**
 * A session's life from the phone (PRDCT-6331), in the composed app against the stand-in
 * machine: closing from the chat is one stop and back to the list without it; Resume on an
 * ended chat is one restart only if stopped, and the chat comes back subscribed afresh; a
 * switch from the limit notice is one restart carrying the picked account and the resend; a
 * waiting message taken back is one withdraw write, and what the session hands back comes
 * ahead of the field and into the draft store.
 */
@RunWith(AndroidJUnit4::class)
class SessionLifecycleFlowTest {
    private val server = FakeMachineServer(TOKEN)
    private val nonce = Integer.toHexString((System.nanoTime() and 0xffffff).toInt())
    private val machineName = "$SHELL_STAND_IN$nonce"
    private lateinit var machineId: String
    private val rule = createAndroidComposeRule<MainActivity>()

    private val start = ShellStart { owner ->
        machineId = owner.store.addDeveloperMachine(server.url, TOKEN, machineName).id
        owner.kv.set(LAST_MACHINE_KEY, machineId)
        clear(owner)
    }

    @get:Rule
    val chain: RuleChain = RuleChain.outerRule(start).around(rule)

    private val app get() = services(InstrumentationRegistry.getInstrumentation().targetContext)

    private suspend fun owner(): OwnerSession = withTimeout(SHELL_WAIT_MS) { app.restoredOwner() }

    private suspend fun clear(owner: OwnerSession) {
        val delivery = owner.services.delivery
        for (send in delivery.sends.list()) if (send.machineId == machineId) delivery.sends.remove(send.clientMessageId)
        delivery.marks.clear(machineId, FakeMachineServer.SESSION_ID)
        owner.services.drafts.clear(machineId, FakeMachineServer.SESSION_ID)
        owner.kv.remove(attachmentDraftKey(machineId, FakeMachineServer.SESSION_ID))
    }

    @After
    fun cleanUp() {
        try {
            runBlocking { clear(owner()) }
        } finally {
            server.close()
        }
    }

    private fun shown(text: String, substring: Boolean = false): Boolean =
        rule.onAllNodesWithText(text, substring = substring, useUnmergedTree = true).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty()

    private fun waitForText(text: String, substring: Boolean = false) = rule.waitUntil("the text \"$text\"", SHELL_WAIT_MS) { shown(text, substring) }

    private fun waitForNoText(text: String, substring: Boolean = false) = rule.waitUntil("the text \"$text\" gone", SHELL_WAIT_MS) { !shown(text, substring) }

    private fun calls(route: String) = server.requests.filter { "${it.method} ${it.path}" == route }

    private fun composerText(): String? =
        rule.onNodeWithContentDescription("Message").fetchSemanticsNode().config.getOrNull(SemanticsProperties.EditableText)?.text

    /** Home is in, then the chat opened from it, its past read and its subscription acknowledged. */
    private fun openChatFromHome() {
        waitForText("Echo chat")
        rule.onAllNodesWithText("Echo chat")[0].performClick()
        waitForText("Hello back.")
        rule.waitUntil("the chat subscribed", SHELL_WAIT_MS) { server.subscribers > 0 }
    }

    @Test
    fun closingFromTheChatIsOneStopAndBackToTheListWithoutIt() {
        rule.waitUntil("Home's workspace", SHELL_WAIT_MS) {
            rule.onAllNodesWithContentDescription("Workspace: Scratch").fetchSemanticsNodes().isNotEmpty()
        }
        rule.onNodeWithText("All sessions").performClick()
        rule.waitUntil("the list's group", SHELL_WAIT_MS) { rule.onAllNodesWithContentDescription("Tests, 1").fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithText("Echo chat").performClick()
        waitForText("Hello back.")

        rule.onNodeWithContentDescription("More").performClick()
        rule.onNodeWithText("Close session").performClick()
        waitForText("Close Echo chat?")
        assertTrue("nothing is stopped before the confirm", calls("POST /sessions/stop").isEmpty())
        rule.onNodeWithText("Close session").performClick()

        rule.waitUntil("the stop", SHELL_WAIT_MS) { calls("POST /sessions/stop").isNotEmpty() }
        assertEquals(FakeMachineServer.SESSION_ID, JSONObject(calls("POST /sessions/stop").single().body).getString("id"))
        // Back on the list it was opened from, which the server no longer lists it in.
        waitForNoText("Hello back.")
        waitForText("All sessions")
        waitForNoText("Echo chat")
        rule.waitForIdle()
        assertEquals("one confirm, one stop", 1, calls("POST /sessions/stop").size)
    }

    @Test
    fun resumingAnEndedChatIsOneRestartOnlyIfStoppedAndTheChatComesBackSubscribed() {
        server.restartResumes = false
        openChatFromHome()
        server.endSession()
        waitForText("This session has ended", substring = true)
        val before = server.subscribes.get()

        rule.onNodeWithText("Resume").performClick()
        rule.waitUntil("the restart", SHELL_WAIT_MS) { calls("POST /sessions/restart").isNotEmpty() }
        val body = JSONObject(calls("POST /sessions/restart").single().body)
        assertEquals(FakeMachineServer.SESSION_ID, body.getString("id"))
        assertTrue("a Resume, not a move", body.getBoolean("onlyIfStopped"))
        assertEquals("the account it had", 0, body.getJSONObject("account").length())
        assertFalse("nothing is sent again", body.has("resendRejected"))

        // The chat subscribes afresh on the same session id and is a live chat again.
        rule.waitUntil("the chat subscribed again", SHELL_WAIT_MS) { server.subscribes.get() > before }
        waitForNoText("This session has ended", substring = true)
        waitForText("Started fresh: the conversation could not be resumed.")
        rule.onNodeWithContentDescription("Message").assertIsEnabled()
        // Exactly one fresh subscription per own restart is held on the chat's own counts, by state, in
        // WaitingAcrossDeathTest.anOwnRestartSubscribesTheChatAfreshExactlyOnce.
        rule.waitForIdle()
        assertEquals("one tap, one restart", 1, calls("POST /sessions/restart").size)
    }

    @Test
    fun aSwitchFromTheLimitNoticeIsOneRestartCarryingThePickedAccountAndTheResend() {
        server.provider = "claude"
        openChatFromHome()
        server.publish("""{"_tag":"session.limit_reported","id":"${FakeMachineServer.SESSION_ID}","scope":{"family":"Fable"}}""")
        waitForText("This session's account hit its limit")
        waitForText("Fable limit")
        val before = server.subscribes.get()

        rule.onNodeWithText("Continue on another account").performClick()
        waitForText("Play")
        rule.onNodeWithText("Play").performClick()
        rule.waitUntil("the restart", SHELL_WAIT_MS) { calls("POST /sessions/restart").isNotEmpty() }
        val body = JSONObject(calls("POST /sessions/restart").single().body)
        val account = body.getJSONObject("account")
        assertEquals("acct-play", account.getString("claudeProfileId"))
        assertEquals("Play", account.getString("claudeProfileLabel"))
        assertTrue("the message the limit refused goes again", body.getBoolean("resendRejected"))
        assertFalse("a switch is a move, not a Resume", body.has("onlyIfStopped"))
        rule.waitUntil("the chat subscribed again", SHELL_WAIT_MS) { server.subscribes.get() > before }

        // The account served a turn again: the report is closed, and the notice with it.
        server.publish("""{"_tag":"session.limit_cleared","id":"${FakeMachineServer.SESSION_ID}"}""")
        waitForNoText("hit its limit", substring = true)

        // The phone knows the account now: the switch sheet marks it and does not offer it.
        rule.onNodeWithContentDescription("More").performClick()
        rule.onNodeWithText("Switch account").performClick()
        waitForText("Current")
        rule.onNodeWithText("Play").performClick()
        rule.waitForIdle()
        assertEquals("the current account is no choice", 1, calls("POST /sessions/restart").size)

        // A switch made by hand from the chat sends nothing again.
        rule.onNodeWithText("Work").performClick()
        rule.waitUntil("the hand switch", SHELL_WAIT_MS) { calls("POST /sessions/restart").size == 2 }
        val hand = JSONObject(calls("POST /sessions/restart")[1].body)
        assertEquals("acct-work", hand.getJSONObject("account").getString("claudeProfileId"))
        assertFalse("a hand switch never resends", hand.has("resendRejected"))
    }

    @Test
    fun aCodexChatSwitchesOnACodexAccount() {
        server.provider = "codex"
        server.codexAccounts = """[{"id":"cx-1","label":"Team A","kind":"chatgpt","hasCredential":true},{"id":"cx-2","label":"Team B","kind":"chatgpt","hasCredential":true}]"""
        openChatFromHome()
        rule.onNodeWithContentDescription("More").performClick()
        rule.onNodeWithText("Switch account").performClick()
        waitForText("Team B")
        rule.onNodeWithText("Team B").performClick()
        rule.waitUntil("the restart", SHELL_WAIT_MS) { calls("POST /sessions/restart").isNotEmpty() }
        val body = JSONObject(calls("POST /sessions/restart").single().body)
        val account = body.getJSONObject("account")
        assertEquals("cx-2", account.getString("codexAccountId"))
        assertEquals("Team B", account.getString("codexAccountLabel"))
        assertFalse("no Claude account named", account.has("claudeProfileId"))
        assertFalse(body.has("resendRejected"))
    }

    @Test
    fun aFailedCloseSaysTheServersSentenceAndKeepsTheChat() {
        server.refuseStop = "The tab would not stop."
        openChatFromHome()
        rule.onNodeWithContentDescription("More").performClick()
        rule.onNodeWithText("Close session").performClick()
        rule.onNodeWithText("Close session").performClick()
        rule.waitUntil("the stop", SHELL_WAIT_MS) { calls("POST /sessions/stop").isNotEmpty() }
        waitForText("The tab would not stop.")
        rule.waitForIdle()
        assertTrue("still in the chat", shown("Hello back."))
        rule.onNodeWithContentDescription("More").assertExists()
        assertEquals(1, calls("POST /sessions/stop").size)
    }

    /** The session list of Home's "All sessions", its one group in. */
    private fun openSessionsList() {
        rule.waitUntil("Home's workspace", SHELL_WAIT_MS) {
            rule.onAllNodesWithContentDescription("Workspace: Scratch").fetchSemanticsNodes().isNotEmpty()
        }
        rule.onNodeWithText("All sessions").performClick()
        rule.waitUntil("the list's group", SHELL_WAIT_MS) { rule.onAllNodesWithContentDescription("Tests, 1").fetchSemanticsNodes().isNotEmpty() }
    }

    @Test
    fun aLongPressCloseOnTheSessionsListIsOneStopAndTheRowLeaves() {
        openSessionsList()
        rule.onNodeWithText("Echo chat").performTouchInput { longClick() }
        rule.onNodeWithText("Close session").performClick()
        waitForText("Close Echo chat?")
        rule.onNodeWithText("Close session").performClick()
        rule.waitUntil("the stop", SHELL_WAIT_MS) { calls("POST /sessions/stop").isNotEmpty() }
        waitForNoText("Echo chat")
        rule.waitForIdle()
        assertEquals(FakeMachineServer.SESSION_ID, JSONObject(calls("POST /sessions/stop").single().body).getString("id"))
    }

    @Test
    fun aHandSwitchFromTheSessionsListCarriesTheAccountAndNoResend() {
        server.provider = "claude"
        openSessionsList()
        rule.onNodeWithText("Echo chat").performTouchInput { longClick() }
        rule.onNodeWithText("Switch account").performClick()
        waitForText("Play")
        rule.onNodeWithText("Play").performClick()
        rule.waitUntil("the restart", SHELL_WAIT_MS) { calls("POST /sessions/restart").isNotEmpty() }
        val body = JSONObject(calls("POST /sessions/restart").single().body)
        assertEquals("acct-play", body.getJSONObject("account").getString("claudeProfileId"))
        assertFalse("a hand switch never resends", body.has("resendRejected"))
        assertFalse(body.has("onlyIfStopped"))
    }

    @Test
    fun twoTapsOnOneActAreOneCallOnTheMachine() {
        // A view model of the test's own, cleared at the end: one left alive would go on reading the
        // machines on every owner change of the later tests in this process.
        val models = androidx.lifecycle.ViewModelStore()
        val vm = rule.runOnUiThread<ClaveViewModel> {
            androidx.lifecycle.ViewModelProvider(models, ClaveViewModel.factory(app))[ClaveViewModel::class.java]
        }
        val hold = java.util.concurrent.CountDownLatch(1)
        server.holdLifecycle = hold
        waitForText("Echo chat")
        try {
            rule.runOnUiThread {
                vm.closeSession(machineId, FakeMachineServer.SESSION_ID)
                vm.closeSession(machineId, FakeMachineServer.SESSION_ID)
                // Another act on the same session while the close is out: refused too.
                vm.resumeSession(machineId, FakeMachineServer.SESSION_ID)
            }
            rule.waitUntil("the stop", SHELL_WAIT_MS) { calls("POST /sessions/stop").isNotEmpty() }
            Thread.sleep(500)
        } finally {
            hold.countDown()
        }
        try {
            rule.waitUntil("the close settled", SHELL_WAIT_MS) { vm.sessionOps.value.isEmpty() }
            assertEquals("one stop for two taps", 1, calls("POST /sessions/stop").size)
            assertTrue("no restart beside it", calls("POST /sessions/restart").isEmpty())
        } finally {
            rule.runOnUiThread { models.clear() }
        }
    }

    @Test
    fun aRestartMadeOnTheMacSubscribesTheOpenChatAgainAndSendsNothing() {
        openChatFromHome()
        val before = server.subscribes.get()
        // The Mac moved the tab to another account: a restart this phone did not ask for.
        server.publish("""{"_tag":"session.restarted","id":"${FakeMachineServer.SESSION_ID}","requestId":"desktop-1","resumed":true,"account":{"claudeProfileId":"acct-play","claudeProfileLabel":"Play"}}""")
        rule.waitUntil("the chat subscribed again", SHELL_WAIT_MS) { server.subscribes.get() > before }
        waitForText("Hello back.")
        rule.waitForIdle()
        assertTrue("the phone restarted nothing itself", calls("POST /sessions/restart").isEmpty())
        assertTrue("nor wrote anything", calls("POST /sessions/write").isEmpty())
    }

    /** The Withdraw of the row at [index], by its semantics: it does not depend on where the keyboard left the row. */
    private fun withdraw(index: Int) {
        Espresso.closeSoftKeyboard()
        rule.waitUntil("the keyboard down", SHELL_WAIT_MS) {
            androidx.core.view.ViewCompat.getRootWindowInsets(rule.activity.window.decorView)
                ?.isVisible(androidx.core.view.WindowInsetsCompat.Type.ime()) != true
        }
        rule.waitForIdle()
        rule.onAllNodesWithText("Withdraw")[index].performSemanticsAction(SemanticsActions.OnClick)
    }

    @Test
    fun aWaitingMessageTakenBackIsOneWithdrawAndComesBackAheadOfTheFieldAndIntoTheDraft() {
        openChatFromHome()
        rule.onNodeWithContentDescription("Message").performTextInput("typed since")
        server.queue("w1" to "Also check the tests", "w2" to "And the README")
        waitForText("2 messages waiting · Sent when this turn ends")
        waitForText("And the README")
        rule.waitUntil("both rows' Withdraw", SHELL_WAIT_MS) { rule.onAllNodesWithText("Withdraw").fetchSemanticsNodes().size == 2 }

        withdraw(1)
        rule.waitUntil("the take-back", SHELL_WAIT_MS) {
            calls("POST /sessions/write").any { JSONObject(it.body).getJSONObject("input").optString("type") == "withdraw_message" }
        }
        val withdraws = calls("POST /sessions/write").map { JSONObject(it.body).getJSONObject("input") }.filter { it.optString("type") == "withdraw_message" }
        assertEquals(1, withdraws.size)
        assertEquals("w2", withdraws.single().getString("id"))

        waitForText("1 message waiting · Sent when this turn ends")
        waitForText("Withdrawn before the agent read it.")
        rule.waitUntil("the message back ahead of the field", SHELL_WAIT_MS) { composerText() == "And the README\n\ntyped since" }
        // The draft store holds the field, so a process that dies keeps it.
        rule.waitUntil("the draft stored", SHELL_WAIT_MS) {
            runBlocking { owner().services.drafts.get(machineId, FakeMachineServer.SESSION_ID) } == "And the README\n\ntyped since"
        }
        assertEquals("no message was sent by the take-back", 0, calls("POST /sessions/write").count { JSONObject(it.body).getJSONObject("input").optString("type") == "user_message" })
    }

    private fun inputs(type: String) =
        calls("POST /sessions/write").map { JSONObject(it.body).getJSONObject("input") }.filter { it.optString("type") == type }

    private fun draft(): String = runBlocking { owner().services.drafts.get(machineId, FakeMachineServer.SESSION_ID) }

    @Test
    fun withdrawTappedTwiceIsOneWrite() = runBlocking {
        val owner = owner()
        val scope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.SupervisorJob() + kotlinx.coroutines.Dispatchers.Main)
        try {
            waitForText("Echo chat")
            val chat = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main) {
                com.clave.android.ui.ChatSession(owner, machineId, FakeMachineServer.SESSION_ID, app.files, scope, { true }, {}).also { it.open() }
            }
            rule.waitUntil("the chat subscribed", SHELL_WAIT_MS) { server.subscribers > 0 }
            server.queue("w1" to "Also check the tests")
            rule.waitUntil("the list heard", SHELL_WAIT_MS) {
                owner.store.state.value.conversations[com.clave.core.state.conversationKey(machineId, FakeMachineServer.SESSION_ID)]?.conversation?.waiting?.size == 1
            }
            val hold = java.util.concurrent.CountDownLatch(1)
            server.holdWrites = hold
            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main) {
                chat.takeBack("w1")
                chat.takeBack("w1")
            }
            rule.waitUntil("the withdraw out", SHELL_WAIT_MS) { inputs("withdraw_message").isNotEmpty() || server.requests.any { it.path == "/sessions/write" } }
            Thread.sleep(500)
            hold.countDown()
            server.holdWrites = null
            rule.waitUntil("the stack empty", SHELL_WAIT_MS) {
                owner.store.state.value.conversations[com.clave.core.state.conversationKey(machineId, FakeMachineServer.SESSION_ID)]?.conversation?.waiting?.isEmpty() == true
            }
            assertEquals("one write for two taps", 1, inputs("withdraw_message").size)
            kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main) { chat.close() }
        } finally {
            scope.cancel()
        }
    }

    /** The phone's own message, sent while the agent works: the machine holds it in its agent's list. */
    private fun sendQueued(text: String) {
        rule.onNodeWithContentDescription("Message").performTextInput(text)
        rule.tapSendAtRest(SHELL_WAIT_MS)
    }

    @Test
    fun thePhonesWaitingMessageNeverTurnsUnknownAndWithdrawnComesBackOnce() {
        server.queueWrites = true
        openChatFromHome()
        sendQueued("queued from the phone")
        waitForText("1 message waiting · Sent when this turn ends")
        rule.waitUntil("the send settled", SHELL_WAIT_MS) { !shown("Sending", substring = true) }
        assertEquals("drawn once, in the stack", 1, rule.onAllNodesWithText("queued from the phone", useUnmergedTree = true).fetchSemanticsNodes().size)

        // Past the minute a pending answer was given before it counted as unknown.
        val until = System.currentTimeMillis() + 65_000
        while (System.currentTimeMillis() < until) {
            assertFalse("never Delivery unknown", shown("Delivery unknown"))
            assertFalse("never Send again", shown("Send again", substring = true))
            Thread.sleep(1_000)
        }
        // The conversation takes the next message meanwhile.
        sendQueued("and one more")
        waitForText("2 messages waiting · Sent when this turn ends")

        rule.waitUntil("both rows' Withdraw", SHELL_WAIT_MS) { rule.onAllNodesWithText("Withdraw").fetchSemanticsNodes().size == 2 }
        withdraw(0)
        waitForText("1 message waiting · Sent when this turn ends")
        rule.waitUntil("the words back in the field", SHELL_WAIT_MS) { composerText() == "queued from the phone" }
        rule.waitUntil("and in the draft store", SHELL_WAIT_MS) { draft() == "queued from the phone" }
        Thread.sleep(1_000)
        rule.waitForIdle()
        assertEquals("given back once", "queued from the phone", composerText())
        assertFalse("no card", shown("Delivery unknown"))
        assertEquals("one write per message", 2, inputs("user_message").size)
        assertEquals(1, inputs("withdraw_message").size)
        assertTrue("the ledger holds only the one still waiting", runBlocking { owner().services.delivery.sends.list() }.single().waiting)
    }

    @Test
    fun thePhonesWaitingMessageTakenByTheAgentIsTheConversationsAndNeverComesBack() {
        server.queueWrites = true
        openChatFromHome()
        sendQueued("queued from the phone")
        waitForText("1 message waiting · Sent when this turn ends")
        server.take()
        waitForNoText("message waiting", substring = true)
        rule.waitUntil("the ledger settled", SHELL_WAIT_MS) { runBlocking { owner().services.delivery.sends.list() }.isEmpty() }
        rule.waitForIdle()
        assertEquals("in the transcript once", 1, rule.onAllNodesWithText("queued from the phone", useUnmergedTree = true).fetchSemanticsNodes().size)
        assertEquals("", composerText())
        assertEquals("", draft())
        assertEquals(1, inputs("user_message").size)
    }

    @Test
    fun aMessageWithdrawnOnTheMacStaysOutOfThePhonesField() {
        openChatFromHome()
        rule.onNodeWithContentDescription("Message").performTextInput("typed here")
        server.queue("w1" to "Written on the Mac")
        waitForText("1 message waiting · Sent when this turn ends")
        // The Mac's own window withdraws it: a write the phone never made.
        val c = java.net.URL("${server.url}/sessions/write").openConnection() as java.net.HttpURLConnection
        c.requestMethod = "POST"
        c.doOutput = true
        c.setRequestProperty("Authorization", "Bearer $TOKEN")
        c.setRequestProperty("Content-Type", "application/json")
        c.outputStream.use { it.write("""{"id":"${FakeMachineServer.SESSION_ID}","input":{"type":"withdraw_message","id":"w1"}}""".toByteArray()) }
        assertEquals(200, c.responseCode)
        c.disconnect()
        waitForNoText("message waiting", substring = true)
        Thread.sleep(1_000)
        rule.waitForIdle()
        assertEquals("typed here", composerText())
        assertFalse(shown("Written on the Mac"))
    }

    @Test
    fun aServerThatForgotItsQueueGivesThePhonesWaitingMessageItsCardAndSendAgainSendsTheLedgersText() {
        server.queueWrites = true
        openChatFromHome()
        sendQueued("queued from the phone")
        waitForText("1 message waiting · Sent when this turn ends")
        rule.waitUntil("the send settled", SHELL_WAIT_MS) { !shown("Sending", substring = true) }
        // The server restarts: its queue is gone, and what waited reads unknown on its status route.
        server.forgetQueue()
        val before = server.subscribes.get()
        server.dropPush()
        rule.waitUntil("subscribed again", 30_000) { server.subscribes.get() > before }
        waitForText("Delivery unknown")
        waitForNoText("message waiting", substring = true)
        assertEquals("never written again by itself", 1, inputs("user_message").size)

        rule.onNodeWithText("Send again (may duplicate)").performClick()
        rule.waitUntil("the person's second send", SHELL_WAIT_MS) { inputs("user_message").size == 2 }
        assertEquals("the ledger's own text", "queued from the phone", inputs("user_message")[1].getString("text"))
        waitForText("1 message waiting · Sent when this turn ends")
        waitForNoText("Delivery unknown")
    }

    @Test
    fun aHandBackWhileTheChatWasClosedComesBackOnceWhenItOpensAgain() {
        server.queueWrites = true
        openChatFromHome()
        sendQueued("queued from the phone")
        waitForText("1 message waiting · Sent when this turn ends")
        rule.waitUntil("the send settled", SHELL_WAIT_MS) { !shown("Sending", substring = true) }
        Espresso.pressBack()
        waitForNoText("Hello back.")
        rule.waitUntil("unsubscribed", SHELL_WAIT_MS) { server.subscribers == 0 }
        // The Mac withdraws it while no chat listens.
        server.withdrawAsTheMac("q-1")
        rule.onAllNodesWithText("Echo chat")[0].performClick()
        waitForText("Hello back.")
        rule.waitUntil("the words back in the field", SHELL_WAIT_MS) { composerText() == "queued from the phone" }
        rule.waitUntil("and in the draft store", SHELL_WAIT_MS) { draft() == "queued from the phone" }
        rule.waitUntil("the ledger settled", SHELL_WAIT_MS) { runBlocking { owner().services.delivery.sends.list() }.isEmpty() }
        rule.waitForIdle()
        assertEquals("once", "queued from the phone", composerText())
        assertFalse(shown("Delivery unknown"))
        assertEquals(1, inputs("user_message").size)
    }

    private companion object {
        const val TOKEN = "test-token"
    }
}
