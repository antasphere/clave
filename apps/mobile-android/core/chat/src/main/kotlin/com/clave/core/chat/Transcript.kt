/**
 * The transcript a view draws, with what the view needs to hold its place while the
 * conversation moves: a key per block that stays the block's own, the message a phone has
 * just sent and the conversation has not said yet, and since when the agent has been working.
 */
package com.clave.core.chat

import com.clave.core.contract.AgentState
import com.clave.core.contract.Attachment
import java.util.IdentityHashMap

/** The grouped blocks, oldest first, and the key of each, in the same order. */
data class Transcript(val blocks: List<Block>, val keys: List<String>)

val emptyTranscript: Transcript = Transcript(emptyList(), emptyList())

/**
 * A conversation's transcript: its visible entries grouped, each block under a key that only
 * the block's own change can move. An entry's ordinal is `first + index`, and a page of the
 * past lowers `first` by its size, so neither a block arriving at the end nor a page put in
 * front renames a block already on screen. A view that keys its rows by anything else (a
 * position counted from either end) loses its place on one of the two.
 *
 * Two blocks never share a key: a page boundary can split one tool call into two entries of
 * the same id, and a list that meets a key twice stops drawing.
 */
fun transcriptOf(conversation: Conversation): Transcript {
    val ordinals = IdentityHashMap<Entry, Int>()
    conversation.entries.forEachIndexed { index, entry -> ordinals[entry] = conversation.first + index }
    val blocks = groupEntries(visibleEntries(conversation.entries))
    val used = HashSet<String>()
    val keys = blocks.map { block ->
        val key = blockKey(block) { ordinals[it] }
        if (used.add(key)) key else generateSequence(2) { it + 1 }.map { "$key~$it" }.first(used::add)
    }
    return Transcript(blocks, keys)
}

/**
 * A message this phone sent that the conversation does not show yet: its text and files as the
 * composer held them, when the send began, the id the send went under once it is known, and
 * [mark], the ordinal the next entry of the conversation would take when the send began (null
 * when the first page was not in yet, so no entry could be counted).
 */
data class PendingTurn(
    val text: String,
    val attachments: List<Attachment> = emptyList(),
    val startedAt: Long,
    val clientMessageId: String? = null,
    val mark: Int? = null,
)

/**
 * Whether the conversation now says [pending] itself, so the phone's own copy of it goes: the
 * message under the send's id; or, for a server that does not say the id back, a message of
 * the person's own that arrived after the send began (at or past [PendingTurn.mark]); or, when
 * nothing could be counted at the send, one with the same words or stamped no earlier than
 * the send ([ECHO_CLOCK_SLACK_MS] allowed for two clocks that disagree).
 */
fun echoed(conversation: Conversation, pending: PendingTurn): Boolean {
    val id = pending.clientMessageId
    val mark = pending.mark
    return conversation.entries.withIndex().any { (index, entry) ->
        if (entry !is Entry.User || parseDelivery(entry.text) != null) return@any false
        when {
            id != null && entry.clientMessageId == id -> true
            mark != null -> conversation.first + index >= mark
            else -> entry.text.trim() == pending.text.trim() || entry.at >= pending.startedAt - ECHO_CLOCK_SLACK_MS
        }
    }
}

/** How far the machine's clock may run behind the phone's and its stamp still count as "after the send". */
const val ECHO_CLOCK_SLACK_MS: Long = 5_000

/** The ordinal the conversation's next entry takes: what [PendingTurn.mark] records at a send. */
fun nextOrdinal(conversation: Conversation): Int = conversation.first + conversation.entries.size

/**
 * Whether the transcript owes the reader a sign that the agent is at work: it works, and its
 * last visible word is not an answer still being written (which breathes by itself).
 */
fun worksSilently(conversation: Conversation): Boolean {
    if (conversation.state != AgentState.Working) return false
    val last = visibleEntries(conversation.entries).lastOrNull()
    return !(last is Entry.Assistant && !last.final)
}

/**
 * Since when the agent has been on the turn it works on: the person's last message, or the
 * message on its way when it is newer; null when the conversation holds neither.
 */
fun workingSince(conversation: Conversation, pending: PendingTurn? = null): Long? {
    val asked = conversation.entries.lastOrNull { it is Entry.User && !it.withdrawn }?.at
    val sent = pending?.startedAt
    return listOfNotNull(asked, sent).maxOrNull()
}
