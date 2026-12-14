package com.clave.core.chat

import com.clave.core.contract.WriteAnswer
import com.clave.core.contract.WriteAnswerStatus
import com.clave.core.contract.WriteStatus
import com.clave.core.contract.WriteStatusKind
import com.clave.core.ports.Clock
import com.clave.core.ports.MemoryKeyValueStore
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A phone's message the machine holds in its agent's waiting list (PRDCT-4566, PRDCT-6331): the
 * server answers `pending` until the agent takes it or hands it back. The machine has it, so the
 * send never runs down into "Delivery unknown", never holds the conversation, and stays in the
 * ledger, marked waiting, until the agent takes it (sent) or hands it back (rejected: its own end
 * gives it back to the draft store once). One write per message, whatever happens.
 */
class WaitingSendTest {
    private class Env(val kv: MemoryKeyValueStore = MemoryKeyValueStore()) {
        val drafts = Drafts(kv)
        val delivery = DeliveryController(UnknownSends(kv), DeliveryMarks(kv), drafts, kv, Clock { 42 })
    }

    private val send = UnknownSend("m", "s", "m-000000000000000000000001", "Also the tests", 1, draftText = "Also the tests")

    private class Ports(
        val write: () -> WriteAnswer = { WriteAnswer(WriteAnswerStatus.Pending) },
        val status: () -> WriteStatus = { WriteStatus(WriteStatusKind.Pending) },
        var waiting: Boolean = true,
    ) : SendPorts {
        var writes = 0
        var asks = 0
        var clock = 0L
        override suspend fun write(clientMessageId: String): WriteAnswer {
            writes++
            return write()
        }
        override suspend fun status(clientMessageId: String): WriteStatus {
            asks++
            return status()
        }
        override suspend fun sleep(ms: Long) { clock += ms }
        override fun now(): Long = clock
        override suspend fun waits(clientMessageId: String): Boolean = waiting
    }

    private suspend fun Env.sendWaiting(ports: Ports = Ports()): SendOutcome {
        delivery.begin(send)
        return delivery.finish(send, sendMessage(send.clientMessageId, ports))
    }

    @Test
    fun `a pending write the waiting list names is the machine's at once, never unknown`() = runTest {
        val env = Env()
        val ports = Ports()
        assertEquals(SendOutcome.Waiting(send.clientMessageId), env.sendWaiting(ports))
        assertEquals("one write", 1, ports.writes)
        assertEquals("nothing asked: the list said it", 0, ports.asks)
        val entry = env.delivery.sends.list().single()
        assertTrue("kept, marked waiting", entry.waiting)
        assertNull("no 'not confirmed' mark, so no card", env.delivery.marks.get("m", "s"))
        assertNull("the conversation takes new messages", env.delivery.unsettled("m", "s"))
    }

    @Test
    fun `a pending answer the list names only later stops the asking then, before the budget runs out`() = runTest {
        val env = Env()
        val ports = Ports(waiting = false)
        var asked = 0
        val late = object : SendPorts by ports {
            override suspend fun status(clientMessageId: String): WriteStatus {
                if (++asked == 3) ports.waiting = true
                return ports.status(clientMessageId)
            }
        }
        env.delivery.begin(send)
        val outcome = env.delivery.finish(send, sendMessage(send.clientMessageId, late))
        assertEquals(SendOutcome.Waiting(send.clientMessageId), outcome)
        assertEquals(1, ports.writes)
        assertTrue("well inside the minute: ${ports.clock} ms", ports.clock < 60_000)
    }

    @Test
    fun `a pending answer no waiting list names still runs the budget down into unknown`() = runTest {
        val env = Env()
        val outcome = env.sendWaiting(Ports(waiting = false))
        assertTrue(outcome is SendOutcome.Unknown)
        assertFalse(env.delivery.sends.list().single().waiting)
    }

