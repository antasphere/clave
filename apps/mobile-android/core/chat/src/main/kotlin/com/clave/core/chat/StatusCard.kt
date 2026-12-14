/**
 * The status card (PRDCT-5166): what an agent's answer ends on when its writing style asks
 * for one, and how the phone reads it back.
 *
 * Ported from the desktop's `src/shared/status-card.ts` (Clave, MIT), semantics unchanged: the
 * agent ends the message that hands the turn back with one fenced block tagged
 * `clave-status`; the reducer takes that block out of the answer and the chat draws it as a
 * card under the words. The reader takes the agent's word and nothing else: a block that is
 * not the last thing of the message, that sits inside another fence (an answer quoting the
 * format) or that names no field is not a card, and the text is then left exactly as written.
 * The desktop's file is the original: a change there is a change here.
 */
package com.clave.core.chat

/** The info string of the block's fence. */
const val STATUS_FENCE: String = "clave-status"

/** A field is one line of prose: longer is clipped, never refused. */
const val STATUS_FIELD_MAX: Int = 600

/** More decisions than a card can hold are dropped past this many. */
const val STATUS_DECIDE_MAX: Int = 5

/** A status as the agent wrote it. */
data class StatusCard(
    /** What the work is, in a few words; null when the agent left it out. */
    val doing: String? = null,
    /** Where it stands; null when left out. */
    val where: String? = null,
    /** The decisions waiting on the person, in the agent's order. */
    val decide: List<String> = emptyList(),
    /** The one thing the person must do now; null when nothing is owed (the agent wrote
     *  "nothing", or left the line out). */
    val next: String? = null,
)

/** Whether the status asks something of the person: a decision, or a next step that is theirs. */
fun statusNeedsYou(card: StatusCard): Boolean = card.decide.isNotEmpty() || card.next != null

/** `key: value`, behind an optional list bullet and optional bold marks, which a model adds from habit. */
private val FIELD = Regex("^\\s*(?:[-*]\\s+)?(?:\\*\\*)?(doing|where|decide|next)(?:\\*\\*)?\\s*:(?:\\*\\*)?\\s*(.*)$", RegexOption.IGNORE_CASE)

/** The words that say nothing is owed, as the whole of a `next` or a `decide` line. */
private val NOTHING = setOf("nothing", "none", "n/a")
private val QUOTES_AROUND = Regex("^[\"'“”‘’]+|[\"'“”‘’.!]+$")
private val DASHES = Regex("^[-–—]+$")

/**
 * Whether a `next` or a `decide` line says nothing is owed: the rule's own word and nothing
 * else (in any case, in quotes, with a full stop), or a dash. A line that says more is the
 * agent's own words and is kept as written, whatever it opens on: no reading of free prose
 * tells a real ask from a finished turn, so nothing is read into it.
 */
private fun saysNothing(value: String): Boolean {
    val said = value.trim().replace(QUOTES_AROUND, "").trim().lowercase()
    return said in NOTHING || DASHES.matches(said)
}

private fun clip(value: String): String =
    if (value.length > STATUS_FIELD_MAX) value.substring(0, STATUS_FIELD_MAX - 1).trimEnd() + "…" else value

private enum class Key { Doing, Where, Decide, Next }

/**
 * The fields of a block's inner lines, or null when it names none. A line that opens with no
 * key continues the field before it (a model wraps). A block that names a field and says
 * nothing in it ("next: nothing" alone) is still the agent's status: a card that owes nothing.
 */
private fun readFields(lines: List<String>): StatusCard? {
    var doing: String? = null
    var where: String? = null
    val decide = mutableListOf<String>()
    var next: String? = null
    var last: Pair<Key, Int>? = null
    var named = false
    fun put(key: Key, value: String, at: Int?): Int? {
        if (key == Key.Decide) {
            if (at != null) {
                decide[at] = clip("${decide[at]} $value".trim())
                return at
            }
            // "decide: nothing" is no decision: a model writes the line it was told to leave out.
            if (value.isEmpty() || saysNothing(value)) return null
            if (decide.size >= STATUS_DECIDE_MAX) return null
            decide.add(clip(value))
            return decide.size - 1
        }
        val current = when (key) { Key.Doing -> doing; Key.Where -> where; else -> next }
        val joined = if (at != null && !current.isNullOrEmpty()) "$current $value".trim() else value
        val stored = if (joined.isNotEmpty()) clip(joined) else null
        when (key) {
            Key.Doing -> doing = stored
            Key.Where -> where = stored
            else -> next = stored
        }
        return 0
    }
    for (raw in lines) {
        val line = raw.trim()
        if (line.isEmpty()) continue
        val match = FIELD.find(line)
        if (match != null) {
            val key = Key.valueOf(match.groupValues[1].lowercase().replaceFirstChar { it.uppercaseChar() })
            named = true
            val at = put(key, match.groupValues[2].trim(), null)
            last = at?.let { key to it }
        } else {
            val (key, at) = last ?: continue
            put(key, line, at)
        }
    }
    if (!named) return null
    if (next != null && saysNothing(next!!)) next = null
    return StatusCard(doing, where, decide.toList(), next)
}

private data class Fence(val char: Char, val length: Int, val info: String)

private val FENCE = Regex("^ {0,3}(`{3,}|~{3,})(.*)$")

