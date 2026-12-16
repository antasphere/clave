package com.clave.android

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.clave.android.fake.FakeMachineServer
import com.clave.android.ui.ChatSession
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
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * A send of unknown outcome is on its card, never in the field. The machine may already hold the
 * message: a field that showed its text again would let the person send it a second time by
 * hand, without knowing, once a later check finds it delivered and the card leaves. So the
 * field and the draft store keep only what the person typed since; the card holds the message,
 * "Send again" sends that message and nothing else, and when the message turns out refused
 * its text comes back to the field, since it then never arrived.
 *
 * ChatSession is driven directly against the stand-in with the write held. A process death is a
 * new owner session over the same stores (a new store and delivery controller), and a fresh
 * chat session reading them.
 */
@RunWith(AndroidJUnit4::class)
class UnknownSendSettledTest {
    private lateinit var server: FakeMachineServer
    private var machineId: String? = null
    private val app get() = services(InstrumentationRegistry.getInstrumentation().targetContext)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val nonce = Integer.toHexString((System.nanoTime() and 0xffffff).toInt())

    @Before fun start() { server = FakeMachineServer("test-token") }

    @After fun stop() {
        server.holdWrites?.countDown()
        runBlocking {
            val owner = owner()
            machineId?.let { id ->
                clear(owner, id)
                owner.store.removeDeveloperMachine(id)
            }
        }
        scope.cancel()
        server.close()
    }

    private suspend fun owner(): OwnerSession = withTimeout(WAIT_MS) { app.restoredOwner() }

    private suspend fun clear(owner: OwnerSession, id: String) {
        val delivery = owner.services.delivery
        for (send in delivery.sends.list()) if (send.machineId == id) delivery.sends.remove(send.clientMessageId)
        delivery.marks.clear(id, FakeMachineServer.SESSION_ID)
        owner.services.drafts.clear(id, FakeMachineServer.SESSION_ID)
        owner.kv.remove(attachmentDraftKey(id, FakeMachineServer.SESSION_ID))
    }

    private fun writes() = server.requests.filter { it.method == "POST" && it.path == "/sessions/write" }

    private fun textOf(write: Int): String = JSONObject(writes()[write].body).getJSONObject("input").getString("text")

    private suspend fun stored(owner: OwnerSession, id: String): String = owner.services.drafts.get(id, FakeMachineServer.SESSION_ID)

    private suspend fun chat(owner: OwnerSession, id: String): ChatSession = withContext(Dispatchers.Main) {
        ChatSession(owner, id, FakeMachineServer.SESSION_ID, app.files, scope, { true }, {}).also { it.open() }
    }

    /**
     * Sends [SENT] with the write held, types [typedSince] meanwhile, and lets the write end
     * unknown (the server declares it cannot say whether the message arrived). Answers the chat
     * once the send has ended with its choice owed; where the message and the typed words then
     * are is each test's own to say.
     */
    private suspend fun sendOfUnknownOutcome(owner: OwnerSession, typedSince: String, thenDeleted: Boolean = false): Pair<String, ChatSession> {
        val id = owner.store.addDeveloperMachine(server.url, "test-token", "Stand-in unknown $nonce").id.also { machineId = it }
        clear(owner, id)
        val hold = CountDownLatch(1)
        server.holdWrites = hold
        server.declareWriteFailure = "SessionWriteUnknown"
        val chat = chat(owner, id)
        withTimeout(WAIT_MS) { while (server.subscribers == 0) delay(20) }
        withContext(Dispatchers.Main) {
            chat.setDraft(SENT)
            chat.send()
        }
        withTimeout(WAIT_MS) { while (writes().isEmpty()) delay(5) }
        if (typedSince.isNotEmpty()) {
            withContext(Dispatchers.Main) { chat.setDraft(typedSince) }
            delay(DRAFT_DEBOUNCE_MS + 300)
        }
        if (thenDeleted) {
            withContext(Dispatchers.Main) { chat.setDraft("") }
            delay(DRAFT_DEBOUNCE_MS + 300)
            // The write is still out and the field empty by the send's doing: a process that dies now
            // finds the message's text in the store, beside its card, as when nothing was typed.
            assertEquals("the store holds the text on its way while the write is out", SENT, stored(owner, id))
        }
        hold.countDown()
        server.holdWrites = null
        withTimeout(WAIT_MS) { while (chat.state.value.sending) delay(10) }
        delay(DRAFT_DEBOUNCE_MS + 300)
        server.declareWriteFailure = null
        val state = chat.state.value
        assertNotNull("the choice is owed", state.unknownSend)
        assertEquals("the card holds the message", SENT, state.unknownSend?.text)
        assertNull("nothing is drawn as on its way any more", state.pending)
        assertEquals("one write so far", 1, writes().size)
        return id to chat
    }

