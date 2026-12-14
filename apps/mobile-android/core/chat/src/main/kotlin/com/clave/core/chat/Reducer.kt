/**
 * The conversation reducer of the chat: the joining of `assistant_text` deltas until
 * `final`, the pairing of a tool call with its result by id, the permission cards and
 * what the kernel's state does to them, the pages of the past put in front.
 *
 * Ported from the phone's `apps/mobile/src/chat/reducer.ts`, itself the desktop's
 * `plugins/chat-view/src/reducer.ts` (Clave, MIT), semantics unchanged. The
 * desktop's file is the original: a change there is a change here.
 */
package com.clave.core.chat

import com.clave.core.contract.AgentState
import com.clave.core.contract.Attachment
import com.clave.core.contract.BackgroundTask
import com.clave.core.contract.FormAnswer
import com.clave.core.contract.HistoryItem
import com.clave.core.contract.IdLabel
import com.clave.core.contract.SessionEvent
import com.clave.core.contract.WaitingMessage
import com.clave.core.contract.WaitingTakes
import com.clave.core.ports.Clock
import com.clave.core.ports.SystemClock
import kotlinx.serialization.json.JsonElement

/** One row of the transcript. An entry is a [Block] too: everything but a tool renders alone. */
sealed interface Entry : Block {
    val at: Long

    data class User(
        val text: String,
        val final: Boolean,
        override val at: Long,
        val attachments: List<Attachment>? = null,
        /** The reader stopped the turn this message started (`turn_interrupted`). */
        val interrupted: Boolean = false,
        /** Taken back before the agent answered anything; undone if an answer arrives. */
        val withdrawn: Boolean = false,
        /** The id the client sent it under, when the server says it back: how a phone knows its own send. */
        val clientMessageId: String? = null,
    ) : Entry

    data class Assistant(
        val text: String,
        val final: Boolean,
        override val at: Long,
        /** The status the message ended on, taken out of [text] ([readStatusCard], PRDCT-5166):
         *  drawn as a card under the words. */
        val card: StatusCard? = null,
        /** The end of a message still being written that may be its status block, kept out of
         *  [text] until the message is final ([holdStatusTail]), so the block never shows as
         *  code on its way in. */
        val held: String? = null,
    ) : Entry

    data class Tool(
        val id: String,
        val name: String? = null,
        val input: JsonElement? = null,
        val output: JsonElement? = null,
        val complete: Boolean,
        /** The adapter's word that this call failed, never a guess read off the output. */
        val failed: Boolean = false,
        override val at: Long,
    ) : Entry

    data class Permission(
        val request: SessionEvent.PermissionRequest,
        val answer: String? = null,
        val answers: Map<String, String>? = null,
        /** The kernel left blocked while this request was open: the adapter no longer holds
         *  it (abandoned, or answered by another client). */
        val answeredElsewhere: Boolean = false,
        /** Withdrawn for good by the provider; a later blocked state cannot reopen it. */
        val abandoned: Boolean = false,
        /** A hosted form still open: the fields the agent set from what the person said, and
         *  what the person typed into it elsewhere (`permission_updated`), by question key. */
        val draft: Map<String, FormAnswer>? = null,
        /** The agent's word under a field it could not fill, by question key; gone as the field changes. */
        val notes: Map<String, String>? = null,
        override val at: Long,
    ) : Entry

    data class Error(val message: String, override val at: Long) : Entry
}

data class PermissionModeState(val mode: String, val modes: List<IdLabel>)

/** How full the agent's context is, as it last said (`context_usage`); [window] unknown is null. */
data class ContextUsageState(val used: Long, val window: Long?) {
    /** The share of the window used, 0 to 1; null while the window is unknown. */
    val fraction: Float? get() = window?.takeIf { it > 0 }?.let { (used.toDouble() / it).coerceIn(0.0, 1.0).toFloat() }
}

