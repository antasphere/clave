package com.clave.ui.screens

import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.clave.core.chat.Block
import com.clave.core.chat.Entry
import com.clave.core.chat.OlderStep
import com.clave.core.chat.SearchMatch
import com.clave.core.chat.blockKey
import com.clave.core.chat.newerMatch
import com.clave.core.chat.olderMatch
import com.clave.core.chat.parseDelivery
import com.clave.core.chat.searchNeedle
import com.clave.core.chat.searchPosition
import com.clave.core.chat.searchStatus
import com.clave.ui.chat.statusFieldTexts
import com.clave.ui.components.SearchMarks
import com.clave.ui.markdown.MdBlock
import com.clave.ui.markdown.mdOccurrences
import com.clave.ui.theme.ClaveColors

/*
 * Find in this conversation (PRDCT-6332): the walk the desktop's `useTranscriptSearch` keeps
 * (plugins/chat-view/src/search.ts), held for one open chat. The rules of a match and of a step
 * are core's (core/chat Search.kt); this keeps where the walk stands: the query and the one it
 * settled on, the current match by its block's key and its place in the block (a key holds when
 * a page of the past is put in front), and the reading of older pages until a match or the start.
 */

/** A match by the block that holds it and which occurrence it is there: what survives a page put in front. */
data class MatchRef(val key: String, val k: Int)

private val SearchMatch.ref: MatchRef get() = MatchRef(key, k)

/** How long the query settles before it is searched, as on the desktop. */
const val SEARCH_DEBOUNCE_MS: Long = 200

/** The search of one chat, open or closed. Every field is snapshot state, read by the screen. */
@Stable
class TranscriptSearch {
    var open by mutableStateOf(false)
        private set
    var query by mutableStateOf("")
        private set

    /** The query once it settled: what the matches are of. */
    var settled by mutableStateOf("")
        private set
    var current by mutableStateOf<MatchRef?>(null)
        private set

    /** Older pages are being read for a match above the oldest one. */
    var paging by mutableStateOf(false)
        private set

    /** The walk has met the start of the conversation. */
    var atStart by mutableStateOf(false)
        private set

    /** Counts the moves to a match: each brings its words into view. */
    var reveal by mutableIntStateOf(0)
        private set

    /** The match the older walk stood on when it went to read the past; [reading] says whether it waits. */
    private var anchor: MatchRef? = null
    private var reading = false

    fun show() {
        open = true
    }

    fun close() {
        open = false
        query = ""
        settled = ""
        current = null
        stopReading()
        atStart = false
    }

    fun type(text: String) {
        query = text
    }

    /** Whether the query typed has not been searched yet. */
    val pending: Boolean get() = searchNeedle(query) != searchNeedle(settled)

    /** The query settled: the walk starts over on the newest match. */
    fun settle(matches: List<SearchMatch>) {
        settled = query
        stopReading()
        atStart = false
        current = null
        matches.lastOrNull()?.let { select(it) }
    }

    /** Where the current match is among [matches], -1 for none. */
    fun index(matches: List<SearchMatch>): Int {
        val at = current ?: return -1
        return matches.indexOfFirst { it.key == at.key && it.k == at.k }
    }

    /** The count the field says. */
    fun status(matches: List<SearchMatch>): String =
        searchStatus(query, matches.size, searchPosition(matches.size, index(matches)), pending, paging, atStart)

    private fun select(match: SearchMatch) {
        current = match.ref
        reveal++
    }

    /** The next match up; at the oldest of what is loaded, the past is read when there is more ([more]). */
    fun older(matches: List<SearchMatch>, more: Boolean) {
        if (searchNeedle(settled).isEmpty() || paging) return
        val index = index(matches)
        when (val step = olderMatch(index, matches.size, more)) {
            is OlderStep.Select -> select(matches[step.index])
            OlderStep.ReadPast -> readPast(if (index == 0) matches[0].ref else null)
            is OlderStep.Wrap -> {
                atStart = true
                matches.getOrNull(step.index)?.let(::select)
            }
        }
    }

    /** The next match down, the oldest after the newest. */
    fun newer(matches: List<SearchMatch>) {
        if (searchNeedle(settled).isEmpty() || paging) return
        matches.getOrNull(newerMatch(index(matches), matches.size))?.let(::select)
    }