    /** The machine turns out to hold the message: the next connection's check says so, and the card leaves. */
    private suspend fun foundDelivered(chat: ChatSession) {
        server.accept(chat.state.value.unknownSend!!.clientMessageId)
        withContext(Dispatchers.Main) { chat.retryConnection() }
        withTimeout(30_000) { while (chat.state.value.unknownSend != null) delay(20) }
        delay(DRAFT_DEBOUNCE_MS + 500)
    }

    @Test
    fun whileTheOutcomeIsUnknownTheMessageIsOnItsCardAndNotInTheField() = runBlocking {
        val owner = owner()
        val (id, chat) = sendOfUnknownOutcome(owner, TYPED)
        assertEquals("the field holds only what was typed since", TYPED, chat.state.value.draft)
        assertEquals("and so does the draft store", TYPED, stored(owner, id))
        withContext(Dispatchers.Main) { chat.close() }
        delay(DRAFT_DEBOUNCE_MS + 300)
        assertEquals("leaving the chat keeps it so", TYPED, stored(owner, id))
    }

    @Test
    fun whileTheOutcomeIsUnknownAndNothingWasTypedTheFieldAndTheStoreAreEmpty() = runBlocking {
        val owner = owner()
        val (id, chat) = sendOfUnknownOutcome(owner, "")
        assertEquals("", chat.state.value.draft)
        assertEquals("", stored(owner, id))
        withContext(Dispatchers.Main) { chat.close() }
    }

    @Test
    fun whileTheOutcomeIsUnknownAFieldTypedInAndEmptiedLeavesNothingInTheStore() = runBlocking {
        val owner = owner()
        val (id, chat) = sendOfUnknownOutcome(owner, TYPED, thenDeleted = true)
        assertEquals("", chat.state.value.draft)
        assertEquals("the message is on its card, and no longer in the store", "", stored(owner, id))
        withContext(Dispatchers.Main) { chat.close() }
    }

    @Test
    fun aSendFoundDeliveredLeavesNothingOfItToSendAgainAndKeepsWhatWasTypedSince() = runBlocking {
        val owner = owner()
        val (id, chat) = sendOfUnknownOutcome(owner, TYPED)
        foundDelivered(chat)
        val state = chat.state.value
        assertEquals("the field holds only what was typed since", TYPED, state.draft)
        assertEquals("and so does the draft store", TYPED, stored(owner, id))
        assertNull("no notice is left", state.deliveryMark)
        assertEquals("the check wrote nothing", 1, writes().size)
        // The next Send is the new words alone: the delivered message does not go a second time.
        withContext(Dispatchers.Main) { chat.send() }
        withTimeout(WAIT_MS) { while (writes().size < 2 || chat.state.value.sending) delay(10) }
        assertEquals(TYPED, textOf(1))
        assertEquals(2, writes().size)
        withContext(Dispatchers.Main) { chat.close() }
    }

    @Test
    fun aSendFoundDeliveredWithNothingTypedLeavesAnEmptyFieldAndStore() = runBlocking {
        val owner = owner()
        val (id, chat) = sendOfUnknownOutcome(owner, "")
        foundDelivered(chat)
        val state = chat.state.value
        assertEquals("", state.draft)
        assertEquals("", stored(owner, id))
        assertNull(state.deliveryMark)
        assertEquals(1, writes().size)
        withContext(Dispatchers.Main) { chat.close() }
    }

    @Test
    fun afterAProcessDeathTheStoreHoldsOnlyWhatWasTypedSinceAndTheCardTheMessage() = runBlocking {
        val before = owner()
        val (id, first) = sendOfUnknownOutcome(before, TYPED)
        withContext(Dispatchers.Main) { first.close() }
        delay(DRAFT_DEBOUNCE_MS + 300)
        // The process dies: a new owner session, a new store and controller, over the same stores.
        app.rebuildAuth()
        val owner = owner()
        assertNotSame("a new owner session over the same stores", before, owner)
        val chat = chat(owner, id)
        withTimeout(WAIT_MS) { while (chat.state.value.unknownSend == null) delay(20) }
        delay(500)
        assertEquals("the card is back from the ledger", SENT, chat.state.value.unknownSend?.text)
        assertEquals("the field is what the store held", TYPED, chat.state.value.draft)
        // The new connection's check finds the message delivered.
        server.accept(chat.state.value.unknownSend!!.clientMessageId)
        withContext(Dispatchers.Main) { chat.retryConnection() }
        withTimeout(30_000) { while (chat.state.value.unknownSend != null) delay(20) }
        delay(DRAFT_DEBOUNCE_MS + 500)
        assertEquals(TYPED, chat.state.value.draft)
        assertEquals(TYPED, stored(owner, id))
        assertNull(chat.state.value.deliveryMark)
        assertEquals("still one write", 1, writes().size)
        withContext(Dispatchers.Main) { chat.close() }
    }

