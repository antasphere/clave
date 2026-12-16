package com.clave.android

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.clave.android.fake.FakeMachineServer
import com.clave.android.ui.ChatSession
import com.clave.android.ui.DRAFT_DEBOUNCE_MS
import com.clave.core.chat.attachmentDraftKey
import com.clave.core.state.RestartOutcome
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
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The phone's own message waiting in the agent's list, across a process death (PRDCT-6331): a new
 * owner session over the same stores (a new store and delivery controller) and a fresh chat find
 * the message still waiting, and when the session hands it back while no process listened, the
 * words come back once, in the field and the draft store, ahead of what was typed. And a chat's
 * own restart subscribes it afresh exactly once, counted on the chat itself.
 *
 * ChatSession is driven directly against the stand-in, as UnknownSendSettledTest drives it.
 */
@RunWith(AndroidJUnit4::class)
class WaitingAcrossDeathTest {
    private lateinit var server: FakeMachineServer
    private var machineId: String? = null
    private val app get() = services(InstrumentationRegistry.getInstrumentation().targetContext)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val nonce = Integer.toHexString((System.nanoTime() and 0xffffff).toInt())

    @Before fun start() {
        server = FakeMachineServer("test-token")
    }

    @After fun stop() {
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

    private suspend fun chat(owner: OwnerSession, id: String): ChatSession = withContext(Dispatchers.Main) {
        ChatSession(owner, id, FakeMachineServer.SESSION_ID, app.files, scope, { true }, {}).also { it.open() }
    }

    private suspend fun until(what: String, check: suspend () -> Boolean) {
        try {
            withTimeout(WAIT_MS) { while (!check()) delay(20) }
        } catch (e: kotlinx.coroutines.TimeoutCancellationException) {
            throw AssertionError("timed out waiting for $what", e)
        }
    }

    private fun userWrites() = server.requests.filter { it.method == "POST" && it.path == "/sessions/write" }
        .map { JSONObject(it.body).getJSONObject("input") }.filter { it.optString("type") == "user_message" }

    private suspend fun stored(owner: OwnerSession, id: String) = owner.services.drafts.get(id, FakeMachineServer.SESSION_ID)

    @Test
    fun aWaitingMessageHandedBackWhileTheProcessWasDeadComesBackOnceInTheFieldAndTheDraft() = runBlocking {
        val before = owner()
        val id = before.store.addDeveloperMachine(server.url, "test-token", "Stand-in waiting $nonce").id.also { machineId = it }
        clear(before, id)
        server.queueWrites = true
        val first = chat(before, id)
        until("the chat subscribed") { server.subscribers > 0 }
        withContext(Dispatchers.Main) {
            first.setDraft(SENT)
            first.send()
        }
        until("the message waiting, its send settled") {
            !first.state.value.sending && before.services.delivery.sends.list().singleOrNull()?.waiting == true
        }
        withContext(Dispatchers.Main) { first.setDraft(TYPED) }
        delay(DRAFT_DEBOUNCE_MS + 300)
        assertEquals(TYPED, stored(before, id))

        // The process dies; meanwhile the Mac withdraws the message and nobody hears it.
        withContext(Dispatchers.Main) { first.close() }
        app.rebuildAuth()
        server.withdrawAsTheMac("q-1")

        val owner = owner()
        owner.store.loadMachines()
        assertTrue("still waiting in the stores the new process reads", owner.services.delivery.sends.list().single().waiting)
        val chat = chat(owner, id)
        until("the words back in the field") { chat.state.value.draft == "$SENT\n\n$TYPED" }
        until("the ledger settled") { owner.services.delivery.sends.list().isEmpty() }
        delay(DRAFT_DEBOUNCE_MS + 300)
        assertEquals("once, ahead of what was typed", "$SENT\n\n$TYPED", chat.state.value.draft)
        assertEquals("$SENT\n\n$TYPED", stored(owner, id))
        assertEquals("no card", null, chat.state.value.unknownSend)
        assertEquals("one write per message", 1, userWrites().size)
        withContext(Dispatchers.Main) { chat.close() }
    }

    @Test
    fun anOwnRestartSubscribesTheChatAfreshExactlyOnce() = runBlocking {
        val owner = owner()
        val id = owner.store.addDeveloperMachine(server.url, "test-token", "Stand-in restart $nonce").id.also { machineId = it }
        clear(owner, id)
        val chat = chat(owner, id)
        until("the chat subscribed") { server.subscribers > 0 }
        val before = server.subscribes.get()
        val outcome = owner.store.restartSession(id, FakeMachineServer.SESSION_ID, onlyIfStopped = false)
        assertTrue(outcome is RestartOutcome.Restarted)
        // What ChatRoute does with an own restart's answer.
        withContext(Dispatchers.Main) { chat.resubscribe() }
        // The stand-in published the restart's event before it answered: once the chat has heard it,
        // any subscription it would make of its own has been counted.
        until("the restart's event heard by the chat") { chat.restartsHeard == 1 }
        until("the fresh subscription acknowledged") { server.subscribes.get() > before }
        assertEquals("one restart, one fresh subscription", 1, chat.resubscribes)
        assertEquals(before + 1, server.subscribes.get())
        withContext(Dispatchers.Main) { chat.close() }
    }

    private companion object {
        const val WAIT_MS = 20_000L
        const val SENT = "queued from the phone"
        const val TYPED = "typed since"
    }
}
