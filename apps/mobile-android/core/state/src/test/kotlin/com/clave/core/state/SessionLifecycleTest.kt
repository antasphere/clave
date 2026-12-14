package com.clave.core.state

import com.clave.core.contract.AccountOverride
import com.clave.core.contract.AgentState
import com.clave.core.contract.LimitScope
import com.clave.core.contract.ReturnedMessages
import com.clave.core.contract.ReturnedWhy
import com.clave.core.contract.WaitingMessage
import com.clave.core.contract.WaitingTakes
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A session's life from the phone (PRDCT-6331) through the store: the close and the restart
 * are one call each, routed like every other; a Resume the server refuses because the session
 * runs after all is its live state, not an error; a limit report stays open per session until
 * the server closes it; the messages a session hands back are said once, live.
 */
class SessionLifecycleTest {
    private fun harness(block: suspend Harness.() -> Unit) {
        Harness().use { h -> runBlocking { h.start().block() } }
    }

    private fun Harness.bodyOf(line: String) = json(machine.calls.single { it.line == line }.body).jsonObject

    private fun event(seq: Int, body: String) = """{"_tag":"event","id":"e$seq","seq":$seq,"at":$seq,"event":$body}"""

    @Test
    fun `a close is one stop of that session, then the list as the server says it`() = harness {
        var listed = "[${sessionJson("s1")},${sessionJson("s2")}]"
        machine.handler = { call ->
            when (call.line) {
                "POST /sessions/stop" -> {
                    listed = "[${sessionJson("s2")}]"
                    answer(204, "")
                }
                "GET /sessions" -> answer(200, listed)
                else -> answer(404, "{}")
            }
        }
        store.loadSessions(machineId)
        assertEquals(listOf("s1", "s2"), store.state.value.sessions[machineId]!!.map { it.id })

        val outcome = store.stopSession(machineId, "s1")
        assertTrue(outcome.ok)
        assertEquals(1, machine.count("POST /sessions/stop"))
        assertEquals("s1", bodyOf("POST /sessions/stop")["id"]!!.jsonPrimitive.content)
        // The list was read again before the close answered: the session left by the server's word.
        assertEquals(listOf("s2"), store.state.value.sessions[machineId]!!.map { it.id })
        // The push channel's own read of the requests may come between; the session reads are these.
        assertEquals(listOf("GET /sessions", "POST /sessions/stop", "GET /sessions"), machine.lines().filter { "/sessions" in it })
    }

    @Test
    fun `a refused close says the server's sentence and leaves the list as it was`() = harness {
        machine.handler = { call ->
            when (call.line) {
                "POST /sessions/stop" -> answer(422, """{"_tag":"SessionStopFailed","id":"s1","message":"The tab would not stop."}""")
                "GET /sessions" -> answer(200, "[${sessionJson("s1")}]")
                else -> answer(404, "{}")
            }
        }
        store.loadSessions(machineId)
        val outcome = store.stopSession(machineId, "s1")
        assertFalse(outcome.ok)
        assertEquals("The tab would not stop.", outcome.error)
        assertEquals(1, machine.count("POST /sessions/stop"))
        assertEquals(1, machine.count("GET /sessions"))
        assertEquals(listOf("s1"), store.state.value.sessions[machineId]!!.map { it.id })
    }

    @Test
    fun `a resume is one restart only if stopped, on the account the session has, under its own request id`() = harness {
        machine.handler = { call ->
            when (call.line) {
                "POST /sessions/restart" -> answer(200, """{"id":"s1","cwd":"/tmp","folderName":"tmp","alive":true,"claudeSessionId":null,"piSessionId":null,"resumed":false}""")
                "GET /sessions" -> answer(200, "[${sessionJson("s1")}]")
                else -> answer(404, "{}")
            }
        }
        val outcome = store.restartSession(machineId, "s1", onlyIfStopped = true)
        assertEquals(RestartOutcome.Restarted(resumed = false), outcome)
        assertEquals(1, machine.count("POST /sessions/restart"))
        val body = bodyOf("POST /sessions/restart")
        assertEquals("s1", body["id"]!!.jsonPrimitive.content)
        assertEquals("{}", body["account"].toString())
        assertEquals("true", body["onlyIfStopped"]!!.jsonPrimitive.content)
        assertNull("a Resume sends nothing again", body["resendRejected"])
        val requestId = body["requestId"]!!.jsonPrimitive.content
        assertTrue(requestId.startsWith("restart-"))
        assertTrue(store.isOwnRestart(requestId))
        assertFalse(store.isOwnRestart("restart-someone-else"))
        // A Resume names no account: nothing is learned of it.
        assertNull(store.state.value.accounts[machineId])
    }

