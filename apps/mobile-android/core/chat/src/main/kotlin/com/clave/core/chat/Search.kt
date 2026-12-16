/**
 * Find in this conversation (PRDCT-6332): what is searched, how a word matches, and how the
 * walk from one match to the next goes.
 *
 * Ported from the desktop's `plugins/chat-view/src/search.ts` and the field's words in
 * `src/renderer/src/views/PaneSearch.tsx` (Clave, MIT), semantics unchanged:
 *
 * - What is searched: the messages as they read, the reader's (a message another tab sent by
 *   its body) and the agent's, the status card under an answer (its fields, never its
 *   labels), and the errors. Tool calls and permission cards are not: their words sit behind
 *   a closed row, and a match there would point at nothing on screen.
 * - How a word matches: the query trimmed, compared without regard to case, occurrences
 *   counted without overlap. Accents are not folded: the desktop does not fold them, so
 *   "cafe" does not find "café" there and does not here.
 * - The first match shown is the newest; "older" walks up and "newer" down, wrapping.
 */
package com.clave.core.chat

/** The query as it is matched: trimmed; an empty one matches nothing. */
fun searchNeedle(query: String): String = query.trim()

/**
 * Where [needle] starts in [text], case-insensitively and without overlap, in order. Compared
 * character by character, so every start is an index into [text] itself (lowering a whole
 * text first can change its length and shift every index after the change).
 */
fun matchStarts(text: String, needle: String): List<Int> {
    if (needle.isEmpty() || needle.length > text.length) return emptyList()
    val out = ArrayList<Int>()
    var at = 0
    while (at <= text.length - needle.length) {
        if (text.regionMatches(at, needle, 0, needle.length, ignoreCase = true)) {
            out.add(at)
            at += needle.length
        } else {
            at++
        }
    }
    return out
}

/** How many times [needle] occurs in [text], counted as [matchStarts] counts. */
fun occurrences(text: String, needle: String): Int = matchStarts(text, needle).size

/** An answer's words, then its status card's fields in the order the card draws them. */
private fun answerTexts(answer: Entry.Assistant): List<String> = buildList {
    add(answer.text)
    val card = answer.card ?: return@buildList
    card.doing?.let(::add)
    card.where?.let(::add)
    addAll(card.decide)
    card.next?.let(::add)
}

/** The texts a block shows as messages, in order: every user, assistant and error entry in it. */
fun searchTexts(block: Block): List<String> = when (block) {
    is Entry.User -> if (block.withdrawn) emptyList() else listOf(parseDelivery(block.text)?.body ?: block.text)
    is Entry.Assistant -> answerTexts(block)
    is Entry.Error -> listOf(block.message)
    is Block.DeliveryGroup -> block.messages.flatMap { searchTexts(it) }
    // A call's input and output, a permission's request: never a message.
    is Entry.Tool, is Entry.Permission, is Block.ToolGroup, is Block.ApprovalGroup -> emptyList()
}

/** One match: its block, by place and by key, and which occurrence it is within that block. */
data class SearchMatch(val block: Int, val key: String, val k: Int)

/** Every occurrence of [query] across [blocks] (keyed by [keys], in the same order), oldest first. */
fun findMatches(blocks: List<Block>, keys: List<String>, query: String): List<SearchMatch> {
    val needle = searchNeedle(query)
    if (needle.isEmpty()) return emptyList()
    val out = ArrayList<SearchMatch>()
    blocks.forEachIndexed { index, block ->
        var k = 0
        for (text in searchTexts(block)) {
            repeat(occurrences(text, needle)) { out.add(SearchMatch(index, keys[index], k++)) }
        }
    }
    return out
}

/** Where a match stands in the count the field shows: the newest is 1. Zero for none. */
fun searchPosition(total: Int, index: Int): Int = if (index in 0 until total) total - index else 0

/** The match "newer" goes to from [index] among [total]: the next one down, the oldest after the newest. */
fun newerMatch(index: Int, total: Int): Int = if (total == 0) -1 else if (index in 0 until total - 1) index + 1 else 0

/** What "older" does from a match. */
sealed interface OlderStep {
    /** The match above. */
    data class Select(val index: Int) : OlderStep

    /** None above in what is loaded, and the conversation has older pages: read them. */
    data object ReadPast : OlderStep

    /** None above and nothing older: the start is reached, the walk wraps to the newest ([index], -1 for none). */
    data class Wrap(val index: Int) : OlderStep
}

/** "Older" from [index] among [total] matches, [more] whether older pages are left to read. */
fun olderMatch(index: Int, total: Int, more: Boolean): OlderStep = when {
    index > 0 -> OlderStep.Select(index - 1)
    more -> OlderStep.ReadPast
    else -> OlderStep.Wrap(total - 1)
}

/**
 * The field's few words beside the query: nothing while it is empty or settling, "Searching
 * earlier…" while older pages are read, "No matches" (or "No matches in this session" once the
 * start is reached), else "2 of 5", with " · start" once the walk has met the start.
 */
fun searchStatus(query: String, total: Int, position: Int, pending: Boolean, paging: Boolean, atStart: Boolean): String = when {
    searchNeedle(query).isEmpty() -> ""
    paging -> "Searching earlier…"
    pending -> ""
    total == 0 -> if (atStart) "No matches in this session" else "No matches"
    else -> "$position of $total" + if (atStart) " · start" else ""
}