data class Conversation(
    val entries: List<Entry> = emptyList(),
    /** The ordinal of `entries[0]`: `first + index` is an entry's key for good; only a page
     *  of the past moves it, so no entry on screen changes key. */
    val first: Int = 0,
    val state: AgentState = AgentState.Idle,
    val model: String? = null,
    val effort: String? = null,
    val permissionMode: PermissionModeState? = null,
    /** The main agent's context use; a subagent's own use is its transcript's, never this. */
    val contextUsage: ContextUsageState? = null,
    /** What runs in the background right now (subagents, background shells), as last said. */
    val backgroundTasks: List<BackgroundTask> = emptyList(),
    /** What each permission request does, by its id, as the host read it
     *  (`permission_explained`): kept apart from the entries, so a reading that arrives before
     *  its request, or a page of the past without the request, is not lost. */
    val explained: Map<String, SessionEvent.PermissionExplained> = emptyMap(),
    val exitCode: Int? = null,
    /** The last fatal error the stream carried, for the phone's `error` state. */
    val fatal: String? = null,
    /** The messages written while the agent works that it has not taken yet (PRDCT-4566): the
     *  stack's, never the transcript's. A taken one comes as a `user_message` of its own. */
    val waiting: List<WaitingMessage> = emptyList(),
    /** When the waiting messages go: after the turn or at the next step; null until said. */
    val takes: WaitingTakes? = null,
    /**
     * Each subagent's own conversation (PRDCT-6332), by the call that started it (the event's
     * `parent`: Claude names the call, Codex the agent's thread), reduced by this same reducer
     * so the view of an agent reads exactly as the transcript would. Never the transcript's: a
     * subagent's hundred calls do not count into the run the conversation is on. Bounded: the
     * last [SUBAGENT_ENTRIES] entries of each, the [SUBAGENTS_KEPT] agents that spoke last.
     */
    val subagents: Map<String, Conversation> = emptyMap(),
)

/** How many entries of one subagent's conversation the phone keeps: its newest. */
const val SUBAGENT_ENTRIES: Int = 500

/** How many subagents' conversations the phone keeps (the desktop's `KEPT`); the oldest goes
 *  once more have spoken. A wave's coordinator launches a handful; a long session more. */
const val SUBAGENTS_KEPT: Int = 24

val emptyConversation: Conversation = Conversation()

sealed interface Action {
    data class Event(val event: SessionEvent, val at: Long? = null) : Action
    data class Answer(val answer: String, val optionId: String, val answers: Map<String, String>? = null) : Action
    data class Exit(val code: Int) : Action
    /** A page of the past, oldest first, in front of what is here. */
    data class Prepend(val items: List<HistoryItem>) : Action
    data class Sync(val items: List<HistoryItem>) : Action
    data object Withdraw : Action
}

/** Whether an answer is something to draw: words, or a status card. A message that is a card
 *  alone has an empty `text` and is still the agent's message: the one rule every reader of an
 *  answer asks, never `text` alone. */
fun hasContent(entry: Entry.Assistant): Boolean = entry.text.trim() != "" || entry.card != null

/** Whether anything but an empty assistant turn followed the reader's last message. */
fun answeredSince(entries: List<Entry>): Boolean {
    val last = entries.indexOfLast { it is Entry.User }
    return entries.drop(last + 1).any { it !is Entry.User && (it !is Entry.Assistant || hasContent(it)) }
}

/** An answer still being written, with [full] its whole text so far: the words to show now and
 *  the tail held back while it may be the status block. */
private fun streamAnswer(answer: Entry.Assistant, full: String): Entry.Assistant {
    val (body, held) = holdStatusTail(full)
    return answer.copy(text = body, final = false, held = held.ifEmpty { null })
}

/** An answer once nothing more of it will come, with [full] its whole text: its card taken out
 *  when it ends on one, and otherwise every word it wrote, what was held included. */
private fun settleAnswer(answer: Entry.Assistant, full: String = answer.text + answer.held.orEmpty()): Entry.Assistant {
    val (body, card) = readStatusCard(full)
    return if (card != null) answer.copy(text = body, card = card, final = true, held = null)
    else answer.copy(text = full, final = true, held = null)
}

/** The entries with every answer that still holds a tail read as it stands: the stream ended
 *  under it without the frame that finishes it. The same list when none holds anything. */
private fun settleHeld(entries: List<Entry>): List<Entry> {
    if (entries.none { it is Entry.Assistant && it.held != null }) return entries
    return entries.map { if (it is Entry.Assistant && it.held != null) settleAnswer(it) else it }
}

private fun reduceItem(state: Conversation, item: HistoryItem, clock: Clock): Conversation =
    reduceConversation(state, Action.Event(item.event, item.at), clock)

/** The parent a subagent's event carries, when the event kind has one. */
private fun parentOf(event: SessionEvent): String? = when (event) {
    is SessionEvent.UserMessage -> event.parent
    is SessionEvent.AssistantText -> event.parent
    is SessionEvent.ToolCall -> event.parent
    is SessionEvent.ToolResult -> event.parent
    is SessionEvent.ContextUsage -> event.parent
    is SessionEvent.SubagentModel -> event.parent
    else -> null
}

