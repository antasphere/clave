package com.clave.android.ui

import android.net.Uri
import androidx.lifecycle.ViewModel
import com.clave.android.OwnerSession
import com.clave.core.chat.Admission
import com.clave.core.chat.AdmissionContext
import com.clave.core.chat.AttachmentJson
import com.clave.core.chat.DeliveryController
import com.clave.core.chat.MAX_TRANSFER_BYTES
import com.clave.core.chat.NO_FILES_ROUTE
import com.clave.core.chat.PendingTurn
import com.clave.core.chat.PickedKind
import com.clave.core.chat.SendOutcome
import com.clave.core.chat.UnknownSend
import com.clave.core.chat.admit
import com.clave.core.chat.attachmentDraftKey
import com.clave.core.chat.labelled
import com.clave.core.chat.Entry
import com.clave.core.chat.formAnswerText
import com.clave.core.chat.markOf
import com.clave.core.chat.openRequests
import com.clave.core.contract.Attachment
import com.clave.core.contract.FormAnswer
import com.clave.core.contract.PermissionResponse
import com.clave.core.contract.ServerEvent
import com.clave.core.contract.SessionWriteInput
import com.clave.core.contract.SetEffort
import com.clave.core.contract.SetModel
import com.clave.core.contract.SetPermissionMode
import com.clave.core.contract.StopTask
import com.clave.core.state.ARRIVED_NOTHING_SENT
import com.clave.core.state.HandBack
import com.clave.core.state.KEPT_NOT_SAVED
import com.clave.core.state.conversationKey
import com.clave.core.contract.FileAttachment
import com.clave.core.contract.FileDelivery
import com.clave.core.transport.ServerError
import com.clave.core.transport.messageOf
import com.clave.platform.files.ContentFiles
import com.clave.ui.chat.FormDraft
import java.util.Collections
import java.util.WeakHashMap
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray

/** The sentence an attachment that could not be read or uploaded shows. */
const val ATTACH_FAILED: String = "The file could not be attached. Try again."

/** How long the composer's text waits before it is written to the draft store. */
const val DRAFT_DEBOUNCE_MS: Long = 300

/**
 * How long a message the machine accepted stays drawn from the phone's own copy when the
 * conversation never says it back (a stream that dropped it). The copy then goes: the
 * transcript must not show for good a turn the conversation lacks.
 */
const val ECHO_WAIT_MS: Long = 15_000

/**
 * What the field holds once a send did not land: the text that was sent, back where it was,
 * then anything typed while it was out, under it. Neither is ever dropped.
 */
internal fun fieldAfterFailedSend(sent: String, typedSince: String): String = when {
    typedSince.isBlank() -> sent
    sent.isBlank() -> typedSince
    else -> "$sent\n\n$typedSince"
}

/**
 * What the person has filled in on the open forms, per owner and conversation, for as long as
 * the process lives: a form half filled is still half filled after the chat was left and
 * opened again. Memory only, on purpose: an answer may be anything the agent asked for, and
 * nothing typed into a form is written to the phone's storage before it is sent.
 */
private val formMemory: MutableMap<OwnerSession, MutableMap<String, Map<String, FormDraft>>> =
    Collections.synchronizedMap(WeakHashMap())

/**
 * One open conversation's composer and subscription, the prototype's ChatScreen rules on
 * the core's store: the draft and the attachment draft kept on the device until a send
 * lands, never sent by themselves; a send of unknown outcome shown as a choice (send again
 * under a NEW id, which may duplicate, or discard) and nothing sent meanwhile, the store
 * refusing a plain send until the person has chosen. [open] subscribes and [close] lets go,
 * around the life of the chat's place in the back stack: a screen opened over the chat (the
 * requests) leaves it subscribed, so coming back finds the transcript, the opened rows and the
 * pages already read as they were.
 *
 * A send takes its text and files out of the field at once and holds them as the message on
 * its way, which the transcript draws; the field is free for the next draft. Sent, they are
 * the conversation's. Refused or failed, the message did not arrive: its text and files go back
 * in the field, ahead of whatever was typed meanwhile, and the reason is said. Of unknown
 * outcome, the machine may hold it: it stays on its card (the ledger's entry), with its choice,
 * and the field and the stores keep only what the person typed since. So the field never
 * holds a text that may already be delivered, which one tap would send a second time once a
 * later check finds it arrived and the card leaves.
 */
