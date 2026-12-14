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

    @Test
    fun aWaitingMessageTakenBackIsOneWithdrawAndComesBackAheadOfTheFieldAndIntoTheDraft() {
        openChatFromHome()
        rule.onNodeWithContentDescription("Message").performTextInput("typed since")
        server.queue("w1" to "Also check the tests", "w2" to "And the README")
        waitForText("2 messages waiting: sent after this turn")
        waitForText("And the README")

        rule.onAllNodesWithText("Take back")[1].performClick()
        rule.waitUntil("the take-back", SHELL_WAIT_MS) {
            calls("POST /sessions/write").any { JSONObject(it.body).getJSONObject("input").optString("type") == "withdraw_message" }
        }
        val withdraws = calls("POST /sessions/write").map { JSONObject(it.body).getJSONObject("input") }.filter { it.optString("type") == "withdraw_message" }
        assertEquals(1, withdraws.size)
        assertEquals("w2", withdraws.single().getString("id"))

        waitForText("1 message waiting: sent after this turn")
        waitForText("Taken back before the agent read it.")
        rule.waitUntil("the message back ahead of the field", SHELL_WAIT_MS) { composerText() == "And the README\n\ntyped since" }
        // The draft store holds the field, so a process that dies keeps it.
        rule.waitUntil("the draft stored", SHELL_WAIT_MS) {
            runBlocking { owner().services.drafts.get(machineId, FakeMachineServer.SESSION_ID) } == "And the README\n\ntyped since"
        }
        assertEquals("no message was sent by the take-back", 0, calls("POST /sessions/write").count { JSONObject(it.body).getJSONObject("input").optString("type") == "user_message" })
    }

    private companion object {
        const val TOKEN = "test-token"
    }
}