/** A line that opens or closes a fence: up to three spaces, then three or more backticks or
 *  tildes, then the info string (CommonMark). */
private fun fenceOf(line: String): Fence? {
    val match = FENCE.find(line) ?: return null
    val run = match.groupValues[1]
    val info = match.groupValues[2].trim()
    // A backtick fence's info string holds no backtick: that is inline code.
    if (run[0] == '`' && info.contains('`')) return null
    return Fence(run[0], run.length, info)
}

private class Scan(val start: Int) {
    val inner = mutableListOf<String>()
    var closed = false
    var trailed = false
}

/** The last `clave-status` block written at the top level of a message: one walk over its
 *  lines, tracking the fence each line is inside, so a block quoted in another fence is never
 *  taken for the message's own. */
private fun scan(text: String): Scan? {
    var found: Scan? = null
    var open: Pair<Fence, Boolean>? = null
    var offset = 0
    for (line in text.split("\n")) {
        val fence = fenceOf(line.removeSuffix("\r"))
        val opened = open
        if (opened != null) {
            val (outer, status) = opened
            val closes = fence != null && fence.char == outer.char && fence.length >= outer.length && fence.info.isEmpty()
            if (closes) {
                if (status) found?.closed = true
                open = null
            } else if (status) {
                found?.inner?.add(line)
            }
        } else if (fence != null) {
            val status = fence.info.lowercase() == STATUS_FENCE
            open = fence to status
            if (status) found = Scan(offset)
        } else if (found?.closed == true && line.isNotBlank()) {
            found.trailed = true
        }
        // A fence opened after the block is something written after it too.
        val now = open
        if (found?.closed == true && now != null && !now.second) found.trailed = true
        offset += line.length + 1
    }
    return found
}

/** A finished message: its words ([first]) and its card ([second]). The card is null, and the
 *  words the text untouched, unless the message ENDS with one closed, top-level `clave-status`
 *  block that names a field. */
fun readStatusCard(text: String): Pair<String, StatusCard?> {
    if (!text.contains(STATUS_FENCE)) return text to null
    val found = scan(text)
    if (found == null || !found.closed || found.trailed) return text to null
    val card = readFields(found.inner) ?: return text to null
    return text.substring(0, found.start).trimEnd() to card
}

private val MAY_OPEN = Regex("^ {0,3}(?:`{3,}|~{3,})(.*)$")

/** The start of a fence line that may still become the block's opening: a fence alone, or one
 *  followed by the beginning of the tag, as the stream delivers it. */
private fun mayOpenStatus(line: String): Boolean {
    val match = MAY_OPEN.find(line) ?: return false
    return STATUS_FENCE.startsWith(match.groupValues[1].trimStart().lowercase())
}

/** Whether the text ends inside a fence it has not closed. */
private fun insideFence(text: String): Boolean {
    var open: Fence? = null
    for (line in text.split("\n")) {
        val fence = fenceOf(line.removeSuffix("\r"))
        val outer = open
        if (outer != null) {
            if (fence != null && fence.char == outer.char && fence.length >= outer.length && fence.info.isEmpty()) open = null
        } else if (fence != null) {
            open = fence
        }
    }
    return open != null
}

/**
 * A message still being written: what to show of it now ([first]) and what to hold back
 * ([second]), so the block never flashes as code on its way in. Held: a top-level
 * `clave-status` block from its opening fence on, while nothing follows it; and a last,
 * unfinished line that may yet be that fence. `first + second` is always the text as given.
 */
fun holdStatusTail(text: String): Pair<String, String> {
    val lastBreak = text.lastIndexOf('\n')
    val lastLine = text.substring(lastBreak + 1)
    val tagged = text.contains(STATUS_FENCE)
    val opening = !tagged && mayOpenStatus(lastLine)
    // The common frame: no block in sight, and the line being written is not a fence.
    if (!tagged && !opening) return text to ""
    if (tagged) {
        val found = scan(text)
        if (found != null && !found.trailed) return text.substring(0, found.start) to text.substring(found.start)
        if (!mayOpenStatus(lastLine)) return text to ""
    }
    // The last line may be the block's fence: held only when it would open a fence, which a
    // line inside another fence never does.
    val before = text.substring(0, lastBreak + 1)
    if (insideFence(before)) return text to ""
    return before to lastLine
}

/** The card as plain lines, for where a card cannot be drawn. */
fun statusCardLines(card: StatusCard): List<String> = buildList {
    card.doing?.takeIf { it.isNotEmpty() }?.let { add("Doing: $it") }
    card.where?.takeIf { it.isNotEmpty() }?.let { add("Where: $it") }
    for (decision in card.decide) add("To decide: $decision")
    add("Next: ${card.next ?: "nothing"}")
}

/**
 * The answer whose card is current (the desktop's `status-current.ts`): the conversation's last
 * answer with anything to draw, when it carries a card and the person has not written since;
 * null otherwise. A status the person answered is history: drawn quieter, still whole.
 */
fun currentCard(entries: List<Entry>): Entry.Assistant? {
    for (i in entries.indices.reversed()) {
        val entry = entries[i]
        if (entry is Entry.User && !entry.withdrawn) return null
        if (entry is Entry.Assistant && hasContent(entry)) return if (entry.card != null) entry else null
    }
    return null
}
