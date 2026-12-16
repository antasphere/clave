package com.clave.android

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsNotFocused
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.clave.android.fake.FakeMachineServer
import com.clave.core.state.LAST_MACHINE_KEY
import com.clave.core.state.shellComposerKey
import com.clave.ui.screens.QUICK_COMPOSER_FIELD
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.RuleChain
import org.junit.runner.RunWith

/**
 * The shell on the composed app, cold-launched on a stand-in machine whose one chat waits
 * for an approval: Home leads with it and keeps the keyboard down, the session list's "New
 * chat" sheet closes once its send has started the chat, a machine that stops answering says
 * so with Retry, and what is typed in Home's composer is kept on the phone.
 */
@RunWith(AndroidJUnit4::class)
class ShellFlowTest {
    private val server = FakeMachineServer(TOKEN)
    private val nonce = Integer.toHexString((System.nanoTime() and 0xffffff).toInt())
    private val machineName = "$SHELL_STAND_IN$nonce"
    private lateinit var machineId: String
    private val rule = createAndroidComposeRule<MainActivity>()

    private val start = ShellStart { owner ->
        machineId = owner.store.addDeveloperMachine(server.url, TOKEN, machineName).id
        owner.kv.set(LAST_MACHINE_KEY, machineId)
    }

    @get:Rule
    val chain: RuleChain = RuleChain.outerRule(start).around(rule)

    @After
    fun stopServer() = server.close()

    private fun shown(text: String, substring: Boolean = false): Boolean =
        rule.onAllNodesWithText(text, substring = substring).fetchSemanticsNodes().isNotEmpty()

    private fun waitForText(text: String, substring: Boolean = false) = rule.waitUntil(SHELL_WAIT_MS) { shown(text, substring) }

    private fun waitForDescription(description: String) = rule.waitUntil(SHELL_WAIT_MS) {
        rule.onAllNodesWithContentDescription(description).fetchSemanticsNodes().isNotEmpty()
    }

    private fun requests(route: String) = server.requests.filter { "${it.method} ${it.path}" == route }

    private fun fieldText(): String? =
        rule.onNodeWithTag(QUICK_COMPOSER_FIELD).fetchSemanticsNode().config.getOrNull(SemanticsProperties.EditableText)?.text

    @Test
    fun aLaunchOnAMachineWithAChatWaitingLeadsWithItAndKeepsTheKeyboardDown() {
        waitForText("Needs you")
        waitForText("Echo chat")
        waitForText("Run ./gradlew test")
        // The lists are in and one waits: the person came to see that, not to type.
        rule.waitForIdle()
        rule.onNodeWithTag(QUICK_COMPOSER_FIELD).assertIsNotFocused()
        // The request belongs to the chat listed: it is said once, there, and by no other line.
        rule.onAllNodesWithText("request waiting", substring = true).assertCountEquals(0)
        rule.onAllNodesWithText("requests waiting", substring = true).assertCountEquals(0)
        // A tap opens it.
        rule.onNodeWithText("Echo chat").performClick()
        waitForText("Hello back.")
    }

    @Test
    fun theNewChatSheetClosesOnceItsSendHasStartedTheChat() {
        waitForDescription("Workspace: Scratch")
        rule.onNodeWithText("All sessions").performClick()
        waitForDescription("Tests, 1")
        rule.onNodeWithText("New chat").performClick()
        rule.waitUntil(SHELL_WAIT_MS) { rule.onAllNodes(hasTestTag(QUICK_COMPOSER_FIELD)).fetchSemanticsNodes().isNotEmpty() }
        rule.onNodeWithTag(QUICK_COMPOSER_FIELD).performTextInput("ping")
        rule.onNodeWithContentDescription("Send").performClick()
        waitForText("pong")
        assertEquals("one tap is one start", 1, requests("POST /sessions/start").size)

        // Back from the new chat: the list, and no sheet over it.
        rule.waitUntil(SHELL_WAIT_MS) { rule.onAllNodesWithContentDescription("Back").fetchSemanticsNodes().size == 1 }
        rule.onNodeWithContentDescription("Back").performClick()
        waitForDescription("Tests, 1")
        rule.waitForIdle()
        rule.onAllNodes(hasTestTag(QUICK_COMPOSER_FIELD)).assertCountEquals(0)
        waitForText("New chat")
    }

    @Test
    fun aMachineThatStopsAnsweringSaysSoOnHomeAndRetryConnectsAgain() {
        waitForDescription("Workspace: Scratch")
        rule.waitUntil(SHELL_WAIT_MS) { server.helloTokens.isNotEmpty() }
        assertTrue("a machine that answers has no notice", !shown("is not answering", substring = true))

        server.pushDown = true
        server.dropPush()
        rule.waitUntil(30_000) { shown("$machineName is not answering.", substring = true) }
        waitForText("Last seen", substring = true)

        // Left alone, the phone tries again by itself, each time after a longer wait (the push
        // channel's backoff: 250 ms doubled per attempt, halved at most by its jitter, capped at
        // 10 s). Once six attempts were refused, the seventh is 5 s away at the least.
        rule.waitUntil(60_000) { server.pushRefusals.get() >= REFUSALS_BEFORE_RETRY }
        val hellos = server.helloTokens.size
        server.pushDown = false
        val tapped = System.currentTimeMillis()
        rule.onNodeWithText("Retry", useUnmergedTree = true).performClick()
        // Retry lets the connection go and makes it again now: the hello comes long before the
        // backoff's own next attempt could send one.
        rule.waitUntil(30_000) { server.helloTokens.size > hellos }
        val took = System.currentTimeMillis() - tapped
        assertTrue("Retry connected at once, not at the backoff's next attempt: the hello came $took ms after the tap", took < RETRY_WITHIN_MS)
        rule.waitUntil(30_000) { !shown("is not answering", substring = true) }
        // Connected again: the lists were read again for the person.
        waitForText("Echo chat")
    }

    @Test
    fun whatIsTypedInHomesComposerIsKeptOnThePhone() {
        waitForDescription("Workspace: Scratch")
        rule.onNodeWithTag(QUICK_COMPOSER_FIELD).performTextInput("Left for later")
        val owner = runBlocking { services(InstrumentationRegistry.getInstrumentation().targetContext).restoredOwner() }
        rule.waitUntil(SHELL_WAIT_MS) { runBlocking { owner.kv.get(shellComposerKey(machineId)) } == "Left for later" }
        assertEquals("Left for later", fieldText())
    }

    private companion object {
        const val TOKEN = "test-token"

        /** After this many refused attempts the push channel's next one is 5 to 10 s away. */
        const val REFUSALS_BEFORE_RETRY = 6

        /** A Retry that reconnects now lands well inside this; the backoff's own attempt cannot. */
        const val RETRY_WITHIN_MS = 3_000L
    }
}