class ChatSession(
    private val owner: OwnerSession,
    val machineId: String,
    val sessionId: String,
    private val files: ContentFiles,
    private val scope: CoroutineScope,
    /** Whether this machine's server is still believed to have the files route. */
    private val filesRouteOf: (machineId: String) -> Boolean,
    /** The machine answered that it has no files route. */
    private val markNoFilesRoute: (machineId: String) -> Unit,
) {
    private val formsKey = conversationKey(machineId, sessionId)
    private val _state = MutableStateFlow(
        ChatSessionState(filesRoute = filesRouteOf(machineId), forms = formMemory[owner]?.get(formsKey).orEmpty()),
    )
    val state: StateFlow<ChatSessionState> = _state.asStateFlow()

    private val _controls = MutableStateFlow(ChatControlsState())
    /** The pickers' choices, the model just picked, a refused switch. */
    val controls: StateFlow<ChatControlsState> = _controls.asStateFlow()

    private val store get() = owner.store
    private val drafts get() = owner.services.drafts
    private val delivery get() = owner.services.delivery
    private val attachmentKey = attachmentDraftKey(machineId, sessionId)

    @Volatile private var opened = false
    @Volatile private var closed = false
    private var closeChat: (() -> Unit)? = null
    private var offMarks: (() -> Unit)? = null
    private var offSends: (() -> Unit)? = null
    private var offReturned: (() -> Unit)? = null
    private var offGivenBack: (() -> Unit)? = null

    /** How many `session.restarted` of this session this chat has heard, and how many times it subscribed afresh: what a test counts. */
    @Volatile internal var restartsHeard: Int = 0
        private set
    @Volatile internal var resubscribes: Int = 0
        private set
    private var restarts: Job? = null

    /**
     * The ids of the messages this chat sent, once their send ended. A message of these that the
     * session hands back is given back by its send's own end (a refusal said by the ledger),
     * never a second time by the hand-back.
     */
    private val sentHere: MutableSet<String> = Collections.synchronizedSet(HashSet())

    /**
     * The waiting messages this chat asked to withdraw, by their id in the waiting list. A message
     * withdrawn comes back to this field only when the person withdrew it here: one withdrawn on
     * the Mac went back to the Mac's own composer.
     */
    private val withdrawnHere: MutableSet<String> = Collections.synchronizedSet(HashSet())
    private var draftWrite: Job? = null
    private val attaching = Mutex()

    /** The text of the send under way: the draft store already holds it, and the send's end clears it. */
    @Volatile private var inFlightText: String? = null

    /** Subscribes to the conversation and reads back the draft, the attachments, the mark and the unknown send. */
    fun open() {
        if (opened) return
        opened = true
        offMarks = delivery.marks.subscribe { scope.launch { readDelivery() } }
        // A settled send's entry leaves the ledger after its mark's write: the card goes then.
        offSends = delivery.sends.subscribe { scope.launch { readDelivery() } }
        // Messages the session hands back unsent come back to the field, ahead of what is typed.
        offReturned = store.onReturned(machineId, sessionId) { handBack -> scope.launch { giveBack(handBack) } }
        // A message of this phone's that waited for the agent and ended handed back, whichever road
        // ended it (the hand-back heard, the pass, a list that no longer names it, a start): its
        // words are in the draft store, and the field takes them too.
        offGivenBack = delivery.onWaitingGivenBack { send ->
            if (send.machineId == machineId && send.sessionId == sessionId) scope.launch { takeOwnBack(send) }
        }
        // The tab restarted under its id by someone else (the Mac moved it to another account): its
        // process is a new one, so the conversation is subscribed again. Its own restarts this
        // chat's caller resubscribes when they answer.
        restarts = scope.launch {
            store.events.collect { heard ->
                val event = heard.envelope.event
                if (heard.machineId == machineId && event is ServerEvent.SessionRestarted && event.id == sessionId) {
                    if (!store.isOwnRestart(event.requestId)) resubscribe()
                    restartsHeard++
                }
            }
        }
        scope.launch {
            val text = drafts.get(machineId, sessionId)
            val restored = owner.kv.get(attachmentKey)?.let(::decodeAttachments).orEmpty()
            _state.update { it.copy(draft = if (it.draft.isEmpty()) text else it.draft, attachments = restored) }
            readDelivery()
        }
        scope.launch { subscribe() }
    }

    private val subscribing = Mutex()

    /** Subscribes to the conversation and reads what the composer's controls offer. */
    private suspend fun subscribe() = subscribing.withLock {
        if (store.state.value.machines.none { it.id == machineId }) store.loadMachines()
        if (closed) return@withLock
        // Not cancellable once begun: the store's subscription is let go by the close it answers.
        val close = try {
            store.openChat(machineId, sessionId)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            _state.update { it.copy(error = messageOf(e), errorRetry = false) }
            return@withLock
        }
        if (closed) close() else closeChat = close
        readCapabilities()
        readModels()
        readCommands()
    }

    /**
     * "Retry" on a machine that does not answer: its connection is let go and made again, so
     * the next attempt is now and not at the end of a backoff, and this conversation is
     * subscribed on the new one. Nothing is sent by it: a message of unknown delivery stays the
     * person's choice, and the reconnection's own pass settles what it can as on any reconnect.
     */
    fun retryConnection() {
        if (closed) return
        scope.launch {
            closeChat = null
            store.disconnect(machineId)
            subscribe()
        }
    }

    /**
     * The session restarted under its id (a Resume, an account switch): its old subscription
     * ended with its old process, so the conversation is subscribed afresh on the same
     * connection, and the snapshot that follows is the restarted session's. Nothing is sent.
     */
    fun resubscribe() {
        if (closed) return
        resubscribes++
        scope.launch {
            val previous = closeChat
            closeChat = null
            previous?.invoke()
            subscribe()
        }
    }

    /**
     * "Withdraw" on a waiting message: one `withdraw_message` write by its id, at most one at a
     * time per message. The session then hands it back, and [giveBack] puts it in the field.
     */
    fun takeBack(messageId: String) {
        if (closed) return
        var first = false
        _state.update {
            first = messageId !in it.takingBack
            if (first) it.copy(takingBack = it.takingBack + messageId) else it
        }
        if (!first) return
        // Known before the write leaves: the server hands the message back while it answers it.
        withdrawnHere += messageId
        scope.launch {
            try {
                val outcome = store.withdrawMessage(machineId, sessionId, messageId)
                if (!outcome.ok) {
                    withdrawnHere -= messageId
                    _state.update { it.copy(error = outcome.error, errorRetry = false) }
                }
            } finally {
                _state.update { it.copy(takingBack = it.takingBack - messageId) }
            }
        }
    }

    /**
     * Messages the session handed back unsent: their words go back in the field AHEAD of what is
     * typed, their files back on the chips, the way a send that did not land gives its own back,
     * and the stores hold what the field shows. This phone's own sends among them were ended by the
     * delivery ledger first ([HandBack.givenBack]): their end gave them back, and [takeOwnBack]
     * puts them in the field, so they are left out here. Another client's message
     * comes back here when the turn stopped, the session ended or the agent refused it, and when
     * withdrawn only if this chat withdrew it; another tab's never, it is not the person's to edit.
     */
    private suspend fun giveBack(handBack: HandBack) {
        val own = delivery.sends.forSession(machineId, sessionId).mapTo(HashSet()) { it.clientMessageId } +
            synchronized(sentHere) { sentHere.toSet() } + handBack.givenBack.map { it.clientMessageId }
        val asked = synchronized(withdrawnHere) { withdrawnHere.toSet() }
        var given = false
        _state.update {
            val after = composerAfterReturned(handBack.returned, own, it.draft, it.attachments, asked) ?: return@update it
            given = true
            it.copy(draft = after.draft, attachments = after.attachments, error = after.error, errorRetry = false, infoText = after.error)
        }
        withdrawnHere -= handBack.returned.messages.map { it.id }.toSet()
        if (given) storeComposer()
    }

    /**
     * This phone's own waiting message ended handed back: its words ahead of what the field holds,
     * its files ahead of the chips, as its end put them in the stores. Idempotent, so a second road
     * that reports the same end changes nothing, and words typed since stay where they are.
     */
    private suspend fun takeOwnBack(send: UnknownSend) {
        if (closed) return
        var changed = false
        _state.update {
            val (draft, files) = composerAfterOwnReturned(listOf(send), it.draft, it.attachments)
            changed = draft != it.draft || files != it.attachments
            if (changed) it.copy(draft = draft, attachments = files) else it
        }
        if (changed) storeComposer()
    }

    /**
     * The chat is on screen again: a conversation another screen's retry (or a forgotten
     * machine) left without its subscription is subscribed again.
     */
    fun ensureSubscribed() {
        if (!opened || closed || subscribing.isLocked) return
        val conversation = store.state.value.conversations[conversationKey(machineId, sessionId)]
        if (conversation != null && !conversation.subscribed && closeChat != null) {
            closeChat = null
            scope.launch { subscribe() }
        }
    }

    /** Leaves the conversation: the subscription released, the pending draft written. */
    fun close() {
        if (closed) return
        closed = true
        offMarks?.invoke()
        offSends?.invoke()
        offReturned?.invoke()
        offGivenBack?.invoke()
        restarts?.cancel()
        closeChat?.invoke()
        closeChat = null
        val text = _state.value.draft
        draftWrite?.cancel()
        // The text a send under way carries is already the stored draft, and the send's end clears
        // it or gives it back: an empty field here is that send's doing, not the person's, and
        // writing it would lose a message that then fails; writing the same text again could land
        // after the clear and bring a sent message back into the composer of the recreated screen
        // (seen once in aQuickSendIsNotRepeatedByARecreation). Only words typed since are written.
        val inFlight = inFlightText
        if (inFlight != null && (text.isEmpty() || text == inFlight)) return
        scope.launch { drafts.set(machineId, sessionId, text) }
    }

    private suspend fun readCapabilities() {
        try {
            val capabilities = store.connect(machineId).client.sessions.capabilities(sessionId)
            _state.update { it.copy(imagesSupported = capabilities.images) }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Unknown capabilities: pictures go as files, which every provider reads.
        }
    }

    /** The models the session may switch to; a server that cannot say leaves the list unread. */
    private suspend fun readModels() {
        _controls.update { it.copy(modelsLoading = true) }
        try {
            val models = store.connect(machineId).client.sessions.models(sessionId)
            _controls.update { it.copy(models = models, modelsLoading = false) }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            _controls.update { it.copy(modelsLoading = false) }
        }
    }

    /** The commands the composer offers under "/"; unread stays empty. */
    private suspend fun readCommands() {
        try {
            val commands = store.connect(machineId).client.sessions.commands(sessionId)
            _controls.update { it.copy(commands = commands) }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // No list: typing "/" offers nothing, and the text still goes as written.
        }
    }

    /** A picker opened: the choices are read again, the provider may have changed them. */
    fun refreshControls() {
        if (_controls.value.modelsLoading) return
        scope.launch { readModels() }
    }

    /**
     * Puts the session on another model: shown at once, confirmed by the provider's next word
     * on the model, reverted by its refusal. A refused write is said in the server's words.
     */
    fun pickModel(id: String) {
        val conversation = store.state.value.conversations[conversationKey(machineId, sessionId)]?.conversation
        _controls.update {
            it.copy(
                pendingModel = id,
                pendingFrom = conversation?.model,
                pendingErrors = conversation?.entries?.count { e -> e is Entry.Error } ?: 0,
                refusal = null,
            )
        }
        control(SetModel(id)) { _controls.update { it.copy(pendingModel = null) } }
    }

    fun pickEffort(id: String) = control(SetEffort(id))

    fun pickMode(id: String) = control(SetPermissionMode(id))

    /** Stops one background task, a subagent or a background shell. */
    fun stopTask(taskId: String) = control(StopTask(taskId))

    fun dismissRefusal() {
        _controls.update { it.copy(refusal = null) }
    }

    /** One control write; the server's refusal is shown as it said it, never hidden. */
    private fun control(input: SessionWriteInput, onRefused: () -> Unit = {}) {
        scope.launch {
            try {
                store.connect(machineId).client.sessions.write(sessionId, input)
                _controls.update { it.copy(refusal = null) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                onRefused()
                _controls.update { it.copy(refusal = messageOf(e)) }
            }
        }
    }

    private suspend fun readDelivery() {
        val mark = delivery.marks.get(machineId, sessionId)
        val stored = drafts.get(machineId, sessionId)
        // A notice an older build left without its send is shown as the same choice, over the draft kept.
        // A message the machine holds in its agent's waiting list is in no doubt: it has no card.
        val entry = delivery.sends.forSession(machineId, sessionId).lastOrNull { !it.waiting }
        val unknown = entry ?: delivery.orphan(machineId, sessionId)?.let { orphanCard(machineId, sessionId, it, stored) }
        val storedFiles = owner.kv.get(attachmentKey)?.let(::decodeAttachments).orEmpty()
        var givenBack = false
        _state.update {
            // Delivered meanwhile (the pass, a completion that landed): a copy the composer still held goes too.
            val delivered = composerAfterDelivered(it.unknownSend, unknown, mark, stored, storedFiles, it.draft, it.attachments)
            // Found refused meanwhile: it never arrived, and comes back from its card to the field. A
            // send of this session still out gives its own text back at its end, not here.
            val refused = if (it.sending) null else composerAfterRefusedLater(it.unknownSend, unknown, mark, it.draft, it.attachments)
            givenBack = refused != null
            val composer = refused ?: delivered
            val next = it.copy(deliveryMark = mark, unknownSend = unknown, unknownOrphan = entry == null && unknown != null)
            if (composer == null) next else next.copy(draft = composer.first, attachments = composer.second)
        }
        if (givenBack) storeComposer()
    }

    /**
     * The stores hold what the composer shows, written last: a write the field's debounce had
     * begun is let finish first. They are what a process that dies keeps.
     */
    private suspend fun storeComposer() {
        draftWrite?.cancelAndJoin()
        val shown = _state.value
        drafts.set(machineId, sessionId, shown.draft)
        if (shown.attachments.isEmpty()) owner.kv.remove(attachmentKey) else owner.kv.set(attachmentKey, AttachmentJson.encodeList(shown.attachments))
    }

    /** The composer's text: shown at once, written to the draft store after a pause. */
    fun setDraft(text: String) {
        _state.update { it.copy(draft = text) }
        draftWrite?.cancel()
        draftWrite = scope.launch {
            delay(DRAFT_DEBOUNCE_MS)
            // A field emptied while a send is out holds nothing of the person's: the store goes
            // back to the text that send carries, which its end clears or gives back. Storing the
            // empty field instead would leave a failed message in no store at all.
            drafts.set(machineId, sessionId, if (text.isEmpty()) inFlightText ?: text else text)
        }
    }

    /** A sentence for the composer from outside the session (a picker the platform refused). */
    fun showError(text: String) {
        _state.update { it.copy(error = text, errorRetry = false) }
    }

    /** The sentence above the composer was read. */
    fun dismissError() {
        _state.update { it.copy(error = null, errorRetry = false) }
    }

    /** The person filled in or moved on the form of [requestId]: [change] is applied to what is kept, until the form is answered. */
    fun changeForm(requestId: String, change: (FormDraft) -> FormDraft) {
        _state.update { it.copy(forms = it.forms + (requestId to change(it.forms[requestId] ?: FormDraft()))) }
        rememberForms()
    }

    private fun forgetForm(requestId: String) {
        _state.update { it.copy(forms = it.forms - requestId) }
        rememberForms()
    }

    private fun rememberForms() {
        val forms = _state.value.forms
        synchronized(formMemory) {
            val mine = formMemory.getOrPut(owner) { HashMap() }
            if (forms.isEmpty()) mine.remove(formsKey) else mine[formsKey] = forms
        }
    }

    /** Opens or folds a transcript block. */
    fun toggle(blockKey: String) {
        _state.update { it.copy(expanded = if (blockKey in it.expanded) it.expanded - blockKey else it.expanded + blockKey) }
    }

    /**
     * Sends the draft and its attachments under a new id. While a send of this conversation
     * has an unknown outcome the store refuses (the composer's Send is disabled too): the
     * person picks "Send again" or "Discard". Sent, the message is the conversation's; Rejected
     * and Failed give it back to the field and say why; Unknown leaves it on its card, with the
     * choice, and sends nothing more.
     */
    fun send() = deliver { text, attachments -> store.send(machineId, sessionId, text, attachments = attachments) }

    /**
     * "Send again (may duplicate)", decided at once against any reconnection pass of the machine:
     * before the pass sends the same-id completion, the unknown send is discarded and its message
     * goes under a NEW id. What goes is the message on the card, as the ledger keeps it, and
     * nothing of what the person typed since, which stays in the field. When the first message
     * had already arrived nothing more goes and it says so; when the completion has left, nothing
     * changes and it says why.
     */
    fun resend() {
        val current = _state.value
        val unknown = current.unknownSend ?: return
        if (current.unknownOrphan) {
            // A notice an older build left without its send has no message of its own: its card
            // stands for the draft, and the draft is what goes.
            deliver { text, attachments -> store.resend(machineId, sessionId, unknown.clientMessageId, text, attachments) }
        } else {
            sendAgain(unknown)
        }
    }

    /** Sends the message of [unknown] again under a new id; the field is not read and stays the person's. */
    private fun sendAgain(unknown: UnknownSend) {
        val current = _state.value
        if (current.sending || current.uploads > 0) return
        val text = sentText(unknown)
        val files = sentFiles(unknown)
        val conversation = store.state.value.conversations[conversationKey(machineId, sessionId)]
        val onItsWay = PendingTurn(
            text = text,
            attachments = files,
            startedAt = System.currentTimeMillis(),
            mark = conversation?.takeIf { it.cursor.loaded }?.let { markOf(it.conversation) },
        )
        _state.update { it.copy(sending = true, error = null, errorRetry = false, pending = onItsWay) }
        scope.launch {
            var delivered = false
            // The message did not go and is on no card: it comes back to the field.
            var givenBack = false
            var sentence: String? = null
            var retry = false
            var sentAs: String? = null
            try {
                val outcome = store.resend(machineId, sessionId, unknown.clientMessageId, text, files)
                sentHere += outcome.clientMessageId
                when (outcome) {
                    is SendOutcome.Sent -> {
                        delivered = true
                        // Answered with the first id: that message had arrived, none went now.
                        if (outcome.clientMessageId == unknown.clientMessageId) sentence = ARRIVED_NOTHING_SENT else sentAs = outcome.clientMessageId
                    }
                    // The machine holds it in its agent's waiting list: the stack shows it, nothing comes back.
                    is SendOutcome.Waiting -> {
                        delivered = true
                        sentAs = outcome.clientMessageId
                    }
                    // Refused, the new send or the first one found so: it never arrived. Its mark says why.
                    is SendOutcome.Rejected -> givenBack = true
                    is SendOutcome.Failed -> {
                        sentence = outcome.reason
                        // Under the first id nothing changed (its completion has left, its write is still
                        // out, the choice could not be saved, it was settled meanwhile): its card, or its
                        // settling, still answers for the message. Under another, the new send failed.
                        if (outcome.clientMessageId != unknown.clientMessageId) {
                            givenBack = true
                            retry = true
                        }
                    }
                    // The new send's outcome is unknown in its turn: it has its own card.
                    is SendOutcome.Unknown -> Unit
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                sentence = messageOf(e)
                // Whatever broke, the message is given back unless the ledger still holds a send of this conversation.
                givenBack = delivery.sends.forSession(machineId, sessionId).isEmpty()
            } finally {
                val awaited = sentAs?.let { onItsWay.copy(clientMessageId = it) }
                _state.update {
                    val composer = composerAfterSendAgain(unknown, delivered, givenBack, it.draft, it.attachments)
                    it.copy(
                        draft = composer.first,
                        attachments = composer.second,
                        pending = if (it.pending === onItsWay) awaited else it.pending,
                        error = sentence ?: it.error,
                        errorRetry = if (sentence != null) retry else it.errorRetry,
                    )
                }
                storeComposer()
                readDelivery()
                _state.update { it.copy(sending = false) }
                awaitEcho(awaited)
            }
        }
    }

    /** The phone's copy of an accepted message goes when the conversation has not said it after [ECHO_WAIT_MS]. */
    private fun awaitEcho(awaited: PendingTurn?) {
        if (awaited == null) return
        scope.launch {
            delay(ECHO_WAIT_MS)
            _state.update { if (it.pending === awaited) it.copy(pending = null) else it }
        }
    }

    private fun deliver(call: suspend (text: String, attachments: List<Attachment>) -> SendOutcome) {
        val current = _state.value
        if ((current.draft.isBlank() && current.attachments.isEmpty()) || current.sending || current.uploads > 0) return
        // A Send again answered with the first id as sent: that message had arrived, none went now.
        val unknownAtStart = current.unknownSend
        val text = current.draft
        val attachments = current.attachments
        val conversation = store.state.value.conversations[conversationKey(machineId, sessionId)]
        val onItsWay = PendingTurn(
            text = text,
            attachments = attachments,
            startedAt = System.currentTimeMillis(),
            // Nothing can be counted before the first page is in.
            mark = conversation?.takeIf { it.cursor.loaded }?.let { markOf(it.conversation) },
        )
        // The message leaves the field for the transcript at once; the field takes the next draft.
        _state.update {
            it.copy(sending = true, error = null, errorRetry = false, draft = "", attachments = emptyList(), pending = onItsWay)
        }
        // Set before the launch, so a close() right after Send sees it whatever the dispatcher.
        inFlightText = text
        scope.launch {
            // What did not go, to give back to the field; null once the message is the conversation's.
            var back: Pair<String, List<Attachment>>? = text to attachments
            var sentence: String? = null
            var retry = false
            var sentAs: String? = null
            try {
                // The store clears the draft only when the stored one is the text sent.
                draftWrite?.cancel()
                drafts.set(machineId, sessionId, text)
                val outcome = call(text, attachments)
                // Its id is this chat's from now on: a hand-back of it is its send's to give back.
                sentHere += outcome.clientMessageId
                when (outcome) {
                    is SendOutcome.Sent -> {
                        // Its own write: what it sent leaves. "It had arrived": only what the first message carried.
                        val after = composerAfterSent(outcome.clientMessageId, unknownAtStart, text, attachments, text, attachments)
                        sentence = after.error
                        back = if (after.draft.isEmpty() && after.attachments.isEmpty()) null else after.draft to after.attachments
                        // Drawn until the conversation says it; a Send again that sent nothing draws nothing.
                        if (after.error == null) sentAs = outcome.clientMessageId
                    }
                    // The machine holds it in its agent's waiting list: the stack is where it shows,
                    // and its own end gives it back if the session hands it back unsent.
                    is SendOutcome.Waiting -> {
                        back = null
                        sentAs = outcome.clientMessageId
                    }
                    // The rejection's mark says why above the draft, and stays through a restart.
                    is SendOutcome.Rejected -> Unit
                    is SendOutcome.Failed -> {
                        sentence = outcome.reason
                        retry = true
                    }
                    // The machine may hold it: it stays on its card, and nothing of it goes back in the
                    // field. Only a send the phone could not even record did not leave and is promised
                    // no card: that one comes back.
                    is SendOutcome.Unknown -> if (outcome.reason != KEPT_NOT_SAVED) back = null
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                sentence = messageOf(e)
                retry = true
            } finally {
                inFlightText = null
                val given = back
                val awaited = sentAs?.let { onItsWay.copy(clientMessageId = it) }
                _state.update {
                    it.copy(
                        draft = if (given == null) it.draft else fieldAfterFailedSend(given.first, it.draft),
                        attachments = if (given == null) it.attachments else given.second + it.attachments,
                        pending = if (it.pending === onItsWay) awaited else it.pending,
                        error = sentence ?: it.error,
                        errorRetry = if (sentence != null) retry else it.errorRetry,
                    )
                }
                // What the field and its chips hold now is the draft, and the stores hold it too: a text
                // given back is always written, whatever the store is believed to hold (the person may
                // have typed and deleted while the send was out), and a message left on its card leaves
                // the stores with it, so a process that dies brings back only what was typed since.
                storeComposer()
                readDelivery()
                _state.update { it.copy(sending = false) }
                awaitEcho(awaited)
            }
        }
    }

    @Volatile private var discarding = false

    /**
     * "Discard", decided at once against any reconnection pass of the machine; what the server
     * had answered before stands and is said. Discarded, the send and its mark go, and what it
     * carried: its text while the field still holds it, its files; an edit and a file added since
     * stay. Arrived before the choice, the delivered text leaves the composer and it
     * says so. Refused, the rejection's mark stays with the draft. A completion already on its
     * way, or the send's own write still out, changes nothing and says why.
     */
    fun discard() {
        val unknown = _state.value.unknownSend ?: return
        if (discarding) return
        discarding = true
        scope.launch {
            try {
                val result = store.discardUnknown(machineId, sessionId, unknown.clientMessageId)
                val shown = _state.value
                val after = composerAfterDiscard(result, shown.draft, shown.attachments, unknown)
                if (after.clearsStored) {
                    delivery.marks.clear(machineId, sessionId)
                    draftWrite?.cancel()
                    drafts.clear(machineId, sessionId)
                    owner.kv.remove(attachmentKey)
                } else if (result == DeliveryController.DiscardResult.Discarded) {
                    // The ledger took out of the stores what the discarded message carried; the field's own
                    // copy follows, and a text typed just now and not yet written lands as it now reads.
                    draftWrite?.cancel()
                    drafts.set(machineId, sessionId, after.draft)
                    if (after.attachments.isEmpty()) owner.kv.remove(attachmentKey) else owner.kv.set(attachmentKey, AttachmentJson.encodeList(after.attachments))
                }
                _state.update { it.copy(draft = after.draft, attachments = after.attachments, error = after.error, errorRetry = false) }
            } finally {
                discarding = false
                readDelivery()
            }
        }
    }

    /** Stops the agent's turn. */
    fun interrupt() {
        scope.launch {
            val outcome = store.interrupt(machineId, sessionId)
            if (!outcome.ok) _state.update { it.copy(error = outcome.error, errorRetry = false) }
        }
    }

    /**
     * Answers a permission or a question shown in the transcript. [requestId] is the request the
     * person saw; one answer goes per request at a time, and an answer to a request that no
     * longer waits is dropped (answerMayGo). The card holds still until the write returns.
     */
    fun answer(requestId: String, optionId: String, answers: Map<String, String>?) {
        if (!beginAnswer(requestId)) return
        scope.launch {
            try {
                val outcome = store.answerInChat(machineId, sessionId, requestId, optionId, answers?.takeIf { it.isNotEmpty() })
                if (outcome.ok) forgetForm(requestId) else _state.update { it.copy(error = outcome.error, errorRetry = false) }
            } finally {
                _controls.update { it.copy(answering = it.answering - requestId) }
            }
        }
    }

    /** Marks [requestId]'s answer on its way, or says no when it may not go (answerMayGo). On the main thread. */
    private fun beginAnswer(requestId: String): Boolean {
        val conversation = store.state.value.conversations[conversationKey(machineId, sessionId)]?.conversation ?: return false
        if (!answerMayGo(requestId, openRequests(conversation.entries).map { it.id }, _controls.value)) return false
        _controls.update { it.copy(answering = it.answering + requestId) }
        return true
    }

    /**
     * Answers a question's card. One line per question goes the store's way, which marks the
     * card answered at once; a hosted multi-select's labels go as a list, written here, and the
     * card is marked answered by this chat until the conversation says so itself.
     */
    fun answerForm(requestId: String, optionId: String, answers: Map<String, FormAnswer>) {
        val lists = answers.filterValues { it is FormAnswer.Choices }.mapValues { (it.value as FormAnswer.Choices).values }
        if (lists.isEmpty()) {
            answer(requestId, optionId, answers.mapValues { formAnswerText(it.value) })
            return
        }
        val lines = answers.filterValues { it is FormAnswer.Text }.mapValues { (it.value as FormAnswer.Text).value }
        if (!beginAnswer(requestId)) return
        scope.launch {
            try {
                store.connect(machineId).client.sessions.write(sessionId, PermissionResponse(requestId, optionId, lines, lists))
                _controls.update { it.copy(answeredHere = it.answeredHere + requestId) }
                forgetForm(requestId)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(error = messageOf(e), errorRetry = false) }
            } finally {
                _controls.update { it.copy(answering = it.answering - requestId) }
            }
        }
    }

    /** Asks for the page before the oldest shown. */
    fun loadOlder() {
        scope.launch { store.loadOlder(machineId, sessionId) }
    }

    /**
     * Adds a picked file: described, admitted by the core's rules (a refusal is said, a note
     * kept), read under the files route's ceiling and uploaded through the machine's prepare
     * route, then labelled after what the message holds and kept in the attachment draft. A
     * server without the files route says so once and takes no more files for that machine.
     */
    fun attach(uri: Uri, kindHint: PickedKind?) {
        // Counted at the pick, before its turn comes: every file chosen shows as on its way at once.
        _state.update { it.copy(uploads = it.uploads + 1, error = null, errorRetry = false) }
        scope.launch {
            try {
                attaching.withLock {
                    val sentence = try {
                        attachOne(uri, kindHint)
                    } catch (e: CancellationException) {
                        throw e
                    } catch (_: Exception) {
                        ATTACH_FAILED
                    }
                    // One file's note or refusal is not wiped by the next file going well.
                    if (sentence != null) _state.update { it.copy(error = sentence, errorRetry = false) }
                }
            } finally {
                _state.update { it.copy(uploads = (it.uploads - 1).coerceAtLeast(0)) }
            }
        }
    }

    /** One file; answers the sentence to show, null when it went without one. */
    private suspend fun attachOne(uri: Uri, kindHint: PickedKind?): String? {
        val file = files.describe(uri, kindHint) ?: return ATTACH_FAILED
        val current = _state.value
        val context = AdmissionContext(
            count = current.attachments.size,
            imageBytes = current.attachments.filterIsInstance<FileAttachment>().filter { it.delivery == FileDelivery.Image }.sumOf { it.size },
            imagesSupported = current.imagesSupported,
            filesRoute = filesRouteOf(machineId),
        )
        val admitted = when (val admission = admit(file, context)) {
            is Admission.Refused -> return admission.reason
            is Admission.Admitted -> admission
        }
        val base64 = files.readBase64(uri, MAX_TRANSFER_BYTES) ?: return ATTACH_FAILED
        val record = try {
            store.connect(machineId).client.attachments.prepareUpload(sessionId, file.name, base64, admitted.image)
        } catch (e: ServerError) {
            if (e.capabilityUnavailable || e.status == 404) {
                markNoFilesRoute(machineId)
                _state.update { it.copy(filesRoute = false) }
                return NO_FILES_ROUTE
            }
            return ATTACH_FAILED
        }
        val next = _state.value.attachments.let { it + labelled(record, it) }
        owner.kv.set(attachmentKey, AttachmentJson.encodeList(next))
        // A picture's chip shows it, from the phone's own copy; the server's path is not readable here.
        if (record.delivery == FileDelivery.Image || record.mimeType.startsWith("image/")) {
            _controls.update { it.copy(thumbnails = it.thumbnails + (record.id to uri.toString())) }
        }
        _state.update { it.copy(attachments = next) }
        return admitted.note
    }

    /** Removes the chip at [index] from the message and from the attachment draft. */
    fun removeAttachment(index: Int) {
        val next = _state.value.attachments.filterIndexed { i, _ -> i != index }
        _state.update { it.copy(attachments = next) }
        scope.launch {
            if (next.isEmpty()) owner.kv.remove(attachmentKey) else owner.kv.set(attachmentKey, AttachmentJson.encodeList(next))
        }
    }
}

/** The attachment draft as stored; an unreadable one is no attachment. */
private fun decodeAttachments(raw: String): List<Attachment> = try {
    (Json.parseToJsonElement(raw) as? JsonArray)?.mapNotNull(AttachmentJson::decode).orEmpty()
} catch (_: Exception) {
    emptyList()
}

/**
 * Keeps one conversation's [ChatSession] for as long as its place in the back stack lives: a
 * screen opened over the chat does not end it, so the chat comes back with its transcript, its
 * opened rows, its earlier pages and its half-filled forms. The session is let go when the
 * chat is left for good (its entry is destroyed) or the owner changes.
 */
internal class ChatHolder : ViewModel() {
    private var held: ChatSession? = null
    private var heldFor: OwnerSession? = null

    /** The session of [owner], made by [make] and opened the first time it is asked for. */
    fun session(owner: OwnerSession?, make: () -> ChatSession?): ChatSession? {
        if (held == null || heldFor !== owner) {
            held?.close()
            heldFor = owner
            held = if (owner == null) null else make()?.also { it.open() }
        }
        return held
    }

    override fun onCleared() {
        held?.close()
        held = null
    }
}