    @Test
    fun `handed back, its own end gives it back once, ahead of what was typed since, and marks why`() = runTest {
        val env = Env()
        env.sendWaiting()
        env.drafts.set("m", "s", "typed since")
        val ended = env.delivery.settleWaiting("m", "s", send.clientMessageId, SendOutcome.Rejected(send.clientMessageId, "withdrawn before the agent read it"))
        assertEquals(SendEnd.Kind.Rejected, ended!!.end!!.kind)
        assertEquals("Also the tests\n\ntyped since", env.drafts.get("m", "s"))
        assertEquals(DeliveryMark.Kind.Rejected, env.delivery.marks.get("m", "s")!!.kind)
        assertTrue("its entry left", env.delivery.sends.list().isEmpty())
        // Heard again (a second hand-back, a pass): nothing more comes back.
        assertNull(env.delivery.settleWaiting("m", "s", send.clientMessageId, SendOutcome.Rejected(send.clientMessageId, "again")))
        assertEquals("Also the tests\n\ntyped since", env.drafts.get("m", "s"))
    }

    @Test
    fun `taken by the agent, it is the conversation's and is never given back`() = runTest {
        val env = Env()
        env.sendWaiting()
        assertTrue(env.delivery.settleWaiting("m", "s", send.clientMessageId, SendOutcome.Sent(send.clientMessageId, reconciled = true)) != null)
        assertTrue(env.delivery.sends.list().isEmpty())
        assertNull(env.delivery.settleWaiting("m", "s", send.clientMessageId, SendOutcome.Rejected(send.clientMessageId, "late")))
        assertEquals("", env.drafts.get("m", "s"))
        assertNull(env.delivery.marks.get("m", "s"))
    }

    @Test
    fun `a send still in flight is left to its own end`() = runTest {
        val env = Env()
        env.delivery.begin(send)
        assertNull(env.delivery.settleWaiting("m", "s", send.clientMessageId, SendOutcome.Rejected(send.clientMessageId, "withdrawn")))
        assertEquals(1, env.delivery.sends.list().size)
    }

    @Test
    fun `after a process death the waiting mark stays, and the pass leaves a message still waiting alone`() = runTest {
        val first = Env()
        first.sendWaiting()
        val again = Env(first.kv)
        assertTrue(again.delivery.sends.list().single().waiting)
        assertNull(again.delivery.unsettled("m", "s"))
        var writes = 0
        val report = again.delivery.reconnect(
            "m", emptyList(),
            write = { writes++; WriteAnswer(WriteAnswerStatus.Accepted) },
            status = { WriteStatus(WriteStatusKind.Pending) },
            refreshRequests = {}, refreshHistory = { _, _ -> },
        )
        assertEquals(SendOutcome.Waiting(send.clientMessageId), report.outcomes.single().outcome)
        assertEquals("never sent again", 0, writes)
        assertNull("no card", again.delivery.marks.get("m", "s"))
        assertTrue(again.delivery.sends.list().single().waiting)
    }

    @Test
    fun `handed back while the phone was away, the pass gives it back once`() = runTest {
        val first = Env()
        first.sendWaiting()
        val again = Env(first.kv)
        again.delivery.reconnect(
            "m", emptyList(),
            write = { error("never written again") },
            status = { WriteStatus(WriteStatusKind.Rejected, reason = "the turn stopped before the agent read it") },
            refreshRequests = {}, refreshHistory = { _, _ -> },
        )
        assertEquals("Also the tests", again.drafts.get("m", "s"))
        assertTrue(again.delivery.sends.list().isEmpty())
    }

    @Test
    fun `a waiting send the machine can no longer account for is in doubt again, with its card`() = runTest {
        val first = Env()
        first.sendWaiting()
        // The server restarted and forgot its queue: its status route answers unknown.
        val again = Env(first.kv)
        var writes = 0
        again.delivery.reconnect(
            "m", emptyList(),
            write = { writes++; WriteAnswer(WriteAnswerStatus.Accepted) },
            status = { WriteStatus(WriteStatusKind.Unknown, reason = "the server restarted") },
            refreshRequests = {}, refreshHistory = { _, _ -> },
        )
        val entry = again.delivery.sends.list().single()
        assertFalse("no longer waiting", entry.waiting)
        assertEquals("its card", DeliveryMark.Kind.Unknown, again.delivery.marks.get("m", "s")!!.kind)
        assertEquals("the person decides before the next message", send.clientMessageId, again.delivery.unsettled("m", "s")?.clientMessageId)
        assertEquals(0, writes)
        // Discard then drops it, as for any send of unknown outcome.
        assertEquals(DeliveryController.DiscardResult.Discarded, again.delivery.discard("m", "s", send.clientMessageId))
        assertTrue(again.delivery.sends.list().isEmpty())
    }