    @Test
    fun `a resume refused because the session runs is its live state, read again, never an error`() = harness {
        machine.handler = { call ->
            when (call.line) {
                "POST /sessions/restart" -> answer(422, """{"_tag":"SessionStartFailed","message":"This session is running; there is nothing to resume."}""")
                "GET /sessions/by-id" -> answer(200, sessionJson("s1").replace("\"idle\"", "\"working\""))
                "GET /sessions" -> answer(200, "[${sessionJson("s1").replace("\"idle\"", "\"ended\"")}]")
                else -> answer(404, "{}")
            }
        }
        store.loadSessions(machineId)
        val outcome = store.restartSession(machineId, "s1", onlyIfStopped = true)
        assertEquals(RestartOutcome.Running(AgentState.Working), outcome)
        assertEquals(1, machine.count("POST /sessions/restart"))
        assertEquals(AgentState.Working, store.state.value.sessions[machineId]!!.single().state)
    }

    @Test
    fun `a resume refused for any other reason says the server's sentence`() = harness {
        machine.handler = { call ->
            when (call.line) {
                "POST /sessions/restart" -> answer(422, """{"_tag":"SessionStartFailed","message":"Program \"claude\" was not found on this server."}""")
                "GET /sessions/by-id" -> answer(200, sessionJson("s1").replace("\"idle\"", "\"ended\""))
                else -> answer(404, "{}")
            }
        }
        val outcome = store.restartSession(machineId, "s1", onlyIfStopped = true)
        assertEquals(RestartOutcome.Failed("Program \"claude\" was not found on this server."), outcome)
        assertEquals(1, machine.count("POST /sessions/restart"))
    }

    @Test
    fun `a switch is one restart carrying the picked account, remembered as the session's`() = harness {
        machine.handler = { call ->
            when (call.line) {
                "POST /sessions/restart" -> answer(200, """{"id":"s1","cwd":"/tmp","folderName":"tmp","alive":true,"claudeSessionId":"c","piSessionId":null,"resumed":true}""")
                "GET /sessions" -> answer(200, "[${sessionJson("s1")}]")
                else -> answer(404, "{}")
            }
        }
        val play = AccountOverride(claudeProfileId = "acct-play", claudeProfileLabel = "Play")
        val outcome = store.restartSession(machineId, "s1", play, resendRejected = true)
        assertEquals(RestartOutcome.Restarted(resumed = true), outcome)
        val body = bodyOf("POST /sessions/restart")
        assertEquals("acct-play", body["account"]!!.jsonObject["claudeProfileId"]!!.jsonPrimitive.content)
        assertEquals("Play", body["account"]!!.jsonObject["claudeProfileLabel"]!!.jsonPrimitive.content)
        assertEquals("true", body["resendRejected"]!!.jsonPrimitive.content)
        assertNull("a switch cuts a running turn on purpose", body["onlyIfStopped"])
        assertEquals(play, store.state.value.accounts[machineId]!!["s1"])
    }

    @Test
    fun `a limit report stays open per session until the server closes it, naming the account it hit`() = harness {
        machine.handler = { answer(404, "{}") }
        store.connect(machineId)
        until(what = "the push open") { machine.peers.isNotEmpty() }
        // A restart heard from the desktop says which account the session runs on.
        machine.broadcast(event(1, """{"_tag":"session.restarted","id":"s1","resumed":true,"account":{"claudeProfileId":"acct-work","claudeProfileLabel":"Work"}}"""))
        until(what = "the account learned") { store.state.value.accounts[machineId]?.get("s1") != null }
        machine.broadcast(event(2, """{"_tag":"session.limit_reported","id":"s1","scope":{"family":"Fable"},"resetsAt":1900000600000}"""))
        machine.broadcast(event(3, """{"_tag":"session.limit_reported","id":"s2","scope":"shared"}"""))
        until(what = "both reports") { store.state.value.limits[machineId]?.size == 2 }
        assertEquals(LimitReport(LimitScope.Family("Fable"), 1_900_000_600_000, "Work"), store.state.value.limits[machineId]!!["s1"])
        assertEquals(LimitReport(LimitScope.Shared, null, null), store.state.value.limits[machineId]!!["s2"])

        machine.broadcast(event(4, """{"_tag":"session.limit_cleared","id":"s1"}"""))
        until(what = "the first report closed") { store.state.value.limits[machineId]?.containsKey("s1") == false }
        assertEquals(setOf("s2"), store.state.value.limits[machineId]!!.keys)
    }

    @Test
    fun `the messages a session hands back are said once, live, and the list is the stack's`() = harness {
        machine.handler = { call ->
            when (call.line) {
                "GET /sessions/timeline" -> answer(200, page("Hello"))
                "POST /sessions/write" -> answer(200, """{"status":"accepted"}""")
                else -> answer(404, "{}")
            }
        }
        val heard = CopyOnWriteArrayList<ReturnedMessages>()
        val off = store.onReturned(machineId, "s1") { heard += it.returned }
        store.openChat(machineId, "s1")
        val key = conversationKey(machineId, "s1")
        fun stream(seq: Int, event: String) =
            machine.broadcast("""{"_tag":"stream","sessionId":"s1","stream":{"kind":"event","event":$event}}""")

        stream(1, """{"type":"waiting_messages","takes":"turn","messages":[{"id":"w1","text":"Also the tests"},{"id":"w2","text":"And the README"}]}""")
        until(what = "the stack") { store.state.value.conversations[key]?.conversation?.waiting?.size == 2 }
        assertEquals(WaitingTakes.Turn, store.state.value.conversations[key]!!.conversation.takes)
        assertTrue("nothing handed back yet", heard.isEmpty())

        assertTrue(store.withdrawMessage(machineId, "s1", "w2").ok)
        val write = json(machine.calls.single { it.line == "POST /sessions/write" }.body).jsonObject
        assertEquals("""{"type":"withdraw_message","id":"w2"}""", write["input"].toString())

        stream(2, """{"type":"waiting_messages","takes":"turn","messages":[{"id":"w1","text":"Also the tests"}],"returned":{"why":"withdrawn","messages":[{"id":"w2","text":"And the README"}]}}""")
        until(what = "the hand-back") { heard.size == 1 }
        assertEquals(ReturnedMessages(ReturnedWhy.Withdrawn, listOf(WaitingMessage("w2", "And the README"))), heard.single())
        until(what = "the stack after it") { store.state.value.conversations[key]?.conversation?.waiting?.map { it.id } == listOf("w1") }

        // A snapshot taken again without a new subscription keeps the stack last told.
        store.refreshOpenHistory(machineId)
        Thread.sleep(200)
        assertEquals(listOf("w1"), store.state.value.conversations[key]!!.conversation.waiting.map { it.id })
        assertEquals(1, heard.size)

        off()
        stream(3, """{"type":"waiting_messages","takes":"turn","messages":[],"returned":{"why":"stopped","messages":[{"id":"w1","text":"Also the tests"}]}}""")
        until(what = "the stack emptied") { store.state.value.conversations[key]?.conversation?.waiting?.isEmpty() == true }
        assertEquals("a listener let go hears nothing more", 1, heard.size)
    }

    private fun handBackFrame(sequence: Long?, id: String = "w2", clientMessageId: String? = null, why: String = "withdrawn"): String {
        val position = sequence?.let { ""","position":{"generation":"g","sequence":$it}""" }.orEmpty()
        val cid = clientMessageId?.let { ""","clientMessageId":"$it"""" }.orEmpty()
        return """{"_tag":"stream","sessionId":"s1","stream":{"kind":"event"$position,"event":{"type":"waiting_messages","takes":"turn","messages":[],""" +
            """"returned":{"why":"$why","messages":[{"id":"$id","text":"And the README"$cid}]}}}}"""
    }

    @Test
    fun `a positioned hand-back heard twice is given back once`() = harness {
        machine.handler = { call -> if (call.line == "GET /sessions/timeline") answer(200, page("Hello")) else answer(404, "{}") }
        val heard = CopyOnWriteArrayList<HandBack>()
        store.onReturned(machineId, "s1") { heard += it }
        store.openChat(machineId, "s1")
        machine.broadcast(handBackFrame(2))
        until(what = "the hand-back") { heard.size == 1 }
        // The same frame again (a socket that resends it): already applied, never said twice.
        machine.broadcast(handBackFrame(2))
        machine.broadcast(streamFrame("s1", "after", 3))
        until(what = "the next frame applied") { store.text(machineId, "s1").endsWith("after") }
        Thread.sleep(200)
        assertEquals(1, heard.size)
    }

    @Test
    fun `a hand-back heard while the snapshot is read is not lost`() = harness {
        machine.holdAcks = { true }
        machine.handler = { call -> if (call.line == "GET /sessions/timeline") answer(200, page("Hello")) else answer(404, "{}") }
        val heard = CopyOnWriteArrayList<HandBack>()
        store.onReturned(machineId, "s1") { heard += it }
        val opened = scope.async { store.openChat(machineId, "s1") }
        until(what = "the subscription asked") { machine.heldAcks.isNotEmpty() }
        // Buffered behind the barrier: the snapshot never holds it, so this is its only time.
        machine.broadcast(handBackFrame(null))
        until(what = "the hand-back said while buffering") { heard.size == 1 }
        machine.releaseAcks()
        opened.await()
        Thread.sleep(200)
        assertEquals(1, heard.size)
    }

    /** A user message the phone sends while the agent works: the machine holds it in the agent's list and answers pending. */
    private fun queueingMachine(h: Harness, taken: () -> Boolean = { false }) {
        h.machine.handler = { call ->
            when (call.line) {
                "GET /sessions/timeline" -> answer(200, page("Hello"))
                "POST /sessions/write" -> {
                    val id = json(call.body).jsonObject["input"]!!.jsonObject["clientMessageId"]!!.jsonPrimitive.content
                    h.machine.broadcast(
                        """{"_tag":"stream","sessionId":"s1","stream":{"kind":"event","event":{"type":"waiting_messages","takes":"turn","messages":[{"id":"w1","text":"Also the tests","clientMessageId":"$id"}]}}}""",
                    )
                    // The frame goes before the answer, as the server tells the list before it answers.
                    Thread.sleep(100)
                    answer(200, """{"status":"pending"}""")
                }
                "GET /sessions/writes" -> answer(200, if (taken()) """{"status":"accepted"}""" else """{"status":"pending"}""")
                else -> answer(404, "{}")
            }
        }
    }

    @Test
    fun `a message of the phone's that waits in the agent's list is the machine's, and its hand-back gives it back once`() = harness {
        queueingMachine(this)
        val heard = CopyOnWriteArrayList<HandBack>()
        store.onReturned(machineId, "s1") { heard += it }
        store.openChat(machineId, "s1")
        drafts.set(machineId, "s1", "Also the tests")
        val outcome = store.send(machineId, "s1", "Also the tests")
        assertTrue("waiting, not unknown: $outcome", outcome is com.clave.core.chat.SendOutcome.Waiting)
        assertEquals(1, machine.count("POST /sessions/write"))
        val entry = delivery!!.sends.list().single()
        assertTrue(entry.waiting)
        assertNull("no card", delivery!!.marks.get(machineId, "s1"))
        assertEquals("the draft left with the message the machine holds", "", drafts.get(machineId, "s1"))
        // A second message is taken while the first waits.
        assertNull(delivery!!.unsettled(machineId, "s1"))

        drafts.set(machineId, "s1", "typed since")
        machine.broadcast(handBackFrame(null, id = "w1", clientMessageId = entry.clientMessageId))
        until(what = "the hand-back") { heard.size == 1 }
        assertEquals(listOf(entry.clientMessageId), heard.single().givenBack.map { it.clientMessageId })
        assertEquals("Also the tests\n\ntyped since", drafts.get(machineId, "s1"))
        assertTrue(delivery!!.sends.list().isEmpty())
        assertEquals(com.clave.core.chat.DeliveryMark.Kind.Rejected, delivery!!.marks.get(machineId, "s1")!!.kind)
        // Heard again: nothing more comes back.
        machine.broadcast(handBackFrame(null, id = "w1", clientMessageId = entry.clientMessageId))
        until(what = "the second hand-back") { heard.size == 2 }
        assertTrue(heard[1].givenBack.isEmpty())
        assertEquals("Also the tests\n\ntyped since", drafts.get(machineId, "s1"))
        assertEquals("one write per message", 1, machine.count("POST /sessions/write"))
    }

    @Test
    fun `a message of the phone's the agent took is the conversation's and never comes back`() = harness {
        queueingMachine(this)
        store.openChat(machineId, "s1")
        val outcome = store.send(machineId, "s1", "Also the tests")
        assertTrue(outcome is com.clave.core.chat.SendOutcome.Waiting)
        val id = delivery!!.sends.list().single().clientMessageId
        machine.broadcast(
            """{"_tag":"stream","sessionId":"s1","stream":{"kind":"event","event":{"type":"user_message","text":"Also the tests","clientMessageId":"$id"}}}""",
        )
        until(what = "the entry settled as taken") { runBlocking { delivery!!.sends.list().isEmpty() } }
        assertNull(delivery!!.marks.get(machineId, "s1"))
        assertEquals("", drafts.get(machineId, "s1"))
    }

    @Test
    fun `the limit reports are let go when the connection opens again, since a clear may have been missed`() = harness {
        machine.handler = { call -> if (call.line == "GET /sessions") answer(200, "[${sessionJson("s1")}]") else answer(404, "{}") }
        store.connect(machineId)
        until(what = "the push open") { machine.peers.isNotEmpty() && store.state.value.reachability[machineId] == com.clave.core.chat.Reachability.Reachable }
        machine.broadcast(event(1, """{"_tag":"session.limit_reported","id":"s1","scope":"shared"}"""))
        until(what = "the report") { store.state.value.limits[machineId]?.containsKey("s1") == true }
        store.disconnect(machineId)
        store.connect(machineId)
        until(what = "the push open again") { store.state.value.reachability[machineId] == com.clave.core.chat.Reachability.Reachable }
        assertNull("no report left open over a gap", store.state.value.limits[machineId]?.get("s1"))
    }

    @Test
    fun `a switch onto another account closes the report of the one it left`() = harness {
        machine.handler = { call ->
            when (call.line) {
                "POST /sessions/restart" -> answer(200, """{"id":"s1","cwd":"/tmp","folderName":"tmp","alive":true,"claudeSessionId":"c","piSessionId":null,"resumed":true}""")
                "GET /sessions" -> answer(200, "[${sessionJson("s1")}]")
                else -> answer(404, "{}")
            }
        }
        store.connect(machineId)
        until(what = "the push open") { store.state.value.reachability[machineId] == com.clave.core.chat.Reachability.Reachable }
        machine.broadcast(event(1, """{"_tag":"session.limit_reported","id":"s1","scope":"shared"}"""))
        machine.broadcast(event(2, """{"_tag":"session.limit_reported","id":"s2","scope":"shared"}"""))
        until(what = "both reports") { store.state.value.limits[machineId]?.size == 2 }
        // A Resume keeps the account: its report stays.
        store.restartSession(machineId, "s1", onlyIfStopped = true)
        assertTrue(store.state.value.limits[machineId]!!.containsKey("s1"))
        store.restartSession(machineId, "s1", AccountOverride(claudeProfileId = "acct-play", claudeProfileLabel = "Play"), resendRejected = true)
        assertEquals(setOf("s2"), store.state.value.limits[machineId]!!.keys)
    }

    /**
     * A machine whose agent holds the phone's message in its list ([queueingMachine]'s), with the
     * status route answering [status] and the timeline [timeline], both of which a test changes.
     */
    private class Queue(val h: Harness) {
        @Volatile var status = """{"status":"pending"}"""
        @Volatile var timeline = page("Hello")
        @Volatile var stops = 0

        init {
            h.machine.handler = { call ->
                when (call.line) {
                    "GET /sessions/timeline" -> answer(200, timeline)
                    "POST /sessions/write" -> {
                        val id = json(call.body).jsonObject["input"]!!.jsonObject["clientMessageId"]!!.jsonPrimitive.content
                        h.machine.broadcast(listFrame("""[{"id":"w1","text":"Also the tests","clientMessageId":"$id"}]"""))
                        Thread.sleep(100)
                        answer(200, """{"status":"pending"}""")
                    }
                    "GET /sessions/writes" -> answer(200, status)
                    "POST /sessions/stop" -> {
                        stops++
                        answer(204, "")
                    }
                    "GET /sessions" -> answer(200, "[${sessionJson("s1")}]")
                    else -> answer(404, "{}")
                }
            }
        }

        fun listFrame(messages: String) =
            """{"_tag":"stream","sessionId":"s1","stream":{"kind":"event","event":{"type":"waiting_messages","takes":"turn","messages":$messages}}}"""

        suspend fun sendWaiting(): String {
            h.drafts.set(h.machineId, "s1", "Also the tests")
            val outcome = h.store.send(h.machineId, "s1", "Also the tests")
            assertTrue("waiting: $outcome", outcome is com.clave.core.chat.SendOutcome.Waiting)
            return h.delivery!!.sends.list().single().clientMessageId
        }
    }

    @Test
    fun `a server that restarted and forgot its queue leaves the phone's message unknown, with its card`() = harness {
        val q = Queue(this)
        store.openChat(machineId, "s1")
        q.sendWaiting()
        q.status = """{"status":"unknown","reason":"the server stopped after the dispatch and before the provider answered"}"""
        machine.closePeers(1012, "service restart")
        until(what = "the waiting mark cleared") { runBlocking { delivery!!.sends.list().singleOrNull()?.waiting == false } }
        assertEquals(com.clave.core.chat.DeliveryMark.Kind.Unknown, delivery!!.marks.get(machineId, "s1")!!.kind)
        assertTrue("the card answers before the next message", delivery!!.unsettled(machineId, "s1") != null)
        assertEquals("never written again", 1, machine.count("POST /sessions/write"))
    }

    @Test
    fun `a hand-back the phone did not hear is found when the reopened chat's list no longer names it`() = harness {
        val q = Queue(this)
        val close = store.openChat(machineId, "s1")
        q.sendWaiting()
        close()
        // The Mac withdraws it while nobody listens; the server's ledger says rejected from then on.
        q.status = """{"status":"rejected","reason":"withdrawn before the agent read it"}"""
        drafts.set(machineId, "s1", "typed since")
        store.openChat(machineId, "s1")
        // The new subscription's own word: nothing waits.
        machine.broadcast(q.listFrame("[]"))
        until(what = "the message given back") { runBlocking { delivery!!.sends.list().isEmpty() } }
        assertEquals("Also the tests\n\ntyped since", drafts.get(machineId, "s1"))
        assertEquals(1, machine.count("GET /sessions/writes"))
        // Told again: nothing more is asked or given back.
        machine.broadcast(q.listFrame("[]"))
        Thread.sleep(300)
        assertEquals("Also the tests\n\ntyped since", drafts.get(machineId, "s1"))
    }

    @Test
    fun `a process that ends with no hand-back has its waiting message asked about and given back`() = harness {
        val q = Queue(this)
        store.openChat(machineId, "s1")
        q.sendWaiting()
        q.status = """{"status":"rejected","reason":"the session ended before the agent read it"}"""
        machine.broadcast("""{"_tag":"exit","sessionId":"s1","code":0}""")
        until(what = "the message given back") { runBlocking { delivery!!.sends.list().isEmpty() } }
        assertEquals("Also the tests", drafts.get(machineId, "s1"))
        assertNull(delivery!!.unsettled(machineId, "s1"))
    }

    @Test
    fun `closing the session from the phone while its message waits gives the words back once`() = harness {
        val q = Queue(this)
        store.openChat(machineId, "s1")
        q.sendWaiting()
        q.status = """{"status":"rejected","reason":"stopped before the agent read it"}"""
        assertTrue(store.stopSession(machineId, "s1").ok)
        until(what = "the message given back") { runBlocking { delivery!!.sends.list().isEmpty() } }
        assertEquals("Also the tests", drafts.get(machineId, "s1"))
        assertEquals(1, q.stops)
    }

    @Test
    fun `a message taken while the phone was away is the conversation's once the first page shows it`() = harness {
        val q = Queue(this)
        val close = store.openChat(machineId, "s1")
        val id = q.sendWaiting()
        close()
        // Taken while nobody listened: the page now holds it under its id. The status route is not asked.
        q.timeline = """{"items":[{"event":{"type":"user_message","text":"Also the tests","clientMessageId":"$id"},"position":{"generation":"g","sequence":1}}],"before":null,"cursor":{"generation":"g","sequence":1},"truncated":false}"""
        store.openChat(machineId, "s1")
        until(what = "the entry settled as taken") { runBlocking { delivery!!.sends.list().isEmpty() } }
        assertEquals("", drafts.get(machineId, "s1"))
        assertEquals(0, machine.count("GET /sessions/writes"))
    }

    @Test
    fun `a hand-back heard before the waiting mark is written is settled by the send itself, once`() = harness {
        val q = Queue(this)
        q.status = """{"status":"rejected","reason":"withdrawn before the agent read it"}"""
        val heard = CopyOnWriteArrayList<HandBack>()
        store.onReturned(machineId, "s1") { heard += it }
        store.openChat(machineId, "s1")
        // The ledger write that marks the send waiting waits until the hand-back has been heard.
        val handedBack = kotlinx.coroutines.CompletableDeferred<Unit>()
        kv.beforeWrite = { key, value -> if (key == com.clave.core.chat.UNKNOWN_SENDS_KEY && "\"waiting\":true" in value) handedBack.await() }
        drafts.set(machineId, "s1", "Also the tests")
        val sending = scope.async { store.send(machineId, "s1", "Also the tests") }
        until(what = "the list heard") { store.state.value.conversations[conversationKey(machineId, "s1")]?.conversation?.waiting?.size == 1 }
        until(what = "the send's write answered") { machine.count("POST /sessions/write") == 1 }
        Thread.sleep(200)
        val id = runBlocking { delivery!!.sends.list().single().clientMessageId }
        machine.broadcast(handBackFrame(null, id = "w1", clientMessageId = id))
        until(what = "the hand-back heard") { heard.size == 1 }
        assertTrue("left to the send: it was not marked waiting yet", heard.single().givenBack.isEmpty())
        handedBack.complete(Unit)
        // The list no longer named it once its mark was written: the send asked once and found it refused.
        // Its own end gave it back: the send answers Waiting, so the composer gives nothing back a second time.
        assertTrue(sending.await() is com.clave.core.chat.SendOutcome.Waiting)
        until(what = "the send settled by its own ask") { runBlocking { delivery!!.sends.list().isEmpty() } }
        assertEquals("Also the tests", drafts.get(machineId, "s1"))
        assertEquals(1, machine.count("POST /sessions/write"))
    }
}