/** Pure: never mutates [state]; a no-op answers the same instance. [clock] stamps an event without `at`. */
fun reduceConversation(state: Conversation, action: Action, clock: Clock = SystemClock): Conversation {
    when (action) {
        // Nothing waits for a process that is gone.
        is Action.Exit -> return state.copy(
            entries = settleHeld(state.entries),
            state = AgentState.Ended,
            exitCode = action.code,
            waiting = emptyList(),
        )
        is Action.Withdraw -> {
            if (answeredSince(state.entries)) return state
            val last = state.entries.indexOfLast { it is Entry.User }
            val message = state.entries.getOrNull(last) as? Entry.User ?: return state
            val entries = state.entries.toMutableList()
            entries[last] = message.copy(withdrawn = true)
            return state.copy(entries = entries)
        }
        is Action.Sync -> {
            if (action.items.isEmpty()) return state
            return action.items.fold(state.copy(entries = emptyList(), first = 0, subagents = emptyMap())) { s, i -> reduceItem(s, i, clock) }
        }
        is Action.Prepend -> {
            if (action.items.isEmpty()) return state
            val earlier = action.items.fold(emptyConversation) { s, i -> reduceItem(s, i, clock) }
            val past = earlier.entries
            return state.copy(
                entries = past + state.entries,
                first = state.first - past.size,
                // A reading of a request on the earlier page is that page's; a newer one here wins.
                explained = earlier.explained + state.explained,
                subagents = earlierSubagents(earlier.subagents, state.subagents),
            )
        }
        is Action.Answer -> {
            val entries = state.entries.map { e ->
                if (e is Entry.Permission && e.request.id == action.answer) {
                    e.copy(answer = action.optionId, answeredElsewhere = false, answers = action.answers ?: e.answers)
                } else e
            }
            val waiting = entries.any { it is Entry.Permission && it.answer == null && !it.answeredElsewhere }
            return state.copy(
                entries = entries,
                state = if (state.state == AgentState.Blocked && !waiting) AgentState.Working else state.state,
            )
        }
        is Action.Event -> return reduceEvent(state, action.event, action.at ?: clock.now())
    }
}

/**
 * One event into the conversation. [nested]: the conversation is a subagent's own, which takes
 * the events its parent names as its own; the main conversation sets them aside, each into its
 * agent's conversation.
 */