    private suspend fun Env.reconcileWith(status: WriteStatus, named: Set<String> = emptySet()): Int {
        var asks = 0
        delivery.reconcileWaiting("m", "s", named) { asks++; status }
        return asks
    }

    @Test
    fun `a waiting send the list no longer names is asked about once and given back once when refused`() = runTest {
        val env = Env()
        env.sendWaiting()
        env.drafts.set("m", "s", "typed since")
        val heard = mutableListOf<UnknownSend>()
        env.delivery.onWaitingGivenBack { heard += it }
        assertEquals(1, env.reconcileWith(WriteStatus(WriteStatusKind.Rejected, reason = "withdrawn before the agent read it")))
        assertEquals("Also the tests\n\ntyped since", env.drafts.get("m", "s"))
        assertEquals(listOf(send.clientMessageId), heard.map { it.clientMessageId })
        assertTrue(env.delivery.sends.list().isEmpty())
        assertEquals("nothing left to ask", 0, env.reconcileWith(WriteStatus(WriteStatusKind.Rejected)))
        assertEquals("Also the tests\n\ntyped since", env.drafts.get("m", "s"))
        assertEquals(1, heard.size)
    }

    @Test
    fun `a waiting send the list still names is not asked about, and one taken meanwhile is the conversation's`() = runTest {
        val env = Env()
        env.sendWaiting()
        assertEquals(0, env.reconcileWith(WriteStatus(WriteStatusKind.Accepted), named = setOf(send.clientMessageId)))
        assertTrue(env.delivery.sends.list().single().waiting)
        assertEquals(1, env.reconcileWith(WriteStatus(WriteStatusKind.Accepted)))
        assertTrue(env.delivery.sends.list().isEmpty())
        assertNull(env.delivery.marks.get("m", "s"))
    }

    @Test
    fun `a waiting send nobody can account for after the list is unknown with its card, never written again`() = runTest {
        val env = Env()
        env.sendWaiting()
        env.reconcileWith(WriteStatus(WriteStatusKind.Absent))
        val entry = env.delivery.sends.list().single()
        assertFalse(entry.waiting)
        assertEquals(DeliveryMark.Kind.Unknown, env.delivery.marks.get("m", "s")!!.kind)
    }

    @Test
    fun `the live hand-back ends only a send the ledger marks waiting`() = runTest {
        val env = Env()
        // Unknown, not waiting: the person's card answers for it, never the hand-back.
        env.delivery.begin(send)
        env.delivery.finish(send, SendOutcome.Unknown(send.clientMessageId, "lost"))
        assertNull(env.delivery.settleWaiting("m", "s", send.clientMessageId, SendOutcome.Rejected(send.clientMessageId, "withdrawn")))
        assertTrue(env.delivery.sends.list().single().end == null)
        assertEquals("", env.drafts.get("m", "s"))
    }

    @Test
    fun `the live hand-back leaves a waiting send whose own write is still out to that send`() = runTest {
        val env = Env()
        env.delivery.begin(send)
        env.delivery.sends.markWaiting(send.clientMessageId)
        assertNull(env.delivery.settleWaiting("m", "s", send.clientMessageId, SendOutcome.Rejected(send.clientMessageId, "withdrawn")))
        assertTrue(env.delivery.sends.list().single().end == null)
        // Its own end gives it back, once.
        env.delivery.finish(send, SendOutcome.Rejected(send.clientMessageId, "withdrawn"))
        assertEquals("Also the tests", env.drafts.get("m", "s"))
    }

    @Test
    fun `a status route out of reach leaves the waiting send as it was`() = runTest {
        val env = Env()
        env.sendWaiting()
        env.delivery.reconcileWaiting("m", "s", emptySet()) { throw SendFailure(SendFailure.Kind.Network, "unreachable") }
        assertTrue(env.delivery.sends.list().single().waiting)
        assertNull("no card over a message that may still wait", env.delivery.marks.get("m", "s"))
    }
}
