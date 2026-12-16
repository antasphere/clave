package com.clave.core.chat

import com.clave.core.contract.AgentState
import com.clave.core.contract.FileAttachment
import com.clave.core.contract.FileDelivery
import com.clave.core.contract.ReturnedMessages
import com.clave.core.contract.ReturnedWhy
import com.clave.core.contract.SessionEvent
import com.clave.core.contract.WaitingMessage
import com.clave.core.contract.WaitingTakes
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The messages that wait for the agent: the reducer keeps them apart from the transcript, and the composer's words for them. */
class WaitingTest {
    private fun run(events: List<SessionEvent>, from: Conversation = emptyConversation): Conversation =
        events.fold(from) { state, event -> reduceConversation(state, Action.Event(event, at = 1)) }

    private val first = WaitingMessage("w1", "Also check the tests")
    private val second = WaitingMessage("w2", "And the README", clientMessageId = "m-0123456789abcdef01234567")

    @Test
    fun `waiting messages are the stack's, whole each time, and never entries`() {
        val c = run(
            listOf(
                SessionEvent.UserMessage(text = "Start"),
                SessionEvent.WaitingMessages(listOf(first, second), WaitingTakes.Step),
            ),
        )
        assertEquals(listOf(first, second), c.waiting)
        assertEquals(WaitingTakes.Step, c.takes)
        assertEquals("only the person's own message is in the transcript", 1, c.entries.size)

        // Told whole: the next list replaces the last, an empty one says nothing waits any more.
        val taken = run(listOf(SessionEvent.WaitingMessages(listOf(second), WaitingTakes.Step)), c)
        assertEquals(listOf(second), taken.waiting)
        val none = run(listOf(SessionEvent.WaitingMessages(emptyList(), WaitingTakes.Turn, ReturnedMessages(ReturnedWhy.Withdrawn, listOf(second)))), taken)
        assertTrue(none.waiting.isEmpty())
        assertEquals(WaitingTakes.Turn, none.takes)
        assertEquals("a message handed back is not drawn in the transcript", 1, none.entries.size)
    }

    @Test
    fun `nothing waits for a process that ended`() {
        val waiting = run(listOf(SessionEvent.WaitingMessages(listOf(first), WaitingTakes.Turn)))
        assertTrue(run(listOf(SessionEvent.StateChange(AgentState.Ended)), waiting).waiting.isEmpty())
        assertTrue(reduceConversation(waiting, Action.Exit(0)).waiting.isEmpty())
        // A working state keeps them: they wait for exactly that turn to end.
        assertEquals(listOf(first), run(listOf(SessionEvent.StateChange(AgentState.Working)), waiting).waiting)
    }

    @Test
    fun `the count line says how many wait and when they go`() {
        assertEquals("1 message waiting · Sent when this turn ends", waitingCountLine(1, WaitingTakes.Turn, "Pi"))
        assertEquals("2 messages waiting · Sent when this turn ends", waitingCountLine(2, null, "Pi"))
        assertEquals("2 messages waiting · Pi takes it at its next step", waitingCountLine(2, WaitingTakes.Step, "Pi"))
    }

    @Test
    fun `messages handed back come back as the person wrote them, another tab's left out`() {
        val delivered = WaitingMessage("w3", "$ANONYMOUS_PROVENANCE_HEADER\nDo this")
        assertEquals("Also check the tests\n\nAnd the README", returnedText(listOf(first, delivered, second.copy(text = "And the README  \n"))))
        assertEquals("", returnedText(listOf(WaitingMessage("w4", "   "))))
        val file = FileAttachment(id = "f1", label = "File #1", path = "/tmp/a.txt", name = "a.txt", mimeType = "text/plain", size = 3, delivery = FileDelivery.Reference)
        assertEquals(listOf(file), returnedFiles(listOf(first.copy(attachments = listOf(file)), second.copy(attachments = listOf(file)))))
    }

    @Test
    fun `the composer says why messages came back`() {
        assertEquals("Withdrawn before the agent read it.", returnedNotice(ReturnedWhy.Withdrawn, 1))
        assertEquals("The turn stopped before the agent read them.", returnedNotice(ReturnedWhy.Stopped, 2))
        assertEquals("The session ended before the agent read it.", returnedNotice(ReturnedWhy.Ended, 1))
        assertEquals("The agent refused it before reading it.", returnedNotice(ReturnedWhy.Refused, 1))
    }
}
