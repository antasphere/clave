package com.clave.core.chat

import com.clave.core.contract.HistoryItem
import com.clave.core.contract.SessionEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Each subagent's own conversation (PRDCT-6332), kept by the reducer beside the transcript as
 * the desktop's `subagents.ts` keeps it: per agent, by the call that started it, reduced the
 * way the transcript is, and bounded.
 */
class SubagentLogsTest {
    private fun run(events: List<SessionEvent>, from: Conversation = emptyConversation): Conversation =
        events.fold(from) { state, event -> reduceConversation(state, Action.Event(event, at = 1)) }

    @Test
    fun `keeps each agent's messages, words and calls in its own conversation`() {
        val c = run(
            listOf(
                SessionEvent.UserMessage(text = "main"),
                SessionEvent.ToolCall("call-a", "Agent", j("""{"description":"Read the parser"}""")),
                SessionEvent.UserMessage(text = "Read the parser and report", parent = "call-a"),
                SessionEvent.ToolCall("t1", "Read", j("""{"file_path":"src/Parser.kt"}"""), parent = "call-a"),
                SessionEvent.ToolResult("t1", j("\"fun parse()\""), parent = "call-a"),
                SessionEvent.AssistantText("It parses ", false, parent = "call-a"),
                SessionEvent.AssistantText("one token short.", true, parent = "call-a"),
                SessionEvent.AssistantText("other agent", true, parent = "call-b"),
            ),
        )
        // The transcript holds none of it.
        assertEquals(listOf("User", "Tool"), c.entries.map { it::class.simpleName })
        val a = c.subagents.getValue("call-a")
        assertEquals(listOf("User", "Tool", "Assistant"), a.entries.map { it::class.simpleName })
        assertEquals("Read the parser and report", (a.entries[0] as Entry.User).text)
        assertTrue((a.entries[1] as Entry.Tool).complete)
        assertEquals("It parses one token short.", (a.entries[2] as Entry.Assistant).text)
        assertEquals("other agent", (c.subagents.getValue("call-b").entries.single() as Entry.Assistant).text)
    }

    @Test
    fun `an agent's context and model are its card's, never its log's`() {
        val c = run(
            listOf(
                SessionEvent.ContextUsage(1_000, 200_000, parent = "call-a"),
                SessionEvent.SubagentModel(parent = "call-a", model = "claude-sonnet-5"),
            ),
        )
        assertNull(c.subagents["call-a"])
        assertNull(c.contextUsage)
    }

    @Test
    fun `keeps the newest entries of each agent, the ordinals of those kept unchanged`() {
        val events = (1..SUBAGENT_ENTRIES + 20).map { SessionEvent.UserMessage(text = "step $it", parent = "call-a") }
        val log = run(events).subagents.getValue("call-a")
        assertEquals(SUBAGENT_ENTRIES, log.entries.size)
        assertEquals("step 21", (log.entries.first() as Entry.User).text)
        assertEquals("step ${SUBAGENT_ENTRIES + 20}", (log.entries.last() as Entry.User).text)
        // The first kept is the 21st said: its ordinal is still 20.
        assertEquals(20, log.first)
    }

    @Test
    fun `keeps the agents that spoke last, the oldest going first`() {
        val events = (1..SUBAGENTS_KEPT + 3).map { SessionEvent.AssistantText("hi", true, parent = "call-$it") }
        val logs = run(events).subagents
        assertEquals(SUBAGENTS_KEPT, logs.size)
        assertNull(logs["call-1"])
        assertNull(logs["call-3"])
        assertEquals("hi", (logs.getValue("call-4").entries.single() as Entry.Assistant).text)
        assertEquals("call-${SUBAGENTS_KEPT + 3}", logs.keys.last())
    }

    @Test
    fun `an agent that speaks again is among the last to speak, its earlier entries kept`() {
        // a0 speaks, then 23 others fill the bound, then a0 speaks again, then one more agent:
        // the one that has been quiet longest goes (a1), never a0, which just spoke.
        val events = listOf(SessionEvent.AssistantText("first word", true, parent = "a0")) +
            (1..SUBAGENTS_KEPT - 1).map { SessionEvent.AssistantText("hi", true, parent = "a$it") } +
            SessionEvent.AssistantText("second word", true, parent = "a0") +
            SessionEvent.AssistantText("hi", true, parent = "a$SUBAGENTS_KEPT")
        val logs = run(events).subagents
        assertEquals(SUBAGENTS_KEPT, logs.size)
        assertEquals(listOf("first word", "second word"), logs.getValue("a0").entries.map { (it as Entry.Assistant).text })
        assertNull(logs["a1"])
        assertEquals("a$SUBAGENTS_KEPT", logs.keys.last())
    }

    @Test
    fun `a page of the past puts an agent's earlier entries in front of its later ones`() {
        val live = run(listOf(SessionEvent.AssistantText("later", true, parent = "call-a")))
        val past = listOf(
            HistoryItem(SessionEvent.UserMessage(text = "brief", parent = "call-a"), at = 1),
            HistoryItem(SessionEvent.AssistantText("only in the past", true, parent = "call-old"), at = 2),
        )
        val c = reduceConversation(live, Action.Prepend(past))
        assertEquals(listOf("brief", "later"), c.subagents.getValue("call-a").entries.map {
            when (it) { is Entry.User -> it.text; is Entry.Assistant -> it.text; else -> "" }
        })
        assertEquals("only in the past", (c.subagents.getValue("call-old").entries.single() as Entry.Assistant).text)
    }

    @Test
    fun `a conversation read again from its first page starts the agents over`() {
        val live = run(listOf(SessionEvent.AssistantText("stale", true, parent = "call-a")))
        val c = reduceConversation(
            live,
            Action.Sync(listOf(HistoryItem(SessionEvent.AssistantText("fresh", true, parent = "call-b"), at = 1))),
        )
        assertNull(c.subagents["call-a"])
        assertEquals("fresh", (c.subagents.getValue("call-b").entries.single() as Entry.Assistant).text)
    }
}
