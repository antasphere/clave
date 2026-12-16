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
 * Where a conversation stood at one moment: the ordinal of its first entry and the ordinal its
 * next entry would take. Ordinals are comparable with it only while the conversation was not
 * read again from its first page ([comparableWith]).
 */
data class TranscriptMark(val first: Int, val next: Int)

/** Where [conversation] stands now: what a send records as it begins. */
fun markOf(conversation: Conversation): TranscriptMark =
    TranscriptMark(conversation.first, conversation.first + conversation.entries.size)

/**
 * Whether [conversation]'s ordinals still mean what they meant at [mark]. A page of the past
 * lowers `first` and moves no entry's ordinal; a conversation read again from its first page
 * (a re-subscription) starts over at zero, above a `first` that pages had lowered, and its
 * ordinals then name other entries. A re-reading that leaves `first` where it was cannot be
 * told apart here: its ordinals can only have moved down, so the mark then matches late, never early.
 */
private fun comparableWith(conversation: Conversation, mark: TranscriptMark): Boolean = conversation.first <= mark.first

/**
 * A message this phone sent that the conversation does not show yet: its text and files as the
 * composer held them, when the send began, the id it went under once the machine accepted it
 * (null while the write is out), and where the conversation stood when the send began (null
 * when the first page was not in yet, so nothing could be counted).
 */
data class PendingTurn(
    val text: String,
    val attachments: List<Attachment> = emptyList(),
    val startedAt: Long,
    val clientMessageId: String? = null,
    val mark: TranscriptMark? = null,
)

/** How far the machine's clock may run behind the phone's and its stamp still count as "after the send". */
const val ECHO_CLOCK_SLACK_MS: Long = 5_000

/**
 * Whether the conversation now says [pending] itself, so the phone's own copy of it goes. A
 * message of the person's own counts as its echo:
 *
 * - under the send's id, whatever else: the servers of today say the id back;
 * - else by its place, at or past the mark, while the mark's ordinals are still comparable;
 * - else by its stamp. Where the place could be counted and said no, only a stamp no earlier
 *   than the send (a re-reading the mark could not see). Where nothing could be counted (the
 *   first page was not in at the send, or the conversation was read again), a stamp up to
 *   [ECHO_CLOCK_SLACK_MS] before it, for a machine whose clock runs behind.
 *
 * Never by its words: the same words may have been said before ("continue"), and an older
 * message taken for the echo would hide a message that has not arrived.
 */
fun echoed(conversation: Conversation, pending: PendingTurn): Boolean {
    val id = pending.clientMessageId
    val mark = pending.mark?.takeIf { comparableWith(conversation, it) }
    val since = if (mark != null) pending.startedAt else pending.startedAt - ECHO_CLOCK_SLACK_MS
    return conversation.entries.withIndex().any { (index, entry) ->
        if (entry !is Entry.User || parseDelivery(entry.text) != null) return@any false
        (id != null && entry.clientMessageId == id) ||
            (mark != null && conversation.first + index >= mark.next) ||
            entry.at >= since
    }
}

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
