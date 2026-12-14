/**
 * The messages that wait for the agent (PRDCT-4566): written while it works, not taken yet. A
 * chat whose agent takes a message only once its turn ends (OpenCode) or at its next step (Pi)
 * holds it in the stack above the composer, outside the conversation, so each answer is drawn
 * under the message it answers. The words are the desktop's (`plugins/chat-view/src/waiting.ts`)
 * where it has them; what a message handed back says is the server's (`HANDED_BACK` in
 * `packages/server/src/sessions/writes.ts`), as a sentence.
 */
package com.clave.core.chat

import com.clave.core.contract.Attachment
import com.clave.core.contract.ReturnedWhy
import com.clave.core.contract.WaitingMessage
import com.clave.core.contract.WaitingTakes

/** The stack's count line: how many messages wait, and when they go. */
fun waitingCountLine(count: Int, takes: WaitingTakes?): String {
    val messages = if (count == 1) "1 message waiting" else "$count messages waiting"
    return if (takes == WaitingTakes.Step) "$messages: sent at the next step" else "$messages: sent after this turn"
}

/**
 * The words of messages handed back, as the composer takes them: in the order written, a blank
 * line between them. Another tab's message is never the person's to edit, so it does not come
 * back (the desktop's `returnedText`).
 */
fun returnedText(messages: List<WaitingMessage>): String =
    messages
        .filter { parseDelivery(it.text) == null }
        .map { it.text.trimEnd() }
        .filter { it.isNotBlank() }
        .joinToString("\n\n")

/** The files of messages handed back, each once, another tab's message left out as its words are. */
fun returnedFiles(messages: List<WaitingMessage>): List<Attachment> =
    messages.filter { parseDelivery(it.text) == null }.flatMap { it.attachments.orEmpty() }.distinctBy { it.id }

/** What the composer says of messages handed back to it, by why they left the session unsent. */
fun returnedNotice(why: ReturnedWhy, count: Int): String {
    val it = if (count == 1) "it" else "them"
    return when (why) {
        ReturnedWhy.Withdrawn -> "Taken back before the agent read $it."
        ReturnedWhy.Stopped -> "The turn stopped before the agent read $it."
        ReturnedWhy.Ended -> "The session ended before the agent read $it."
        ReturnedWhy.Refused -> "The agent refused $it before reading $it."
    }
}
