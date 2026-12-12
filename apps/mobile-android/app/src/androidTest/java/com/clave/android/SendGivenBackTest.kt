package com.clave.android

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.clave.android.fake.FakeMachineServer
import com.clave.android.ui.ChatSession
import com.clave.android.ui.ChatSessionState
import com.clave.android.ui.DRAFT_DEBOUNCE_MS
import com.clave.core.chat.DeliveryMark
import com.clave.core.chat.attachmentDraftKey
import java.util.concurrent.CountDownLatch
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * A send that did not land gives its text back to the field, and the draft store holds what the
 * field then shows, whatever the person did in the field while the write was out. The store is
 * what a process that dies keeps: a field that shows the words over a store that holds none
 * loses a failed message silently, and leaves "Send again" with nothing to send.
 *
 * One test per way a send does not land, each naming the answer that makes it: the machine
 * forbids the write (403, a failure the person may retry), the provider refuses the message (a
 * declared SessionWriteRefused, a rejection with its reason), the server cannot say whether it
 * arrived (a declared SessionWriteUnknown, the choice to send again or discard). ChatSession is
 * driven directly against the stand-in with the write held.
 */
@RunWith(AndroidJUnit4::class)
class SendGivenBackTest {
    private lateinit var server: FakeMachineServer
    private var machineId: String? = null
    private val app get() = services(InstrumentationRegistry.getInstrumentation().targetContext)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val nonce = Integer.toHexString((System.nanoTime() and 0xffffff).toInt())

    @Before fun start() { server = FakeMachineServer("test-token") }

    @After fun stop() {
        server.holdWrites?.countDown()
        runBlocking {
            val owner = withTimeout(WAIT_MS) { app.restoredOwner() }
            machineId?.let { id ->
                clear(owner, id)
                owner.store.removeDeveloperMachine(id)
            }
        }
        scope.cancel()
        server.close()
    }

    private suspend fun clear(owner: OwnerSession, id: String) {
        val delivery = owner.services.delivery
        for (send in delivery.sends.list()) if (send.machineId == id) delivery.sends.remove(send.clientMessageId)
        delivery.marks.clear(id, FakeMachineServer.SESSION_ID)
        owner.services.drafts.clear(id, FakeMachineServer.SESSION_ID)
        owner.kv.remove(attachmentDraftKey(id, FakeMachineServer.SESSION_ID))
    }

    private fun writes() = server.requests.count { it.method == "POST" && it.path == "/sessions/write" }

    /** What the person does in the field while the write is out. */
    private enum class Meanwhile {
        Nothing,

        /** Typed, then deleted, each long enough before the send's end to reach the draft store. */
        TypedThenDeleted,

        /** Typed and stored, then deleted as the send ends: the deletion never reaches the store by itself. */
        TypedThenDeletedAtTheEnd,
        TypedAndKept,
    }

    /**
     * Sends [TEXT] with the write held, does [meanwhile] in the field, lets the write answer as the
     * stand-in was told to, and answers the session's state once the send has ended, having
     * checked that the field and the store hold the same given-back text.
     */
    private suspend fun sendThatDoesNotLand(meanwhile: Meanwhile): ChatSessionState {
        val owner = withTimeout(WAIT_MS) { app.restoredOwner() }
        val id = owner.store.addDeveloperMachine(server.url, "test-token", "Stand-in given back $nonce").id.also { machineId = it }
        clear(owner, id)
        val hold = CountDownLatch(1)
        server.holdWrites = hold
        val chat = withContext(Dispatchers.Main) {
            ChatSession(owner, id, FakeMachineServer.SESSION_ID, app.files, scope, { true }, {}).also { it.open() }
        }
        withTimeout(WAIT_MS) { while (server.subscribers == 0) delay(20) }
        withContext(Dispatchers.Main) {
            chat.setDraft(TEXT)
            chat.send()
        }
        withTimeout(WAIT_MS) { while (writes() == 0) delay(5) }
        assertEquals("the field is free while the write is out", "", chat.state.value.draft)
        assertEquals("the message is the one on its way", TEXT, chat.state.value.pending?.text)
        if (meanwhile != Meanwhile.Nothing) {
            // Long enough between the two for each to reach the draft store by itself.
            withContext(Dispatchers.Main) { chat.setDraft(SINCE) }
            delay(DRAFT_DEBOUNCE_MS + 300)
            if (meanwhile == Meanwhile.TypedThenDeleted) {
                withContext(Dispatchers.Main) { chat.setDraft("") }
                delay(DRAFT_DEBOUNCE_MS + 300)
                // The field is empty by the send's doing, not the person's: a process that dies now
                // must find the message's text, for the choice its unknown outcome will be.
                assertEquals("the store holds the text on its way while the write is out", TEXT, owner.services.drafts.get(id, FakeMachineServer.SESSION_ID))
            }
            if (meanwhile == Meanwhile.TypedThenDeletedAtTheEnd) withContext(Dispatchers.Main) { chat.setDraft("") }
        }
        hold.countDown()
        server.holdWrites = null
        withTimeout(WAIT_MS) { while (chat.state.value.sending) delay(10) }
        delay(DRAFT_DEBOUNCE_MS + 300)
        val state = chat.state.value
        val given = if (meanwhile == Meanwhile.TypedAndKept) "$TEXT\n\n$SINCE" else TEXT
        assertEquals("the field holds the text given back", given, state.draft)
        assertEquals("and the draft store holds what the field shows", given, owner.services.drafts.get(id, FakeMachineServer.SESSION_ID))
        assertNull("nothing of it is still drawn as on its way", state.pending)
        assertEquals("one send is one write, never repeated", 1, writes())
        withContext(Dispatchers.Main) { chat.close() }
        delay(DRAFT_DEBOUNCE_MS + 300)
        assertEquals("leaving the chat keeps it stored", given, owner.services.drafts.get(id, FakeMachineServer.SESSION_ID))
        return state
    }