    /** "Search earlier messages": read older pages until a match above the oldest one, or the start. */
    fun searchEarlier(matches: List<SearchMatch>) {
        if (searchNeedle(settled).isEmpty() || paging) return
        readPast(matches.firstOrNull()?.ref)
    }

    private fun readPast(from: MatchRef?) {
        anchor = from
        reading = true
        paging = true
    }

    private fun stopReading() {
        anchor = null
        reading = false
        paging = false
    }

    /**
     * The transcript as it stands while older pages are read: a match above the one the walk
     * stood on is selected and the reading stops; with nothing older left, the start is said and
     * the walk goes to the newest. True while another page is still to be read.
     */
    fun onPage(matches: List<SearchMatch>, more: Boolean): Boolean {
        if (!reading) return false
        val from = anchor
        val at = if (from == null) matches.size else matches.indexOfFirst { it.key == from.key && it.k == from.k }
        if (at > 0) {
            stopReading()
            select(matches[at - 1])
            return false
        }
        if (!more) {
            stopReading()
            atStart = true
            matches.lastOrNull()?.let(::select)
            return false
        }
        return true
    }

    /** A page was asked for and nothing came (a read that failed): the reading stops where it is. */
    fun pageFailed() {
        stopReading()
    }
}

@Composable
fun rememberTranscriptSearch(): TranscriptSearch = remember { TranscriptSearch() }

/** Each block's key as the transcript holds it: the core's when given, else by its place counted from the oldest. */
internal fun transcriptKeys(blocks: List<Block>, given: List<String>): List<String> =
    if (given.size == blocks.size) given else blocks.mapIndexed { index, block -> blockKey(block) { index } }

/** The words of a user turn as it is drawn: a message another tab sent by its body. */
internal fun turnBody(entry: Entry.User): String = (parseDelivery(entry.text)?.body ?: entry.text).trimEnd()

/**
 * The marks of each row of the transcript that holds words a search found, by the row's key:
 * every row of [needle] gets its soft marks, and the rows of the block holding [current] share
 * its occurrence, counted across them in the order they are drawn (an answer's prose blocks,
 * then its card). The current match is also where the transcript scrolls: the key of its row is
 * [SearchLayout.focus]. When the words drawn count fewer than the message's text (a link's
 * address is not drawn), the last one drawn stands for it, as on the desktop.
 */
internal data class SearchLayout(val marks: Map<String, SearchMarks>, val focus: String?)

internal fun searchLayout(
    rows: List<Pair<String, String>>,
    count: (rowKey: String) -> Int,
    needle: String,
    current: MatchRef?,
): SearchLayout {
    if (needle.isEmpty()) return SearchLayout(emptyMap(), null)
    val marks = HashMap<String, SearchMarks>()
    var focus: String? = null
    // rows: (block key, row key), in the order drawn.
    val byBlock = rows.groupBy({ it.first }, { it.second })
    for ((block, rowKeys) in byBlock) {
        if (current == null || current.key != block) {
            rowKeys.forEach { marks[it] = SearchMarks(needle) }
            continue
        }
        val counts = rowKeys.map(count)
        val total = counts.sum()
        val k = if (total == 0) -1 else current.k.coerceAtMost(total - 1)
        var before = 0
        rowKeys.forEachIndexed { i, row ->
            val inRow = if (k >= before && k < before + counts[i]) k - before else -1
            if (inRow >= 0) focus = row
            marks[row] = SearchMarks(needle, inRow)
            before += counts[i]
        }
        if (focus == null) focus = rowKeys.firstOrNull()
    }
    return SearchLayout(marks, focus)
}

/** How many times [needle] occurs in what a markdown block of an answer draws. */
internal fun proseCount(block: MdBlock, needle: String): Int = mdOccurrences(block, needle)

/** How many times [needle] occurs in what a status card draws. */
internal fun cardCount(card: com.clave.core.chat.StatusCard, needle: String, colors: ClaveColors): Int =
    statusFieldTexts(card, colors).sumOf { com.clave.core.chat.occurrences(it, needle) }
