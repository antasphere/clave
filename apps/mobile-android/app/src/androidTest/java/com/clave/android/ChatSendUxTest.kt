package com.clave.android

import android.content.Intent
import android.net.Uri
import android.os.SystemClock
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.printToString
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.UiDevice
import com.clave.android.fake.FakeMachineServer
import com.clave.android.ui.ChatSession
import com.clave.core.chat.attachmentDraftKey
import com.clave.core.notifications.DeepLink
import com.clave.core.notifications.toUri
import com.clave.core.state.LAST_MACHINE_KEY
import com.clave.ui.chat.FormDraft
import com.clave.ui.chat.FormField
import java.io.File
import java.util.concurrent.CountDownLatch
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.rules.RuleChain
import org.junit.runner.RunWith

private const val UX_STAND_IN = "Stand-in "
private const val UX_WAIT_MS = 15_000L
private const val UX_PACKAGE = "com.clave.app.android.debug"

/** No last machine to open on and no stand-in left by an interrupted run. */
private class UxCleanStart : ExternalResource() {
    override fun before() = runBlocking {
        val app = services(InstrumentationRegistry.getInstrumentation().targetContext)
        val owner = withTimeout(UX_WAIT_MS) { app.restoredOwner() }
        owner.kv.remove(LAST_MACHINE_KEY)
        owner.store.loadMachines()
        for (machine in owner.store.state.value.machines) {
            if (machine.id.startsWith("dev:") && machine.name.startsWith(UX_STAND_IN)) owner.store.removeDeveloperMachine(machine.id)
        }
    }
}

/**
 * A send as the person lives it, in the composed app on the device against the stand-in machine
 * with its write held: the message is in the transcript at once and the field is free; the
 * keyboard goes on purpose; the conversation's own copy takes the place of the phone's, once;
 * a send that is refused gives its words back, ahead of what was typed meanwhile. And the chat
 * is still the same chat after the requests were opened over it.
 */
@RunWith(AndroidJUnit4::class)
class ChatSendUxTest {
    private val rule = createAndroidComposeRule<MainActivity>()

    @get:Rule
    val chain: RuleChain = RuleChain.outerRule(UxCleanStart()).around(rule)

    private lateinit var server: FakeMachineServer
    private var machineId: String? = null

    private val nonce = Integer.toHexString((System.nanoTime() and 0xffffff).toInt())
    private val machineName = "${UX_STAND_IN}ux $nonce"

    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private val app get() = services(instrumentation.targetContext)

    @Before
    fun startServer() {
        server = FakeMachineServer(TOKEN)
    }

    @After
    fun cleanUp() {
        try {
            server.holdWrites?.countDown()
            runBlocking {
                val id = machineId ?: return@runBlocking
                val owner = owner()
                clearConversation(owner, id)
                owner.store.removeDeveloperMachine(id)
            }
        } finally {
            server.close()
        }
    }

    private suspend fun owner(): OwnerSession = withTimeout(UX_WAIT_MS) { app.restoredOwner() }

    private suspend fun addStandIn(): String =
        owner().store.addDeveloperMachine(server.url, TOKEN, machineName).id.also { machineId = it }

    private suspend fun clearConversation(owner: OwnerSession, machineId: String) {
        val delivery = owner.services.delivery
        for (send in delivery.sends.list()) if (send.machineId == machineId) delivery.sends.remove(send.clientMessageId)
        delivery.marks.clear(machineId, FakeMachineServer.SESSION_ID)
        owner.services.drafts.clear(machineId, FakeMachineServer.SESSION_ID)
        owner.kv.remove(attachmentDraftKey(machineId, FakeMachineServer.SESSION_ID))
    }