    private fun forbid() { server.refuseWritesWith = 403 }

    private fun refuse() { server.declareWriteFailure = "SessionWriteRefused" }

    private fun cannotSay() { server.declareWriteFailure = "SessionWriteUnknown" }

    /** The machine forbids the write: a failure, said with the way to try again. */
    private fun assertFailed(state: ChatSessionState) {
        assertEquals(FORBIDDEN, state.error)
        assertTrue("a failed send can be retried", state.errorRetry)
        assertNull("no choice is owed", state.unknownSend)
    }

    /** The provider refuses the message: a rejection, its reason kept as the delivery's mark. */
    private fun assertRejected(state: ChatSessionState) {
        assertEquals(DeliveryMark.Kind.Rejected, state.deliveryMark?.kind)
        assertEquals(FakeMachineServer.DECLARED_REASON, state.deliveryMark?.reason)
        assertNull("no choice is owed", state.unknownSend)
    }

    /** The server cannot say whether it arrived: the choice to send again or discard. */
    private fun assertUnknown(state: ChatSessionState) {
        assertNotNull("the choice is owed", state.unknownSend)
        assertEquals(TEXT, state.unknownSend?.text)
    }

    @Test
    fun aForbiddenSendGivesItsTextBackToTheFieldAndTheStore() = runBlocking {
        forbid()
        assertFailed(sendThatDoesNotLand(Meanwhile.Nothing))
    }

    @Test
    fun aForbiddenSendIsStoredAgainAfterTheFieldWasTypedInAndEmptied() = runBlocking {
        forbid()
        assertFailed(sendThatDoesNotLand(Meanwhile.TypedThenDeleted))
    }

    @Test
    fun aForbiddenSendIsStoredAgainWhenTheFieldWasEmptiedAsItEnded() = runBlocking {
        forbid()
        assertFailed(sendThatDoesNotLand(Meanwhile.TypedThenDeletedAtTheEnd))
    }

    @Test
    fun aRejectedSendGivesItsTextBackToTheFieldAndTheStore() = runBlocking {
        refuse()
        assertRejected(sendThatDoesNotLand(Meanwhile.Nothing))
    }

    @Test
    fun aRejectedSendIsStoredAgainAfterTheFieldWasTypedInAndEmptied() = runBlocking {
        refuse()
        assertRejected(sendThatDoesNotLand(Meanwhile.TypedThenDeleted))
    }

    @Test
    fun aRejectedSendIsStoredAgainWhenTheFieldWasEmptiedAsItEnded() = runBlocking {
        refuse()
        assertRejected(sendThatDoesNotLand(Meanwhile.TypedThenDeletedAtTheEnd))
    }

    @Test
    fun aRejectedSendGoesBackAheadOfWhatWasTypedSince() = runBlocking {
        refuse()
        assertRejected(sendThatDoesNotLand(Meanwhile.TypedAndKept))
    }

    @Test
    fun aSendOfUnknownOutcomeGivesItsTextBackToTheFieldAndTheStore() = runBlocking {
        cannotSay()
        assertUnknown(sendThatDoesNotLand(Meanwhile.Nothing))
    }

    @Test
    fun aSendOfUnknownOutcomeIsStoredAgainAfterTheFieldWasTypedInAndEmptied() = runBlocking {
        cannotSay()
        assertUnknown(sendThatDoesNotLand(Meanwhile.TypedThenDeleted))
    }

    @Test
    fun aSendOfUnknownOutcomeIsStoredAgainWhenTheFieldWasEmptiedAsItEnded() = runBlocking {
        cannotSay()
        assertUnknown(sendThatDoesNotLand(Meanwhile.TypedThenDeletedAtTheEnd))
    }

    private companion object {
        const val WAIT_MS = 15_000L
        const val TEXT = "precious words"
        const val SINCE = "x"
        const val FORBIDDEN = "This device may not write to that session."
    }
}
