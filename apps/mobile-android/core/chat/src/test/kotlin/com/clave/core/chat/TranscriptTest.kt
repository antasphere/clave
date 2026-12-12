package com.clave.core.chat

import com.clave.core.contract.AgentState
import com.clave.core.contract.HistoryItem
import com.clave.core.contract.SessionEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TranscriptTest {
    private fun said(vararg events: SessionEvent): Conversation =
        events.fold(emptyConversation) { c, e -> reduceConversation(c, Action.Event(e, at = 1_000)) }

    private fun user(text: String, id: String? = null) = SessionEvent.UserMessage(clientMessageId = id, text = text)

    private fun keyOf(transcript: Transcript, text: String): String =
        transcript.keys[transcript.blocks.indexOfFirst { (it as? Entry.User)?.text == text }]

    @Test
    fun `a block arriving at the end renames no block`() {
        val before = said(user("one"), SessionEvent.AssistantText("first answer", final = true), user("two"))
        val after = reduceConversation(before, Action.Event(SessionEvent.AssistantText("second answer", final = false), at = 2_000))
        val a = transcriptOf(before)
        val b = transcriptOf(after)
        assertEquals(a.keys, b.keys.dropLast(1))
        assertEquals(b.keys.size, b.keys.toSet().size)
    }

    @Test
    fun `a page of the past put in front renames no block`() {
        val recent = said(user("three"), SessionEvent.AssistantText("answer", final = true), user("four"))
        val paged = reduceConversation(
            recent,
            Action.Prepend(listOf(HistoryItem(user("one"), at = 1), HistoryItem(user("two"), at = 2))),
        )
        val a = transcriptOf(recent)
        val b = transcriptOf(paged)
        assertEquals(a.keys, b.keys.takeLast(a.keys.size))
        assertEquals(keyOf(a, "three"), keyOf(b, "three"))
        assertEquals(b.keys.size, b.keys.toSet().size)
    }

    @Test
    fun `an entry that draws nothing takes its ordinal and no row`() {
        val conversation = said(user("one"), SessionEvent.AssistantText(" ", final = true), user("two"))
        val transcript = transcriptOf(conversation)
        assertEquals(listOf("entry-0", "entry-2"), transcript.keys)
    }

    @Test
    fun `one tool call split by a page boundary still gives two keys`() {
        val recent = said(SessionEvent.ToolResult(id = "t1"), user("after"))
        // The call and a note on the earlier page, the result on this one: a message sits between the two halves.
        val paged = reduceConversation(
            recent,
            Action.Prepend(
                listOf(
                    HistoryItem(SessionEvent.ToolCall(id = "t1", name = "Read"), at = 1),
                    HistoryItem(SessionEvent.AssistantText("Reading it.", final = true), at = 2),
                ),
            ),
        )
        val keys = transcriptOf(paged).keys
        assertEquals(keys.size, keys.toSet().size)
        assertTrue(keys.contains("tools-t1"))
        assertTrue(keys.contains("tools-t1~2"))
    }

    @Test
    fun `a sent message is echoed by its id, by its place, or by its words`() {
        val before = said(user("hello"))
        val byId = PendingTurn("hello", startedAt = 5, clientMessageId = "m1", mark = nextOrdinal(before))
        assertFalse(echoed(before, byId))
        assertTrue(echoed(reduceConversation(before, Action.Event(user("hello", "m1"))), byId))

        // A server that does not say the id back: any message of the person's own after the mark.
        val byPlace = PendingTurn("hello [Image #1]", startedAt = 5, mark = nextOrdinal(before))
        assertFalse(echoed(before, byPlace))
        assertTrue(echoed(reduceConversation(before, Action.Event(user("hello"))), byPlace))
        // A page of the past moves no ordinal, so it echoes nothing.
        assertFalse(echoed(reduceConversation(before, Action.Prepend(listOf(HistoryItem(user("hello"), at = 1)))), byPlace))

        // Sent before the first page was in: the same words, or a stamp no earlier than the send.
        val byWords = PendingTurn("fresh", startedAt = 60_000)
        assertFalse(echoed(before, byWords))
        assertTrue(echoed(reduceConversation(before, Action.Event(user(" fresh\n"), at = 1_000)), byWords))
        assertTrue(echoed(reduceConversation(before, Action.Event(user("fresh [Image #1]"), at = 60_000 - ECHO_CLOCK_SLACK_MS)), byWords))
        assertFalse(echoed(reduceConversation(before, Action.Event(user("an older one"), at = 30_000)), byWords))
    }

    @Test
    fun `the agent works silently until an answer is being written`() {
        val asked = reduceConversation(said(user("go")), Action.Event(SessionEvent.StateChange(AgentState.Working)))
        assertTrue(worksSilently(asked))
        val writing = reduceConversation(asked, Action.Event(SessionEvent.AssistantText("On it", final = false)))
        assertFalse(worksSilently(writing))
        val tool = reduceConversation(
            reduceConversation(writing, Action.Event(SessionEvent.AssistantText("", final = true))),
            Action.Event(SessionEvent.ToolCall(id = "t1", name = "Read")),
        )
        assertTrue(worksSilently(tool))
        assertFalse(worksSilently(reduceConversation(tool, Action.Event(SessionEvent.StateChange(AgentState.Idle)))))
    }

    @Test
    fun `the work is timed from the last message, or from the one on its way`() {
        assertNull(workingSince(emptyConversation))
        val asked = said(user("go"))
        assertEquals(1_000L, workingSince(asked))
        assertEquals(4_000L, workingSince(asked, PendingTurn("next", startedAt = 4_000)))
    }
}