    @Test
    fun sendAgainSendsTheMessageOnTheCardAndNotWhatWasTypedSince() = runBlocking {
        val owner = owner()
        val (id, chat) = sendOfUnknownOutcome(owner, TYPED)
        withContext(Dispatchers.Main) { chat.resend() }
        withTimeout(30_000) { while (writes().size < 2 || chat.state.value.sending) delay(10) }
        delay(DRAFT_DEBOUNCE_MS + 300)
        assertEquals("the second write is the message, as the card said it", SENT, textOf(1))
        assertEquals(2, writes().size)
        assertNull("the choice was made", chat.state.value.unknownSend)
        assertEquals("what was typed since is still the draft", TYPED, chat.state.value.draft)
        assertEquals(TYPED, stored(owner, id))
        withContext(Dispatchers.Main) { chat.close() }
    }

    @Test
    fun discardDropsTheMessageAndKeepsWhatWasTypedSince() = runBlocking {
        val owner = owner()
        val (id, chat) = sendOfUnknownOutcome(owner, TYPED)
        withContext(Dispatchers.Main) { chat.discard() }
        withTimeout(30_000) { while (chat.state.value.unknownSend != null) delay(20) }
        delay(DRAFT_DEBOUNCE_MS + 300)
        assertEquals(TYPED, chat.state.value.draft)
        assertEquals(TYPED, stored(owner, id))
        assertNull(chat.state.value.deliveryMark)
        assertEquals("nothing more was written", 1, writes().size)
        withContext(Dispatchers.Main) { chat.close() }
    }

    @Test
    fun aSendFoundRefusedGivesItsTextBackAheadOfWhatWasTypedSince() = runBlocking {
        val owner = owner()
        val (id, chat) = sendOfUnknownOutcome(owner, TYPED)
        // It never arrived: the machine's record says the provider refused it.
        server.reject(chat.state.value.unknownSend!!.clientMessageId)
        withContext(Dispatchers.Main) { chat.retryConnection() }
        withTimeout(30_000) { while (chat.state.value.unknownSend != null) delay(20) }
        delay(DRAFT_DEBOUNCE_MS + 500)
        val state = chat.state.value
        assertEquals(DeliveryMark.Kind.Rejected, state.deliveryMark?.kind)
        assertEquals(FakeMachineServer.DECLARED_REASON, state.deliveryMark?.reason)
        assertEquals("$SENT\n\n$TYPED", state.draft)
        assertEquals("$SENT\n\n$TYPED", stored(owner, id))
        assertEquals("the check wrote nothing", 1, writes().size)
        withContext(Dispatchers.Main) { chat.close() }
    }

    @Test
    fun aSendFoundRefusedWhileNoChatIsOpenIsGivenBackToTheStore() = runBlocking {
        val before = owner()
        val (id, first) = sendOfUnknownOutcome(before, TYPED)
        val sent = first.state.value.unknownSend!!.clientMessageId
        withContext(Dispatchers.Main) { first.close() }
        delay(DRAFT_DEBOUNCE_MS + 300)
        app.rebuildAuth()
        val owner = owner()
        // No chat is open: the machine's connection alone runs the check.
        server.reject(sent)
        owner.store.loadMachines()
        owner.store.connect(id)
        withTimeout(30_000) { while (owner.services.delivery.sends.list().any { it.clientMessageId == sent }) delay(20) }
        delay(300)
        assertEquals("the refused text is back in the store, ahead of what was typed since", "$SENT\n\n$TYPED", stored(owner, id))
        val chat = chat(owner, id)
        withTimeout(WAIT_MS) { while (chat.state.value.deliveryMark == null) delay(20) }
        delay(300)
        assertEquals("$SENT\n\n$TYPED", chat.state.value.draft)
        assertEquals(DeliveryMark.Kind.Rejected, chat.state.value.deliveryMark?.kind)
        assertEquals(1, writes().size)
        withContext(Dispatchers.Main) { chat.close() }
    }

    private companion object {
        const val WAIT_MS = 15_000L
        const val SENT = "precious words"
        const val TYPED = "and more"
    }
}
