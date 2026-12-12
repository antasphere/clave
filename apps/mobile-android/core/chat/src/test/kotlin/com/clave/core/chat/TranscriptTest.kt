package com.clave.core.chat

import com.clave.core.contract.AgentState
import com.clave.core.contract.HistoryItem
import com.clave.core.contract.SessionEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TranscriptTest {
    private fun said(vararg events: SessionEvent): Conversation =
        events.fold(emptyConversation) { c, e -> reduceConversation(c, Action.Event(e, at = 1_000)) }

    private fun user(text: String, id: String? = null) = SessionEvent.UserMessage(clientMessageId = id, text = text)

    /** A message as another tab's delivery writes it. */
    private val deliveredText = "$ANONYMOUS_PROVENANCE_HEADER\n\nlooks good"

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

    /** A conversation of entries stamped as given: `(text, at, id)`. */
    private fun stamped(vararg messages: Triple<String, Long, String?>, first: Int = 0): Conversation = Conversation(
        entries = messages.map { (text, at, id) -> Entry.User(text, final = true, at = at, clientMessageId = id) },
        first = first,
    )

    @Test
    fun `a sent message is echoed under its id, wherever and whenever the conversation holds it`() {
        // Nothing but the id can say so: no mark, and a stamp long before the send.
        val sent = PendingTurn("hello", startedAt = 60_000, clientMessageId = "m1")
        assertTrue(echoed(stamped(Triple("hello", 1_000L, "m1")), sent))
        assertFalse(echoed(stamped(Triple("hello", 1_000L, "m2")), sent))
        assertFalse(echoed(stamped(Triple("hello", 1_000L, null)), sent))
        // A message another tab delivered is never the person's own echo.
        val delivered = reduceConversation(emptyConversation, Action.Event(user(deliveredText, "m1"), at = 70_000))
        assertNotNull(parseDelivery(deliveredText))
        assertFalse(echoed(delivered, sent))
    }

    @Test
    fun `without an id a sent message is echoed by its place after the send`() {
        val before = stamped(Triple("hello", 1_000L, null))
        val sent = PendingTurn("hello [Image #1]", startedAt = 60_000, mark = markOf(before))
        assertEquals(TranscriptMark(first = 0, next = 1), sent.mark)
        assertFalse(echoed(before, sent))
        // The server rewrote the words and its stamp is far behind: its place alone says it.
        assertTrue(echoed(before.copy(entries = before.entries + Entry.User("hello", final = true, at = 2_000)), sent))
        // A page of the past moves no ordinal, so it echoes nothing.
        val paged = reduceConversation(before, Action.Prepend(listOf(HistoryItem(user("hello [Image #1]"), at = 500))))
        assertEquals(-1, paged.first)
        assertFalse(echoed(paged, sent))
    }

    @Test
    fun `a conversation read again from its first page is not counted by a mark taken before`() {
        // Two pages of the past had been read: the mark stands at first = -2, next = 1.
        val before = stamped(Triple("one", 100L, null), Triple("two", 200L, null), Triple("three", 300L, null), first = -2)
        val sent = PendingTurn("four", startedAt = 60_000, mark = markOf(before))
        // Read again, the same three entries start at zero: "two" and "three" now sit at or past the mark.
        val reread = before.copy(first = 0)
        assertFalse("an older message is not taken for the echo", echoed(reread, sent))
        // The echo is in the page read again, under the machine's stamp, a little behind the phone's clock.
        val arrived = reread.copy(entries = reread.entries + Entry.User("four", final = true, at = 60_000 - ECHO_CLOCK_SLACK_MS))
        assertTrue(echoed(arrived, sent))
    }

    @Test
    fun `a re-reading the mark cannot see still finds the echo by its stamp, and never early`() {
        val before = stamped(Triple("one", 100L, null), Triple("two", 200L, null), Triple("three", 300L, null))
        val sent = PendingTurn("four", startedAt = 60_000, mark = markOf(before))
        // Read again from a later first page: `first` is zero as before, the ordinals moved down.
        val shorter = stamped(Triple("three", 300L, null))
        assertFalse(echoed(shorter, sent))
        assertTrue(echoed(shorter.copy(entries = shorter.entries + Entry.User("four", final = true, at = 60_000)), sent))
        // The place said no, so a stamp just before the send is an earlier message, not this one.
        assertFalse(echoed(shorter.copy(entries = shorter.entries + Entry.User("earlier", final = true, at = 59_000)), sent))
    }

    @Test
    fun `sent before the first page was in, a message is echoed by its stamp and never by its words`() {
        val sent = PendingTurn("continue", startedAt = 60_000)
        // The first page brings the same words, said long before.
        assertFalse(echoed(stamped(Triple("continue", 1_000L, null)), sent))
        assertTrue(echoed(stamped(Triple("continue", 1_000L, null), Triple("continue", 61_000L, null)), sent))
        // The machine's clock may run a little behind the phone's.
        assertTrue(echoed(stamped(Triple("continue [Image #1]", 60_000 - ECHO_CLOCK_SLACK_MS, null)), sent))
        assertFalse(echoed(stamped(Triple("continue", 60_000 - ECHO_CLOCK_SLACK_MS - 1, null)), sent))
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