private fun reduceEvent(state: Conversation, event: SessionEvent, at: Long, nested: Boolean = false): Conversation {
    // A member a newer server added, or one this phone could not read: nobody reads it.
    if (event is SessionEvent.Unknown) return state
    if (event is SessionEvent.PermissionExplained) return state.copy(explained = state.explained + (event.id to event))
    if (event is SessionEvent.PermissionUpdated) return formUpdated(state, event)
    if (event is SessionEvent.BackgroundTasks) return state.copy(backgroundTasks = event.tasks)
    // What waits for the agent is told whole each time; the ones handed back are the composer's
    // business (the store hands them over once), never the transcript's.
    if (event is SessionEvent.WaitingMessages) return state.copy(waiting = event.messages, takes = event.takes)
    if (event is SessionEvent.ContextUsage) {
        if (!event.parent.isNullOrEmpty()) return state
        return state.copy(contextUsage = ContextUsageState(event.used, event.window))
    }
    if (event is SessionEvent.StateChange) {
        val marks = event.state == AgentState.Working || event.state == AgentState.Done || event.state == AgentState.Idle
        val clears = event.state == AgentState.Blocked
        val touches = { e: Entry ->
            e is Entry.Permission && e.answer == null && !e.abandoned &&
                (if (marks) !e.answeredElsewhere else clears && e.answeredElsewhere)
        }
        // Nothing waits for a process that is gone (PRDCT-4566).
        val waiting = if (event.state == AgentState.Ended) emptyList() else state.waiting
        // The turn ended: an answer the stream left holding a tail is read as it stands.
        val ended = event.state == AgentState.Idle || event.state == AgentState.Done || event.state == AgentState.Ended
        val closed = if (ended) settleHeld(state.entries) else state.entries
        if (closed.none(touches)) return state.copy(entries = closed, state = event.state, waiting = waiting)
        return state.copy(
            entries = closed.map { e ->
                if (touches(e)) (e as Entry.Permission).copy(answeredElsewhere = marks) else e
            },
            state = event.state,
            waiting = waiting,
        )
    }
    if (event is SessionEvent.PermissionWithdrawn) {
        val touches = { e: Entry ->
            e is Entry.Permission && e.answer == null && !e.abandoned && e.request.id == event.id
        }
        return if (state.entries.any(touches)) {
            state.copy(
                entries = state.entries.map { e ->
                    if (touches(e)) (e as Entry.Permission).copy(answeredElsewhere = true, abandoned = true) else e
                },
            )
        } else state
    }
    // These events belong to the subagent's transcript, as on desktop: kept there, never here.
    val parent = parentOf(event)
    if (!nested && !parent.isNullOrEmpty()) return keepSubagent(state, parent, event, at)
    val entries = state.entries.toMutableList()
    when (event) {
        is SessionEvent.UserMessage -> {
            // A form's approve or skip, written to the agent as the person's message: the
            // form's card already says it, so no bubble. The text has to say so itself, so
            // nothing hides a bubble by the flag alone.
            if (event.form == null || formMessageMarker(event.text) != event.form) {
                entries.add(
                    Entry.User(
                        text = event.text,
                        final = true,
                        at = at,
                        attachments = event.attachments?.takeIf { it.isNotEmpty() },
                        clientMessageId = event.clientMessageId,
                    ),
                )
            }
        }
        is SessionEvent.AssistantText -> {
            val last = entries.lastOrNull()
            // The status block (PRDCT-5166) is taken out here and nowhere else, so every reader
            // of an answer reads its words alone: while the message is written its possible block
            // is held back, and once it is final the block it ends on becomes its card.
            if (last is Entry.Assistant && !last.final) {
                val full = last.text + last.held.orEmpty() + event.delta
                entries[entries.size - 1] = if (event.final) settleAnswer(last, full) else streamAnswer(last, full)
            } else if (event.delta == "" && event.final) {
                closeOpenAnswer(entries)
            } else {
                val answer = Entry.Assistant("", final = false, at = at)
                entries.add(if (event.final) settleAnswer(answer, event.delta) else streamAnswer(answer, event.delta))
            }
        }
        is SessionEvent.ToolCall, is SessionEvent.ToolResult -> {
            val id = if (event is SessionEvent.ToolCall) event.id else (event as SessionEvent.ToolResult).id
            val index = entries.indexOfFirst { it is Entry.Tool && it.id == id }
            val previous = if (index < 0) Entry.Tool(id = id, complete = false, at = at) else entries[index] as Entry.Tool
            val tool = when (event) {
                is SessionEvent.ToolCall -> previous.copy(name = event.name, input = event.input)
                is SessionEvent.ToolResult -> previous.copy(output = event.output, complete = true, failed = event.error == true)
                else -> previous
            }
            if (index < 0) entries.add(tool) else entries[index] = tool
        }
        is SessionEvent.PermissionRequest -> {
            if (entries.none { it is Entry.Permission && it.request.id == event.id }) {
                entries.add(Entry.Permission(request = event, at = at))
            }
            return state.copy(entries = entries, state = AgentState.Blocked)
        }
        is SessionEvent.SessionMeta -> return state.copy(model = event.model)
        is SessionEvent.Effort -> return state.copy(effort = event.effort)
        is SessionEvent.PermissionMode -> return state.copy(permissionMode = PermissionModeState(event.mode, event.modes))
        is SessionEvent.Error -> {
            entries.add(Entry.Error(event.message, at))
            return if (event.fatal) {
                state.copy(entries = entries, state = AgentState.Ended, fatal = event.message)
            } else state.copy(entries = entries)
        }
        is SessionEvent.TurnInterrupted -> {
            val started = entries.indexOfLast { it is Entry.User }
            val message = entries.getOrNull(started)
            if (message is Entry.User) entries[started] = message.copy(interrupted = true)
            closeOpenAnswer(entries)
        }
        else -> Unit // provider_event, subagent_model
    }
    val taken = entries.indexOfLast { it is Entry.User }
    val takenBack = entries.getOrNull(taken)
    if (takenBack is Entry.User && takenBack.withdrawn && answeredSince(entries)) {
        entries[taken] = takenBack.copy(withdrawn = false)
    }
    return state.copy(entries = entries)
}

/** A subagent's event, into its own conversation. Its model is its card's, never its log's. */
private fun keepSubagent(state: Conversation, parent: String, event: SessionEvent, at: Long): Conversation {
    if (event is SessionEvent.SubagentModel) return state
    val current = state.subagents[parent] ?: emptyConversation
    val next = reduceEvent(current, event, at, nested = true)
    if (next === current) return state
    // The agent that speaks goes to the end: the bound then lets go of the one quiet longest.
    return state.copy(subagents = keptSubagents(state.subagents - parent + (parent to boundedSubagent(next))))
}

/** A subagent's conversation cut to its newest [SUBAGENT_ENTRIES]; `first` moves with the cut,
 *  so no entry kept changes ordinal. */
private fun boundedSubagent(log: Conversation): Conversation {
    val over = log.entries.size - SUBAGENT_ENTRIES
    return if (over <= 0) log else log.copy(entries = log.entries.drop(over), first = log.first + over)
}