    private fun openChat(machineId: String) {
        instrumentation.context.startActivity(
            Intent(Intent.ACTION_VIEW, Uri.parse(DeepLink.Chat(machineId, FakeMachineServer.SESSION_ID, "Echo chat").toUri()))
                .setPackage(UX_PACKAGE)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
        waitForText("Hello back.")
        rule.waitUntil("the chat subscribed", UX_WAIT_MS) { server.subscribers > 0 }
    }

    private fun waitForText(text: String, timeoutMs: Long = UX_WAIT_MS) = rule.waitUntil("the text \"$text\" on screen", timeoutMs) {
        rule.onAllNodesWithText(text, substring = true, useUnmergedTree = true).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty()
    }

    private fun waitForNoText(text: String, timeoutMs: Long = UX_WAIT_MS) = rule.waitUntil("the text \"$text\" gone", timeoutMs) {
        rule.onAllNodesWithText(text, substring = true, useUnmergedTree = true).fetchSemanticsNodes(atLeastOneRootRequired = false).isEmpty()
    }

    private fun count(text: String): Int = rule.onAllNodesWithText(text, useUnmergedTree = true).fetchSemanticsNodes().size

    private fun screen(): String = rule.onRoot(useUnmergedTree = true).printToString()

    private fun SemanticsNodeInteraction.editableText(): String? =
        fetchSemanticsNode().config.getOrNull(SemanticsProperties.EditableText)?.text

    private fun composerText(): String? = rule.onNodeWithContentDescription("Message").editableText()

    private fun writes() = server.requests.filter { it.method == "POST" && it.path == "/sessions/write" }

    private fun timelines() = server.requests.count { it.method == "GET" && it.path == "/sessions/timeline" }

    private fun imeBottom(): Int = rule.runOnUiThread {
        ViewCompat.getRootWindowInsets(rule.activity.window.decorView)?.getInsets(WindowInsetsCompat.Type.ime())?.bottom ?: 0
    }

    /** The screen as the person sees it, status bar and keyboard included, into the app's `evidence/` folder. */
    private fun screenshot(name: String) {
        rule.waitForIdle()
        val folder = File(instrumentation.targetContext.getExternalFilesDir(null), "evidence").apply { mkdirs() }
        assertTrue("the screenshot $name was written", UiDevice.getInstance(instrumentation).takeScreenshot(File(folder, name)))
    }

    /** The input type the focused field asked the keyboard for, as the system's own dump says it. */
    private fun focusedInputType(): Int? {
        val dump = UiDevice.getInstance(instrumentation).executeShellCommand("dumpsys input_method")
        val found = Regex("inputType=0x([0-9a-fA-F]+)").findAll(dump).map { it.groupValues[1].toInt(16) }.toList()
        return found.firstOrNull { it != 0 }
    }

    @Test
    fun aSendShowsTheMessageAtOnceKeepsTheFieldAndPutsTheKeyboardAway() = runBlocking {
        val id = addStandIn()
        clearConversation(owner(), id)
        openChat(id)
        val hold = CountDownLatch(1)
        server.holdWrites = hold
        val field = rule.onNodeWithContentDescription("Message")
        field.performTextInput(SENT)
        rule.waitUntil("the keyboard up", UX_WAIT_MS) { imeBottom() > 0 }
        // The composer asks for a keyboard that starts sentences with a capital (TYPE_TEXT_FLAG_CAP_SENTENCES).
        val inputType = focusedInputType()
        assertTrue("the composer's keyboard capitalises sentences: inputType=${inputType?.toString(16)}", inputType != null && inputType and 0x4000 != 0)
        rule.tapSendAtRest(UX_WAIT_MS)
        rule.waitUntil("the write out", UX_WAIT_MS) { writes().size == 1 }

        // The write is held: the message is in the transcript already, said to be on its way.
        waitForText("Sending…")
        assertEquals("the message is drawn once, by the phone: ${screen()}", 1, count(SENT))
        assertEquals("the field is free for the next message", "", composerText())
        field.assertIsEnabled()
        assertTrue("the round button waits", rule.onAllNodesWithContentDescription("Sending").fetchSemanticsNodes().isNotEmpty())
        rule.waitUntil("the keyboard put away by the send", UX_WAIT_MS) { imeBottom() == 0 }
        screenshot("ux-send-on-its-way.png")

        // The next message is drafted while the first is out.
        field.performTextInput(NEXT)
        hold.countDown()
        server.holdWrites = null
        waitForText("pong")
        waitForNoText("Sending…")
        assertEquals("the conversation's copy took the place of the phone's: ${screen()}", 1, count(SENT))
        assertEquals("what was typed meanwhile is still the draft", NEXT, composerText())
        assertEquals("one send is one write", 1, writes().size)
        screenshot("ux-send-landed.png")
    }

    /** A 403 on the write is a failure the person may retry (the machine forbids it), not the provider's rejection. */
    @Test
    fun aForbiddenSendGivesItsWordsBackAheadOfWhatWasTypedSinceWithRetry() = runBlocking {
        val id = addStandIn()
        val owner = owner()
        clearConversation(owner, id)
        openChat(id)
        val hold = CountDownLatch(1)
        server.holdWrites = hold
        server.refuseWritesWith = 403
        val field = rule.onNodeWithContentDescription("Message")
        field.performTextInput(SENT)
        rule.tapSendAtRest(UX_WAIT_MS)
        rule.waitUntil("the write out", UX_WAIT_MS) { writes().size == 1 }
        waitForText("Sending…")
        field.performTextInput(NEXT)
        hold.countDown()
        server.holdWrites = null
        waitForText(FORBIDDEN)
        waitForNoText("Sending…")
        rule.waitUntil("the words back in the field: ${composerText()}", UX_WAIT_MS) { composerText() == "$SENT\n\n$NEXT" }
        assertEquals("a failed send is said with the way to try again: ${screen()}", 1, count("Retry"))
        assertEquals("nothing of it stays in the transcript: ${screen()}", 0, count(SENT))
        SystemClock.sleep(600)
        assertEquals("and the stored draft holds both", "$SENT\n\n$NEXT", owner.services.drafts.get(id, FakeMachineServer.SESSION_ID))
        assertEquals("the forbidden send is one write, never repeated", 1, writes().size)
        screenshot("ux-send-forbidden.png")
    }

    /** The provider refuses the message (the write command's declared SessionWriteRefused): a rejection, under its reason. */
    @Test
    fun aRejectedSendGivesItsWordsBackUnderItsReason() = runBlocking {
        val id = addStandIn()
        val owner = owner()
        clearConversation(owner, id)
        openChat(id)
        val hold = CountDownLatch(1)
        server.holdWrites = hold
        server.declareWriteFailure = "SessionWriteRefused"
        val field = rule.onNodeWithContentDescription("Message")
        field.performTextInput(SENT)
        rule.tapSendAtRest(UX_WAIT_MS)
        rule.waitUntil("the write out", UX_WAIT_MS) { writes().size == 1 }
        waitForText("Sending…")
        assertEquals("the field is free while the write is out", "", composerText())
        hold.countDown()
        server.holdWrites = null
        waitForText("Not delivered: ${FakeMachineServer.DECLARED_REASON}")
        waitForNoText("Sending…")
        rule.waitUntil("the rejected words back in the field: ${composerText()}", UX_WAIT_MS) { composerText() == SENT }
        assertEquals("the field alone holds it, nothing of it stays in the transcript: ${screen()}", 1, count(SENT))
        assertEquals("a rejection is not a failure to retry: ${screen()}", 0, count("Retry"))
        SystemClock.sleep(600)
        assertEquals("and the stored draft holds it", SENT, owner.services.drafts.get(id, FakeMachineServer.SESSION_ID))
        assertEquals("the rejected send is one write, never repeated", 1, writes().size)
        screenshot("ux-send-rejected.png")
    }

    @Test
    fun theRequestsOpenedOverAChatLeaveItTheSameChat() = runBlocking {
        val id = addStandIn()
        clearConversation(owner(), id)
        openChat(id)
        val read = timelines()
        rule.onNode(hasContentDescription("Requests,", substring = true)).performClick()
        waitForText("Open chat")
        // The list says whose request it is, and the way back in is the chat it came from.
        rule.onNodeWithText("Open chat").performClick()
        waitForText("Hello back.")
        rule.waitForIdle()
        SystemClock.sleep(500)
        assertEquals("the conversation was not read again", read, timelines())
        assertEquals("and its subscription never left", 1, server.subscribers)
        assertEquals("one chat on screen, not a second over the list", 1, rule.onAllNodesWithContentDescription("Message").fetchSemanticsNodes().size)
    }

    @Test
    fun retryOnAMachineThatDoesNotAnswerReachesItNowAndTheChatIsLiveAgain() = runBlocking {
        val id = addStandIn()
        clearConversation(owner(), id)
        openChat(id)
        server.pushDown = true
        server.dropPush()
        waitForText("Not reachable: $machineName is not answering.", timeoutMs = 30_000)
        // Left alone, the phone tries again by itself, each time after a longer wait (250 ms
        // doubled per attempt, halved at most by the jitter, capped at 10 s). Once six attempts
        // were refused the seventh is 5 s away at the least: a hello sooner than that is Retry's.
        rule.waitUntil("six automatic attempts refused", 60_000) { server.pushRefusals.get() >= 6 }
        screenshot("ux-not-reachable.png")
        val hellos = server.helloTokens.size
        server.pushDown = false
        val tapped = SystemClock.elapsedRealtime()
        rule.onNodeWithText("Retry").performClick()
        rule.waitUntil("a hello on a new connection", 30_000) { server.helloTokens.size > hellos }
        val took = SystemClock.elapsedRealtime() - tapped
        assertTrue("Retry connected at once, not at the backoff's next attempt: the hello came $took ms after the tap", took < 3_000)
        waitForNoText("Not reachable", timeoutMs = 5_000)
        rule.waitUntil("the conversation subscribed on the new connection", UX_WAIT_MS) { server.subscribers == 1 }
        // Live again: a message goes and its answer arrives on the stream.
        rule.onNodeWithContentDescription("Message").performTextInput(SENT)
        rule.tapSendAtRest(UX_WAIT_MS)
        waitForText("pong")
        assertEquals("one write", 1, writes().size)
        assertEquals("the message once", 1, count(SENT))
    }

    @Test
    fun aLinkToOneRequestBringsItsCardAndRingsIt() = runBlocking {
        val id = addStandIn()
        clearConversation(owner(), id)
        instrumentation.context.startActivity(
            Intent(Intent.ACTION_VIEW, Uri.parse(DeepLink.Requests(id, FakeMachineServer.REQUEST_ID).toUri()))
                .setPackage(UX_PACKAGE)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
        waitForText("Run ./gradlew test")
        // The list says whose request it is, by the session's title and its workspace.
        waitForText("Echo chat · Scratch")
        rule.waitUntil("the linked request ringed", UX_WAIT_MS) {
            rule.onAllNodesWithTag("request-highlighted").fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty()
        }
        screenshot("ux-request-linked.png")
        rule.waitUntil("the ring gone after its moment", UX_WAIT_MS) {
            rule.onAllNodesWithTag("request-highlighted").fetchSemanticsNodes(atLeastOneRootRequired = false).isEmpty()
        }
    }

    @Test
    fun aHalfFilledFormIsStillHalfFilledAfterTheChatWasLeft() = runBlocking {
        val id = addStandIn()
        val owner = owner()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
        try {
            fun chat() = ChatSession(owner, id, FakeMachineServer.SESSION_ID, app.files, scope, { true }, {})
            val draft = FormDraft(fields = mapOf("n" to FormField(words = "3")), step = 1)
            val first = withContext(Dispatchers.Main) { chat().also { it.changeForm("f1") { draft } } }
            withContext(Dispatchers.Main) { first.close() }
            // Left for good and opened again: another session over the same conversation.
            val second = withContext(Dispatchers.Main) { chat() }
            assertEquals(mapOf("f1" to draft), second.state.value.forms)
            // Another conversation of the same owner sees none of it.
            val other = withContext(Dispatchers.Main) { ChatSession(owner, id, "another-session", app.files, scope, { true }, {}) }
            assertTrue(other.state.value.forms.isEmpty())
            withContext(Dispatchers.Main) { second.changeForm("f1") { FormDraft() } }
        } finally {
            scope.cancel()
        }
    }

    private companion object {
        const val TOKEN = "test-token"
        const val SENT = "ship it today"
        const val NEXT = "and tag it"
        const val FORBIDDEN = "This device may not write to that session."
    }
}