/** The [SUBAGENTS_KEPT] agents that spoke last: the map holds its keys in the order they last spoke ([keepSubagent] moves the speaker to the end). */
private fun keptSubagents(logs: Map<String, Conversation>): Map<String, Conversation> =
    if (logs.size <= SUBAGENTS_KEPT) logs else logs.entries.drop(logs.size - SUBAGENTS_KEPT).associate { it.key to it.value }

/** A page of the past's subagents in front of what is here: each agent's earlier entries before
 *  its later ones; the agents only the past holds first, so they go first past the bound, and the
 *  ones that spoke here keep the order they last spoke in. */
private fun earlierSubagents(earlier: Map<String, Conversation>, later: Map<String, Conversation>): Map<String, Conversation> {
    if (earlier.isEmpty()) return later
    val merged = LinkedHashMap<String, Conversation>()
    for ((id, past) in earlier) if (id !in later) merged[id] = past
    for ((id, now) in later) {
        val past = earlier[id]
        merged[id] = if (past == null) now else boundedSubagent(
            now.copy(
                entries = past.entries + now.entries,
                first = now.first - past.entries.size,
                explained = past.explained + now.explained,
            ),
        )
    }
    return keptSubagents(merged)
}

private fun closeOpenAnswer(entries: MutableList<Entry>) {
    val open = entries.indexOfLast { it is Entry.Assistant && !it.final }
    val answer = entries.getOrNull(open)
    if (answer is Entry.Assistant) entries[open] = settleAnswer(answer)
}

/**
 * A hosted form's answers changed under its card (the desktop reducer's `permission_updated`):
 * the agent set fields on the open form, the person's own typing came back from the server
 * ([SessionEvent.PermissionUpdated.typed]), or the form was approved ([SessionEvent.PermissionUpdated.sent])
 * and every answer reaches the views that did not send them. The latest card under the id speaks for it.
 */
private fun formUpdated(state: Conversation, event: SessionEvent.PermissionUpdated): Conversation {
    val index = state.entries.indexOfLast { it is Entry.Permission && it.request.id == event.id }
    val entry = state.entries.getOrNull(index) as? Entry.Permission ?: return state
    val entries = state.entries.toMutableList()
    if (event.typed == true) {
        // Only an open form takes the person's typing; it starts the card from those values.
        if (event.sent == true || entry.answer != null || entry.answeredElsewhere) return state
        entries[index] = entry.copy(draft = entry.draft.orEmpty() + event.answers)
        return state.copy(entries = entries)
    }
    if (event.sent == true || entry.answer != null) {
        // An empty value clears the answer, as the server dropped it.
        val answers = entry.answers.orEmpty().toMutableMap()
        for ((key, value) in event.answers) {
            val text = formAnswerText(value)
            if (text.isEmpty()) answers.remove(key) else answers[key] = text
        }
        entries[index] = entry.copy(
            answer = entry.answer ?: "answer",
            answers = answers,
            answeredElsewhere = false,
            abandoned = false,
        )
        return state.copy(entries = entries)
    }
    // A note stands under its field until the field changes.
    val notes = entry.notes.orEmpty().toMutableMap()
    notes.putAll(event.notes.orEmpty())
    for (key in event.answers.keys) if (event.notes?.get(key) == null) notes.remove(key)
    entries[index] = entry.copy(draft = entry.draft.orEmpty() + event.answers, notes = notes.takeIf { it.isNotEmpty() })
    return state.copy(entries = entries)
}

/** An answer as one line: a multi-select's labels joined by ", ", the way an answer is sent. */
fun formAnswerText(answer: FormAnswer): String = when (answer) {
    is FormAnswer.Text -> answer.value
    is FormAnswer.Choices -> answer.values.joinToString(", ")
}

private val FORM_HEAD = Regex("^\\[The form \"[\\s\\S]*?\" was (approved|skipped) by the person\\]\n")
private val FORM_FOOT = Regex("^\\(form (clave:[0-9a-f-]{36})(?: · |\\))")

/**
 * The form a message is the outcome of, read off its own text (`src/shared/form-message.ts`):
 * its first line and its last line both have to say so. Null for any other text, so a message
 * that merely claims the marker hides nothing.
 */
fun formMessageMarker(text: String): String? {
    val trimmed = text.trimEnd()
    if (FORM_HEAD.find(trimmed)?.range?.first != 0) return null
    val foot = trimmed.substring(trimmed.lastIndexOf('\n') + 1)
    return FORM_FOOT.find(foot)?.takeIf { it.range.first == 0 }?.groupValues?.get(1)
}
