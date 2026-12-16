package com.clave.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.semantics.contentDescription
import com.clave.ui.theme.shadow
import kotlinx.coroutines.launch
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.runtime.snapshotFlow
import com.clave.core.chat.Block
import com.clave.core.chat.StatusCard
import com.clave.core.chat.findMatches
import com.clave.core.chat.hasContent
import com.clave.core.chat.occurrences
import com.clave.core.chat.searchNeedle
import com.clave.ui.chat.StatusCardView
import com.clave.ui.components.BackWhile
import com.clave.ui.components.SearchBar
import com.clave.ui.components.SearchMarks
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull
import com.clave.core.chat.Entry
import com.clave.core.chat.GroupStatus
import com.clave.core.chat.attachmentKind
import com.clave.core.chat.approvalRunSummary
import com.clave.core.chat.blockKey
import com.clave.core.chat.decisionWord
import com.clave.core.chat.describeApproval
import com.clave.core.chat.describeToolHead
import com.clave.core.chat.failureCount
import com.clave.core.chat.groupStatus
import com.clave.core.chat.isQuestion
import com.clave.core.chat.markerOf
import com.clave.core.chat.parseDelivery
import com.clave.core.chat.questionKey
import com.clave.core.chat.formAnswerText
import com.clave.core.chat.refused
import com.clave.core.chat.relativeTime
import com.clave.core.chat.toolGroupSummary
import com.clave.core.chat.toolLine
import com.clave.core.chat.toolPanel
import com.clave.core.chat.toolRowHint
import com.clave.core.contract.Attachment
import com.clave.core.contract.FormAnswer
import com.clave.core.contract.FileAttachment
import com.clave.core.contract.GroupAttachment
import com.clave.core.contract.SessionAttachment
import com.clave.ui.chat.AnswerFoot
import com.clave.ui.chat.ApprovalCard
import com.clave.ui.chat.ChatControlsView
import com.clave.ui.chat.ChatHeader
import com.clave.ui.chat.ChoiceSheet
import com.clave.ui.chat.Composer
import com.clave.ui.chat.ComposerStatusRow
import com.clave.ui.chat.ControlSheet
import com.clave.ui.chat.FormCard
import com.clave.ui.chat.FormDraft
import com.clave.ui.chat.OptionButton
import com.clave.ui.chat.PermissionPrompt
import com.clave.ui.chat.SlashCommandView
import com.clave.ui.chat.SlashMenu
import com.clave.ui.chat.PromptView
import com.clave.ui.chat.PromptDock
import com.clave.ui.chat.QuestionView
import com.clave.ui.chat.ToolRow
import com.clave.ui.chat.ToolSectionView
import com.clave.ui.chat.ToolStatus
import com.clave.ui.chat.UserTurn
import com.clave.ui.chat.WorkCardView
import com.clave.ui.chat.WorkCards
import com.clave.ui.chat.WorkingRow
import com.clave.ui.chat.WritingDot
import com.clave.ui.components.ButtonKind
import com.clave.ui.components.Chip
import com.clave.ui.components.ClaveButton
import com.clave.ui.components.ClaveIconButton
import com.clave.ui.components.EmptyState
import com.clave.ui.components.ListRow
import com.clave.ui.components.Notice
import com.clave.ui.components.NoticeAction
import com.clave.ui.components.NoticeKind
import com.clave.ui.components.ScreenScaffold
import com.clave.ui.components.StatusDot
import com.clave.ui.markdown.MarkdownBlock
import com.clave.ui.markdown.MdBlock
import com.clave.ui.markdown.parseMarkdown
import com.clave.ui.theme.Clave
import com.clave.ui.theme.ClaveIcon
import com.clave.ui.theme.ClaveTypography
import com.clave.ui.theme.Icon
import com.clave.ui.theme.Metrics
import com.clave.ui.theme.Reachability
import com.clave.ui.theme.SessionStatus

/**
 * What the composer holds: the draft, its attachments by label, whether a send is in
 * flight, the last delivery's mark ("Delivered to the desktop"), and how many picked files
 * are still being read and uploaded.
 */
@Immutable
data class ChatComposerState(
    val text: String,
    val attachments: List<String>,
    val sending: Boolean,
    val deliveryMark: String?,
    val uploading: Int = 0,
)

/**
 * The message this phone just sent, as the transcript draws it at once, at the end, until the
 * conversation says it itself. It is the phone's copy of the message, never a second send of
 * it. While [sending] (the write is out) it is dimmed over "Sending…"; once the machine has
 * accepted it, it is a turn like any other, waiting only for the conversation's own copy to
 * take its place: saying "Sending…" then would be saying what is no longer true.
 */
@Immutable
data class PendingTurnView(val text: String, val attachments: List<String> = emptyList(), val sending: Boolean = true)

/**
 * A sentence about the last send or the last attachment, said directly above the composer
 * where the thumb just was. [retry]: it is a failed send's, and the draft can go again.
 */
@Immutable
data class ComposerNoticeView(
    val text: String,
    val retry: Boolean = false,
    /** A word of information (messages handed back to the field), not a failure: no warning triangle. */
    val info: Boolean = false,
)

/**
 * A message whose delivery the phone could not confirm: the person decides, never the app. The
 * card is where that message is, with its files: the field keeps only what was typed since,
 * since the machine may already hold this one, and "Send again" sends what the card shows.
 */
@Immutable
data class UnknownSendView(val text: String, val attachments: List<String> = emptyList())

/**
 * One conversation as the chat draws it. [blocks] are the core's grouped transcript, oldest
 * first; [expanded] holds the block keys the reader opened; [now] is the caller's clock.
 */
@Immutable
data class ChatScreenState(
    val title: String,
    val machineName: String?,
    val provider: String,
    val blocks: List<Block>,
    val status: SessionStatus,
    val reachability: Reachability,
    val loaded: Boolean,
    val hasOlder: Boolean,
    val loadingOlder: Boolean,
    val error: String?,
    val ended: Boolean,
    val exitCode: Int?,
    val working: Boolean,
    val composer: ChatComposerState,
    val unknownSend: UnknownSendView?,
    val pendingRequests: Int,
    val pendingLabel: String?,
    val expanded: Set<String>,
    val now: Long,
    /** The composer's status: the model, its effort, the mode and the context meter. */
    val controls: ChatControlsView = ChatControlsView(),
    /** The first permission of this conversation still waiting, docked above the composer. */
    val prompt: PromptView? = null,
    /** The background work running now (subagents, commands), as cards above the composer. */
    val work: List<WorkCardView> = emptyList(),
    /** The commands matching the "/" being typed at the start of the composer. */
    val slashCommands: List<SlashCommandView> = emptyList(),
    /** Forms answered from this phone whose answer the conversation has not echoed yet. */
    val answeredHere: Set<String> = emptySet(),
    /** Requests whose answer is on its way to the machine: their card holds still until it lands. */
    val answering: Set<String> = emptySet(),
    /** The composer chips' pictures, in their order (a content URI); null draws the file glyph. */
    val attachmentThumbnails: List<String?> = emptyList(),
    /**
     * Each block's key, in the order of [blocks] (the core's `transcriptOf`): the key stays the
     * block's own when a block arrives at the end or a page of the past is put in front. Without
     * them (a fixed transcript) a block is keyed by its place counted from the oldest.
     */
    val blockKeys: List<String> = emptyList(),
    /** The message just sent from here that the conversation has not said yet. */
    val pendingTurn: PendingTurnView? = null,
    /** Since when the agent has been on its turn (epoch ms), for the "Working…" row; null draws no time. */
    val workingSince: Long? = null,
    /** The last send's or attachment's sentence, above the composer. */
    val notice: ComposerNoticeView? = null,
    /** What the person has filled in on each open form, by request id. */
    val forms: Map<String, FormDraft> = emptyMap(),
    /** The workspace the session ran in, by name: an ended session offers a new chat there. */
    val workspaceName: String? = null,
    /** The session as its actions name it (the header's More); null offers no actions. */
    val session: SessionTarget? = null,
    /** The accounts the session may move to, once asked for. */
    val accounts: AccountSwitchView? = null,
    /** The ended session can be resumed from here: it is a chat this phone can talk to. */
    val canResume: Boolean = false,
    /** The account the session runs on hit its limit and no turn has been served since. */
    val limit: LimitNoticeView? = null,
    /** The messages waiting for the agent, docked above the composer; null when none wait. */
    val waiting: WaitingStackView? = null,
    /** The subagents whose own conversation the phone holds, by the call that started them: their
     *  tool row offers it (PRDCT-6332). */
    val subagentLogs: Set<String> = emptySet(),
)

/**
 * What the chat asks of its host beyond the transcript and the composer: the pickers under the
 * composer. A separate holder so a screen that does not offer one keeps its call short.
 */
@Immutable
data class ChatActions(
    /** A picker opened: the host reads the choices again (the models may have changed). */
    val onOpenControls: () -> Unit = {},
    val onPickModel: (String) -> Unit = {},
    val onPickEffort: (String) -> Unit = {},
    val onPickMode: (String) -> Unit = {},
    val onDismissRefusal: () -> Unit = {},
    /** Stop one background task by its id. */
    val onStopTask: (String) -> Unit = {},
    /** A question's answers as the form gives them, a multi-select as a list; null sends one line each through onAnswer. */
    val onAnswerForm: ((requestId: String, optionId: String, answers: Map<String, FormAnswer>) -> Unit)? = null,
    /** The person filled in or moved on a form: the host applies the change to what it keeps for the request. Null leaves it to the card. */
    val onFormChange: ((requestId: String, change: (FormDraft) -> FormDraft) -> Unit)? = null,
    /** The sentence above the composer was read. */
    val onDismissNotice: () -> Unit = {},
    /** The machine does not answer: try it again now. Null offers no retry. */
    val onRetryConnection: (() -> Unit)? = null,
    /** The session has ended: start another in its workspace. Null offers none. */
    val onNewChat: (() -> Unit)? = null,
    /** Close the session on its machine, once the person confirmed. */
    val onCloseSession: () -> Unit = {},
    /** Bring the ended session back, its conversation resumed where the agent can. */
    val onResume: () -> Unit = {},
    /** The switch sheet opened: the host reads the accounts and their usage again. */
    val onOpenAccounts: () -> Unit = {},
    /** Move the session to [account]; [fromLimit]: from the limit notice, the refused message goes again. */
    val onSwitchAccount: (account: AccountChoice, fromLimit: Boolean) -> Unit = { _, _ -> },
    /** Take a waiting message back before the agent reads it. */
    val onTakeBack: (messageId: String) -> Unit = {},
    /** Open a subagent's own conversation, read-only, by the call that started it. Null offers none. */
    val onOpenSubagent: ((String) -> Unit)? = null,
)

/** An attachment as a chip says it: its marker ("[Image #1]") or its kind, then its name. */
internal fun attachmentLabel(a: Attachment): String = when (a) {
    is FileAttachment -> "${markerOf(a) ?: attachmentKind(a).word} ${a.name}"
    is SessionAttachment -> "${markerOf(a) ?: "Session"} ${a.name}"
    is GroupAttachment -> "${markerOf(a) ?: "Group"} ${a.name}"
}

/** The line above a message another tab sent: who sent it. Null for the person's own words. */
internal fun deliveredCaption(text: String): String? =
    parseDelivery(text)?.let { "${it.sender?.name ?: "Another agent"} · delivered" }

private fun toolStatusOf(tool: Entry.Tool): ToolStatus = when {
    !tool.complete -> ToolStatus.Running
    tool.failed -> ToolStatus.Failed
    else -> ToolStatus.Complete
}

private fun GroupStatus.toToolStatus(): ToolStatus = when (this) {
    GroupStatus.Running -> ToolStatus.Running
    GroupStatus.Failed -> ToolStatus.Failed
    GroupStatus.Complete -> ToolStatus.Complete
}

/** What an approval row says once nothing more is owed on it; null while it waits. */
internal fun approvalAnswered(entry: Entry.Permission): String? {
    val answer = entry.answer
    return when {
        answer == null && entry.answeredElsewhere -> "No longer awaiting an answer"
        answer == null -> null
        isQuestion(entry.request) -> if (refused(entry.request, answer)) "Skipped" else "Answered"
        else -> decisionWord(entry.request, answer)
    }
}

/**
 * One conversation, in the desktop chat view's shapes: the transcript newest at the bottom,
 * paged backwards as the reader scrolls up to the oldest message; the composer, the requests
 * dock and the delivery notices pinned above the keyboard. The machine's reachability is a
 * line of its own, never folded into the session's state: quiet while the phone connects, a
 * notice with a retry when the machine does not answer. A message whose delivery is unknown is
 * never sent again on its own: the reader picks "Send again" or "Discard".
 *
 * A send puts the keyboard away on purpose, so the answer has the screen, and brings the
 * transcript to its end, where the message appears at once (dimmed until the conversation
 * says it) and the agent's work is said until its first word.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ChatScreen(
    state: ChatScreenState,
    onBack: () -> Unit,
    onRequests: () -> Unit,
    onLoadOlder: () -> Unit,
    onTextChange: (String) -> Unit,
    onSend: () -> Unit,
    onStop: () -> Unit,
    onPickPhotos: () -> Unit,
    onTakePhoto: () -> Unit,
    onPickDocuments: () -> Unit,
    onRemoveAttachment: (Int) -> Unit,
    onAnswer: (requestId: String, optionId: String, answers: Map<String, String>) -> Unit,
    onToggle: (blockKey: String) -> Unit,
    onResend: () -> Unit,
    onDiscard: () -> Unit,
    onLink: (String) -> Unit,
    modifier: Modifier = Modifier,
    actions: ChatActions = ChatActions(),
) {
    var attaching by remember { mutableStateOf(false) }
    var sheet by remember { mutableStateOf<ControlSheet?>(null) }
    var sessionSheet by remember { mutableStateOf<SessionSheet?>(null) }
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    // Counts the reader's own sends: each one brings the transcript to its end.
    var sends by remember { mutableIntStateOf(0) }
    // Counts the taps on the dock that ask for the question's card.
    var reveals by remember { mutableIntStateOf(0) }
    val leaveForTheAnswer = {
        focus.clearFocus()
        keyboard?.hide()
        sends++
    }
    val openQuestion = state.blocks.any { it.isOpenQuestion(state.answeredHere) }
    // Find in this conversation (PRDCT-6332): opened from the More sheet, the header becomes its
    // field; Back closes it before it leaves the chat.
    val search = rememberTranscriptSearch()
    BackWhile(search.open) { search.close() }
    val keys = remember(state.blocks, state.blockKeys) { transcriptKeys(state.blocks, state.blockKeys) }
    val matches = remember(state.blocks, keys, search.settled, search.open) {
        if (search.open) findMatches(state.blocks, keys, search.settled) else emptyList()
    }
    SearchDriver(search, state, onLoadOlder)
    ScreenScaffold(
        modifier = modifier,
        header = {
            if (search.open) {
                SearchBar(
                    query = search.query,
                    onQueryChange = search::type,
                    status = search.status(matches),
                    busy = search.paging || (search.pending && searchNeedle(search.query).isNotEmpty()),
                    canOlder = searchNeedle(search.settled).isNotEmpty() && !search.paging,
                    canNewer = matches.isNotEmpty() && !search.paging,
                    onOlder = { search.older(matches, state.hasOlder) },
                    onNewer = { search.newer(matches) },
                    onClose = search::close,
                )
            } else ChatHeader(
                title = state.title,
                // The state leads: a long machine name is what the line may cut, never the word that says what the agent is doing.
                subtitle = listOfNotNull(state.status.label, state.machineName).joinToString(" · "),
                provider = state.provider,
                onBack = onBack,
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                status = state.status,
                actions = {
                    RequestsAction(state.pendingRequests, onRequests)
                    val target = state.session
                    if (target != null) {
                        // The act under way is said where it was asked for: a spinner in the button's place.
                        if (target.busy != null) {
                            Box(Modifier.size(Metrics.touchTarget, Metrics.controlHeight), contentAlignment = Alignment.Center) {
                                SmallSpinner(Modifier.semantics { contentDescription = busyWords(target.busy) })
                            }
                        } else {
                            ClaveIconButton(ClaveIcon.EllipsisHorizontal, onClick = { sessionSheet = SessionSheet.Actions }, contentDescription = "More")
                        }
                    }
                },
            )
        },
        bottom = {
            Column(
                Modifier.fillMaxWidth().padding(horizontal = Metrics.gutter).padding(bottom = Metrics.space(2)),
                verticalArrangement = Arrangement.spacedBy(Metrics.space(2)),
            ) {
                val unknown = state.unknownSend
                if (unknown != null) {
                    UnknownSendCard(
                        unknown,
                        onResend = {
                            leaveForTheAnswer()
                            onResend()
                        },
                        onDiscard = onDiscard,
                    )
                }
                if (state.ended) {
                    val newChat = actions.onNewChat
                    EndedNotice(
                        "This session has ended" + (state.exitCode?.let { " (exit $it)" } ?: ""),
                        resume = if (state.canResume) actions.onResume else null,
                        resuming = state.session?.busy == SessionBusy.Resuming,
                        newChat = if (newChat != null && state.workspaceName != null) NoticeAction("New chat in ${state.workspaceName}", newChat) else null,
                    )
                }
                val limit = state.limit
                if (limit != null && !state.ended) {
                    LimitNotice(
                        limit,
                        busy = state.session?.busy == SessionBusy.Switching,
                        onContinue = {
                            actions.onOpenAccounts()
                            sessionSheet = SessionSheet.Accounts(fromLimit = true)
                        },
                    )
                }
                val prompt = state.prompt
                if (prompt != null && !state.ended) {
                    PermissionPrompt(prompt, onAnswer = { requestId, optionId -> onAnswer(requestId, optionId, emptyMap()) })
                } else {
                    // A question's card is in the transcript: the bar brings it. Anything else
                    // this chat does not draw (a secret) is answered on the Requests screen.
                    PromptDock(
                        state.pendingRequests,
                        state.pendingLabel ?: "Waiting for your answer",
                        onOpen = { if (openQuestion) reveals++ else onRequests() },
                    )
                }
                if (!state.ended) WorkCards(state.work, onStop = actions.onStopTask, onOpen = actions.onOpenSubagent)
                if (!state.ended) SlashMenu(state.slashCommands, onPick = { onTextChange(it.insert) })
                val notice = state.notice
                if (notice != null) {
                    ComposerNotice(
                        notice,
                        onRetry = {
                            leaveForTheAnswer()
                            onSend()
                        },
                        onDismiss = actions.onDismissNotice,
                    )
                }
                val waiting = state.waiting
                if (waiting != null && waiting.rows.isNotEmpty()) WaitingStack(waiting, actions.onTakeBack)
                // An ended session takes no message: its composer goes, unless it still holds
                // words or files the person may want to read back.
                val kept = state.composer.text.isNotEmpty() || state.composer.attachments.isNotEmpty()
                if (!state.ended || kept) Composer(
                    text = state.composer.text,
                    onTextChange = onTextChange,
                    onSend = {
                        leaveForTheAnswer()
                        onSend()
                    },
                    onStop = onStop,
                    onAttach = { attaching = true },
                    working = state.working,
                    sending = state.composer.sending,
                    attachments = state.composer.attachments,
                    thumbnails = state.attachmentThumbnails,
                    onRemoveAttachment = onRemoveAttachment,
                    deliveryMark = state.composer.deliveryMark,
                    placeholder = "Write a message…",
                    enabled = !state.ended,
                    sendBlocked = state.unknownSend != null,
                    uploading = state.composer.uploading,
                )
                val refusal = state.controls.refusal
                if (refusal != null) {
                    Notice(refusal, kind = NoticeKind.Warning, action = NoticeAction("Dismiss", actions.onDismissRefusal))
                }
                if (!state.ended) ComposerStatusRow(
                    controls = state.controls,
                    enabled = true,
                    onOpen = {
                        actions.onOpenControls()
                        sheet = it
                    },
                )
            }
        },
    ) { padding ->
        Column(Modifier.fillMaxSize().padding(padding)) {
            val notices = Modifier.padding(horizontal = Metrics.gutter).padding(top = Metrics.space(2))
            val machine = state.machineName ?: "The machine"
            when (state.reachability) {
                Reachability.Reachable -> Unit
                // Connecting is the ordinary first moment of every chat: said quietly, in a line.
                Reachability.Connecting -> Connecting(state.machineName, notices)
                Reachability.Unreachable -> Notice(
                    "Not reachable: $machine is not answering.",
                    kind = NoticeKind.Warning,
                    modifier = notices,
                    action = actions.onRetryConnection?.let { NoticeAction("Retry", it) },
                )
                Reachability.Refused -> Notice(
                    "Token refused: pair this phone with this machine again.",
                    kind = NoticeKind.Destructive,
                    modifier = notices,
                )
            }
            if (state.error != null) Notice(state.error, kind = NoticeKind.Destructive, modifier = notices)
            if (search.open && searchNeedle(search.settled).isNotEmpty() && state.hasOlder) {
                SearchEarlierRow(paging = search.paging, onClick = { search.searchEarlier(matches) })
            }
            Box(Modifier.weight(1f).fillMaxWidth()) {
                // A message on its way is a transcript already, whatever the first page says.
                val nothing = state.blocks.isEmpty() && state.pendingTurn == null && !state.working
                when {
                    nothing && !state.loaded -> Loading()
                    nothing -> EmptyState(
                        ClaveIcon.ChatBubbleLeftRight,
                        "Start a conversation",
                        text = "Ask a question or describe what you want to build.",
                    )
                    else -> Transcript(
                        state, onLoadOlder, onAnswer, onToggle, onLink, actions,
                        sends = sends,
                        reveals = reveals,
                        // The bar above the composer already points at the question.
                        pointAtQuestion = state.prompt != null || state.pendingRequests <= 0,
                        found = if (search.open) Found(searchNeedle(search.settled), search.current, search.reveal) else null,
                    )
                }
            }
        }
    }
    when (sheet) {
        ControlSheet.Model -> ChoiceSheet(
            title = "Model",
            choices = state.controls.models,
            onPick = actions.onPickModel,
            onDismiss = { sheet = null },
            loading = state.controls.modelsLoading,
            emptyText = "This agent offers no other model.",
        )
        ControlSheet.Effort -> ChoiceSheet("Effort", state.controls.efforts, actions.onPickEffort, { sheet = null })
        ControlSheet.Mode -> ChoiceSheet("Permission mode", state.controls.modes, actions.onPickMode, { sheet = null })
        null -> Unit
    }
    val target = state.session
    if (target != null) {
        SessionSheets(
            target = target,
            sheet = sessionSheet,
            onSheet = { sessionSheet = it },
            accounts = state.accounts,
            onClose = actions.onCloseSession,
            onOpenAccounts = actions.onOpenAccounts,
            onSwitch = actions.onSwitchAccount,
            onSearch = search::show,
        )
    }
    if (attaching) {
        AttachSheet(
            onDismiss = { attaching = false },
            onPickPhotos = onPickPhotos,
            onTakePhoto = onTakePhoto,
            onPickDocuments = onPickDocuments,
        )
    }
}

/** Whether a block is a question the person can still answer here. */
private fun Block.isOpenQuestion(answeredHere: Set<String>): Boolean =
    this is Entry.Permission && isQuestion(request) && approvalAnswered(this) == null && request.id !in answeredHere

/** How close to the end still counts as being there: the desktop's 80 px, in dp. */
internal val FOLLOW_WITHIN = 80.dp

/**
 * One row of the list. A block is one row, except an answer: each of its Markdown blocks is a
 * row of its own, so the list holds on to the paragraph being read while the answer grows
 * under it, and a long answer composes only what is on screen.
 */
internal sealed interface TranscriptRow {
    val key: String

    data class Whole(override val key: String, val block: Block) : TranscriptRow
    data class Prose(override val key: String, val block: MdBlock) : TranscriptRow

    /** Under an answer: the dot while it is being written, else its copy button and stamp. */
    data class Foot(override val key: String, val answer: Entry.Assistant) : TranscriptRow

    /** Under an answer's words: the status card it ended on; [past] once the person answered it. */
    data class Card(override val key: String, val card: StatusCard, val past: Boolean) : TranscriptRow
    data class Pending(val turn: PendingTurnView) : TranscriptRow {
        override val key: String get() = "pending-turn"
    }
    data class Working(val since: Long?) : TranscriptRow {
        override val key: String get() = "working"
    }
}

/**
 * The parsed Markdown of each answer on screen, by the answer itself: an answer that did not
 * change is the same entry, so only the one being written is parsed again when a delta lands.
 */
internal class ProseCache {
    private var parsed = java.util.IdentityHashMap<Entry.Assistant, List<MdBlock>>()

    /** The blocks of every answer in [blocks]; what is no longer in the transcript is let go. */
    fun read(blocks: List<Block>): (Entry.Assistant) -> List<MdBlock> {
        val next = java.util.IdentityHashMap<Entry.Assistant, List<MdBlock>>()
        for (block in blocks) if (block is Entry.Assistant) next[block] = parsed[block] ?: parseMarkdown(block.text)
        parsed = next
        return { next[it].orEmpty() }
    }
}

/**
 * The rows of a transcript, oldest first. An exchange is the person's message and everything
 * said until their next one: its last answer carries the one copy button and stamp, and only
 * once the exchange is over ([turnOpen] false, or a later message exists), so nothing appears
 * and goes under an answer while the agent is still at it.
 */
internal fun transcriptRows(
    blocks: List<Block>,
    keys: List<String>,
    prose: (Entry.Assistant) -> List<MdBlock>,
    turnOpen: Boolean,
): List<TranscriptRow> {
    // Only the last answer's card is current, while the person has not written since.
    val current = currentCardOf(blocks)
    // Walking back from the end: the first answer met in each exchange is its last.
    val closing = HashSet<Int>()
    var answered = false
    var latest = true
    for (index in blocks.indices.reversed()) {
        val block = blocks[index]
        if (block is Entry.User || block is Block.DeliveryGroup) {
            answered = false
            latest = false
        } else if (block is Entry.Assistant && !answered) {
            answered = true
            if (block.final && !(latest && turnOpen)) closing += index
        }
    }
    val rows = ArrayList<TranscriptRow>(blocks.size)
    blocks.forEachIndexed { index, block ->
        val key = keys[index]
        if (block !is Entry.Assistant) {
            rows += TranscriptRow.Whole(key, block)
            return@forEachIndexed
        }
        prose(block).forEachIndexed { i, md -> rows += TranscriptRow.Prose("$key#$i", md) }
        block.card?.let { rows += TranscriptRow.Card("$key#card", it, past = block !== current) }
        if (!block.final || index in closing) rows += TranscriptRow.Foot("$key#foot", block)
    }
    return rows
}

/**
 * The transcript, upside down so the newest sits at the bottom and the keyboard pushes it
 * up. Reaching the oldest block asks for the page before it, once per arrival there.
 *
 * It follows the conversation for a reader who is at its end (within [FOLLOW_WITHIN] of it),
 * and always after their own send ([sends]); a reader who scrolled up stays where they are and
 * is offered the way back. The list alone does neither: it holds on to the row it shows, so a
 * row added at the end lands below the screen.
 */
@Composable
private fun Transcript(
    state: ChatScreenState,
    onLoadOlder: () -> Unit,
    onAnswer: (requestId: String, optionId: String, answers: Map<String, String>) -> Unit,
    onToggle: (blockKey: String) -> Unit,
    onLink: (String) -> Unit,
    actions: ChatActions,
    sends: Int,
    reveals: Int,
    pointAtQuestion: Boolean,
    /** What a search found, to mark and bring into view; null while no search is open. */
    found: Found? = null,
) {
    val blocks = state.blocks
    val keys = remember(blocks, state.blockKeys) { transcriptKeys(blocks, state.blockKeys) }
    val cache = remember { ProseCache() }
    val turnOpen = state.working || state.prompt != null
    val rows = remember(blocks, keys, turnOpen) { transcriptRows(blocks, keys, cache.read(blocks), turnOpen) }
    // The agent's work is said while it writes nothing: an answer being written breathes by itself.
    val silent = state.working && !(blocks.lastOrNull().let { it is Entry.Assistant && !it.final })
    val newestFirst = remember(rows, state.pendingTurn, silent, state.workingSince) {
        buildList {
            if (silent) add(TranscriptRow.Working(state.workingSince))
            state.pendingTurn?.let { add(TranscriptRow.Pending(it)) }
            addAll(rows.asReversed())
        }
    }
    val list = rememberLazyListState()
    val followWithin = with(LocalDensity.current) { FOLLOW_WITHIN.roundToPx() }

    // Before the list lays the new rows out: a reader at the end is taken to the new end.
    val newest = newestFirst.firstOrNull()?.key
    val shown = remember { arrayOfNulls<String>(1) }
    SideEffect {
        if (shown[0] != newest) {
            val atEnd = list.firstVisibleItemIndex == 0 && list.firstVisibleItemScrollOffset <= followWithin
            if (shown[0] != null && atEnd) list.requestScrollToItem(0)
            shown[0] = newest
        }
    }
    LaunchedEffect(sends) { if (sends > 0) list.scrollToItem(0) }

    // The marks of a search on the rows holding its words, and the row of its current match.
    val colors = Clave.colors
    val layout = remember(rows, found?.needle, found?.current, colors) {
        if (found == null || found.needle.isEmpty()) {
            SearchLayout(emptyMap(), null)
        } else {
            val byRow = rows.associateBy { it.key }
            searchLayout(
                rows.mapNotNull { row -> rowBlockKey(row)?.let { it to row.key } },
                count = { key -> byRow[key]?.let { rowCount(it, found.needle, colors) } ?: 0 },
                needle = found.needle,
                current = found.current,
            )
        }
    }
    val revealed by rememberUpdatedState(layout.focus)
    val viewport = with(LocalDensity.current) { FOUND_FROM_BOTTOM.roundToPx() }
    LaunchedEffect(found?.reveal) {
        val target = revealed ?: return@LaunchedEffect
        val index = newestFirst.indexOfFirst { it.key == target }
        // Brought up from the bottom edge, where the eye is not.
        if (index >= 0) list.animateScrollToItem(index, -viewport)
    }

    val loadOlder by rememberUpdatedState(onLoadOlder)
    val atOldest by remember(list) {
        derivedStateOf {
            val info = list.layoutInfo
            val last = info.visibleItemsInfo.lastOrNull()?.index ?: -1
            info.totalItemsCount > 0 && last >= info.totalItemsCount - 1
        }
    }
    // Asked when the effect runs, after the frame has laid the rows out: with keys that hold, a
    // page just put in front has left the reader where they were, away from the oldest row.
    LaunchedEffect(atOldest, state.hasOlder, state.loadingOlder) {
        if (atOldest && state.hasOlder && !state.loadingOlder) loadOlder()
    }
    val scope = rememberCoroutineScope()
    // The newest question still open, by its place in the upside-down list.
    val question = newestFirst.indexOfFirst { it is TranscriptRow.Whole && it.block.isOpenQuestion(state.answeredHere) }
    // Null while the question is on screen (or none waits); else whether it sits above what
    // is read. Derived, so a layout pass that changes nothing recomposes nothing.
    val questionAbove by remember(list, question) {
        derivedStateOf {
            val visible = list.layoutInfo.visibleItemsInfo
            if (question < 0 || visible.isEmpty() || visible.any { it.index == question }) null
            else question > visible.last().index
        }
    }
    LaunchedEffect(reveals) { if (reveals > 0 && question >= 0) list.animateScrollToItem(question) }
    // By how far, not only by which row: inside a long last row the index is still the first.
    val awayFromLatest by remember(list, followWithin) {
        derivedStateOf { list.firstVisibleItemIndex > 0 || list.firstVisibleItemScrollOffset > followWithin }
    }
    Box(Modifier.fillMaxSize()) {
    LazyColumn(
        state = list,
        reverseLayout = true,
        modifier = Modifier.fillMaxSize().testTag("chat-transcript"),
        contentPadding = PaddingValues(horizontal = Metrics.gutter, vertical = Metrics.space(3)),
        verticalArrangement = Arrangement.spacedBy(Metrics.space(3)),
    ) {
        items(newestFirst, key = { it.key }, contentType = { it::class }) { row ->
            val marks = layout.marks[row.key]
            when (row) {
                is TranscriptRow.Whole -> TranscriptBlock(
                    row.block, row.key, state.expanded, onAnswer, onToggle, onLink,
                    docked = state.prompt != null, now = state.now, answeredHere = state.answeredHere, actions = actions,
                    answering = state.answering, forms = state.forms, marks = marks, subagentLogs = state.subagentLogs,
                )
                is TranscriptRow.Prose -> MarkdownBlock(row.block, Modifier.fillMaxWidth(), onLink = onLink, marks = marks)
                is TranscriptRow.Card -> StatusCardView(row.card, past = row.past, marks = marks)
                is TranscriptRow.Foot ->
                    if (row.answer.final) AnswerFoot(row.answer.text, stamp(row.answer.at, state.now)) else WritingDot()
                is TranscriptRow.Pending -> UserTurn(row.turn.text, attachmentLabels = row.turn.attachments, pending = row.turn.sending)
                is TranscriptRow.Working -> WorkingRow(row.since)
            }
        }
        if (state.loadingOlder) {
            item(key = "loading-older") {
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(Metrics.space(2), Alignment.CenterHorizontally),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    SmallSpinner()
                    BasicText(
                        "Reading earlier messages…",
                        style = ClaveTypography.type(Metrics.textXs).copy(color = Clave.colors.theme.textSecondary),
                    )
                }
            }
        }
    }
    Row(
        Modifier.align(Alignment.BottomCenter).fillMaxWidth().padding(horizontal = Metrics.gutter, vertical = Metrics.space(2)),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
            val above = questionAbove
            if (above != null && pointAtQuestion) {
                // An older question, above what is read, points up; a newer one, down.
                FloatingPill("The agent asks you something", ClaveIcon.ChevronDown, flip = above) { scope.launch { list.animateScrollToItem(question) } }
            }
        }
        if (awayFromLatest) {
            FloatingRound(ClaveIcon.ChevronDown, "Jump to latest") { scope.launch { list.animateScrollToItem(0) } }
        }
    }
    }
}

/** The machine is being reached: a spinner and a few words, no alarm. */
@Composable
private fun Connecting(machineName: String?, modifier: Modifier = Modifier) {
    Row(
        modifier.fillMaxWidth().semantics(mergeDescendants = true) {},
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Metrics.space(2)),
    ) {
        SmallSpinner()
        BasicText(
            if (machineName == null) "Connecting…" else "Connecting to $machineName…",
            style = ClaveTypography.type(Metrics.textXs).copy(color = Clave.colors.theme.textSecondary),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/**
 * The last send's or attachment's sentence, directly above the composer: read where the thumb
 * just was, put away with the cross, and for a failed send sent again with Retry (the text is
 * back in the field, so it is the same message under a new id, by the person's own tap).
 */
@Composable
private fun ComposerNotice(notice: ComposerNoticeView, onRetry: () -> Unit, onDismiss: () -> Unit) {
    val c = Clave.colors
    val t = c.theme
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Metrics.radiusLg))
            .background(t.surface100)
            .semantics { liveRegion = LiveRegionMode.Polite }
            .padding(start = Metrics.space(3), top = Metrics.space(1), bottom = Metrics.space(1))
            .testTag("composer-notice"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Metrics.space(2)),
    ) {
        if (notice.info) {
            Box(Modifier.size(Metrics.chatGlyph), contentAlignment = Alignment.Center) { StatusDot(t.textTertiary) }
        } else {
            Icon(ClaveIcon.ExclamationTriangle, contentDescription = null, tint = c.shared.destructive, size = Metrics.chatGlyph)
        }
        // The red is the triangle's; the words take the primary ink, readable in every theme.
        BasicText(
            notice.text,
            modifier = Modifier.weight(1f).padding(vertical = Metrics.space(1.5f)),
            style = ClaveTypography.type(Metrics.textControl, lineHeight = Metrics.proseLineHeight).copy(color = t.textPrimary),
        )
        if (notice.retry) ClaveButton("Retry", onClick = onRetry, kind = ButtonKind.Secondary)
        ClaveIconButton(ClaveIcon.XMark, onClick = onDismiss, contentDescription = "Dismiss")
    }
}

/** What the header's spinner says of the act under way. */
private fun busyWords(busy: SessionBusy): String = when (busy) {
    SessionBusy.Closing -> "Closing the session"
    SessionBusy.Resuming -> "Resuming the session"
    SessionBusy.Switching -> "Switching the account"
}

/**
 * The ended session's notice: what happened, Resume as the way on when the phone can bring it
 * back (the verb, a spinner while it is under way), and a new chat in its workspace beside it.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun EndedNotice(text: String, resume: (() -> Unit)?, resuming: Boolean, newChat: NoticeAction?) {
    if (resume == null) {
        Notice(text, action = newChat)
        return
    }
    val t = Clave.colors.theme
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Metrics.radiusLg))
            .background(t.surface100)
            .padding(horizontal = Metrics.space(3), vertical = Metrics.space(2.5f))
            .testTag("ended-notice"),
        verticalArrangement = Arrangement.spacedBy(Metrics.space(2)),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(Metrics.space(2)), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(Metrics.chatGlyph), contentAlignment = Alignment.Center) { StatusDot(t.textTertiary) }
            BasicText(text, style = ClaveTypography.type(Metrics.textControl, lineHeight = Metrics.proseLineHeight).copy(color = t.textSecondary))
        }
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(Metrics.controlGap),
            verticalArrangement = Arrangement.spacedBy(Metrics.space(1.5f)),
        ) {
            ClaveButton("Resume", onClick = resume, kind = ButtonKind.Primary, icon = ClaveIcon.Play, busy = resuming)
            if (newChat != null) ClaveButton(newChat.label, onClick = newChat.onClick, kind = ButtonKind.Secondary)
        }
    }
}

/** A raised pill over the transcript: a few words and which way to go. */
@Composable
private fun FloatingPill(label: String, icon: ClaveIcon, flip: Boolean, onClick: () -> Unit) {
    val t = Clave.colors.theme
    val shape = RoundedCornerShape(Metrics.radiusXxl)
    Row(
        Modifier
            .shadow(Clave.shadows.raised, shape)
            .clip(shape)
            .background(t.surfaceRaised)
            .border(Metrics.hairline, t.borderSubtle, shape)
            .clickable(role = Role.Button, onClick = onClick)
            .heightIn(min = Metrics.controlHeight)
            .padding(horizontal = Metrics.space(3))
            .testTag("question-pill"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Metrics.space(1.5f)),
    ) {
        BasicText(label, style = ClaveTypography.type(Metrics.textControl).copy(color = t.textPrimary), maxLines = 1)
        Icon(icon, null, Modifier.rotate(if (flip) 180f else 0f), tint = t.textSecondary, size = Metrics.chatGlyph)
    }
}

/** The round "jump to latest" over the transcript's bottom end. */
@Composable
private fun FloatingRound(icon: ClaveIcon, description: String, onClick: () -> Unit) {
    val t = Clave.colors.theme
    Box(
        Modifier
            .size(Metrics.controlHeight + Metrics.space(2))
            .shadow(Clave.shadows.raised, CircleShape)
            .clip(CircleShape)
            .background(t.surfaceRaised)
            .border(Metrics.hairline, t.borderSubtle, CircleShape)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics { contentDescription = description },
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, null, tint = t.textPrimary, size = Metrics.controlIcon)
    }
}

/** One block of the transcript as the desktop's `TranscriptRow` draws it. */
@Composable
internal fun TranscriptBlock(
    block: Block,
    key: String,
    expanded: Set<String>,
    onAnswer: (requestId: String, optionId: String, answers: Map<String, String>) -> Unit,
    onToggle: (blockKey: String) -> Unit,
    onLink: (String) -> Unit,
    docked: Boolean = false,
    now: Long = 0,
    answeredHere: Set<String> = emptySet(),
    actions: ChatActions = ChatActions(),
    answering: Set<String> = emptySet(),
    forms: Map<String, FormDraft> = emptyMap(),
    /** The words a search found in the block's messages. */
    marks: SearchMarks? = null,
    /** The subagents whose own conversation is held: their Agent row opens it. */
    subagentLogs: Set<String> = emptySet(),
) {
    val t = Clave.colors.theme
    val onAnswerForm = actions.onAnswerForm
    val onFormChange = actions.onFormChange
    val openSubagent = actions.onOpenSubagent
    val opens: (Entry.Tool) -> (() -> Unit)? = { tool ->
        if (openSubagent != null && tool.id in subagentLogs) ({ openSubagent(tool.id) }) else null
    }
    when (block) {
        is Entry.User -> DeliveredOrOwnTurn(block, stamp(block.at, now), marks)
        // An answer is drawn by its own rows, one per Markdown block, never as one block.
        is Entry.Assistant -> Unit
        is Entry.Tool -> SingleTool(block, key, expanded, onToggle, opens(block))
        is Block.ToolGroup -> {
            if (block.tools.size == 1) {
                SingleTool(block.tools[0], key, expanded, onToggle, opens(block.tools[0]))
            } else {
                val open = key in expanded
                Column {
                    ToolRow(
                        summary = toolGroupSummary(block.tools),
                        // The summary counts the calls by kind already ("Read 2 files · Ran 1 command").
                        hint = "",
                        status = groupStatus(block.tools).toToolStatus(),
                        expanded = open,
                        onToggle = { onToggle(key) },
                        failures = failureCount(block.tools),
                        sections = emptyList(),
                    )
                    if (open) {
                        Column(Modifier.padding(start = Metrics.space(4))) {
                            block.tools.forEach { SingleTool(it, "$key/${it.id}", expanded, onToggle, opens(it)) }
                        }
                    }
                }
            }
        }
        // The open permission is answered on the card docked above the composer: here, its place.
        is Entry.Permission if docked && approvalAnswered(block) == null && !isQuestion(block.request) -> {
            Row(horizontalArrangement = Arrangement.spacedBy(Metrics.space(2)), verticalAlignment = Alignment.CenterVertically) {
                Icon(ClaveIcon.ShieldCheck, contentDescription = null, tint = t.textTertiary, size = Metrics.chatGlyph)
                BasicText(
                    "Waiting for your approval below",
                    style = ClaveTypography.type(Metrics.codeSize).copy(color = t.textTertiary),
                )
            }
        }
        is Entry.Permission if !block.request.questions.isNullOrEmpty() -> {
            val request = block.request
            FormCard(
                title = request.description,
                questions = request.questions.orEmpty(),
                options = request.options.map { it.id to it.label },
                onAnswer = { optionId, answers ->
                    if (onAnswerForm != null) {
                        onAnswerForm(request.id, optionId, answers)
                    } else {
                        onAnswer(request.id, optionId, answers.mapValues { formAnswerText(it.value) })
                    }
                },
                draft = block.draft.orEmpty(),
                notes = block.notes.orEmpty(),
                answered = approvalAnswered(block) ?: if (request.id in answeredHere) "Answered" else null,
                onLink = onLink,
                answering = request.id in answering,
                state = if (onFormChange != null) forms[request.id] ?: FormDraft() else null,
                onStateChange = onFormChange?.let { keep -> { change -> keep(request.id, change) } },
            )
        }
        is Entry.Permission -> {
            val request = block.request
            val approval = if (isQuestion(request)) null else describeApproval(request)
            ApprovalCard(
                title = approval?.label ?: if (isQuestion(request)) request.description else request.toolName ?: request.description,
                target = approval?.target ?: if (isQuestion(request)) null else request.description.takeIf { it != request.toolName },
                options = request.options.map { it.id to it.label },
                onAnswer = { optionId, answers -> onAnswer(request.id, optionId, answers) },
                detail = request.detail,
                questions = request.questions?.map { q ->
                    QuestionView(
                        id = questionKey(q),
                        prompt = q.question,
                        options = q.options.map { it.label },
                        multiSelect = q.multiSelect == true,
                        header = q.header,
                    )
                },
                answered = approvalAnswered(block),
            )
        }
        is Block.ApprovalGroup -> {
            val summary = approvalRunSummary(block.approvals)
            Row(horizontalArrangement = Arrangement.spacedBy(Metrics.space(2)), verticalAlignment = Alignment.Top) {
                Icon(ClaveIcon.ShieldCheck, contentDescription = null, tint = t.textTertiary, size = Metrics.chatGlyph)
                Column {
                    BasicText(summary.head, style = ClaveTypography.type(Metrics.codeSize).copy(color = t.textTertiary))
                    if (summary.detail.isNotEmpty()) {
                        BasicText(summary.detail, style = ClaveTypography.type(Metrics.textXs).copy(color = t.textTertiary))
                    }
                }
            }
        }
        is Block.DeliveryGroup -> Column(verticalArrangement = Arrangement.spacedBy(Metrics.space(2))) {
            var m = marks
            block.messages.forEach {
                DeliveredOrOwnTurn(it, stamp(it.at, now), m)
                m = m?.after(occurrences(turnBody(it), m.needle))
            }
        }
        is Entry.Error -> Notice(block.message, kind = NoticeKind.Destructive, marks = marks)
    }
}

/** A turn's stamp; none without a clock (a preview). */
internal fun stamp(at: Long, now: Long): String? = if (now <= 0 || at <= 0) null else relativeTime(at, now)

/** A user turn: the person's own words, or a message another tab sent, under who sent it. */
@Composable
private fun DeliveredOrOwnTurn(entry: Entry.User, timestamp: String? = null, marks: SearchMarks? = null) {
    val t = Clave.colors.theme
    val delivery = parseDelivery(entry.text)
    val labels = entry.attachments.orEmpty().map(::attachmentLabel)
    if (delivery == null) {
        UserTurn(entry.text, attachmentLabels = labels, interrupted = entry.interrupted, timestamp = timestamp, marks = marks)
        return
    }
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(Metrics.space(1))) {
        BasicText(
            deliveredCaption(entry.text).orEmpty(),
            style = ClaveTypography.type(Metrics.textXs).copy(color = t.textTertiary),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        UserTurn(delivery.body, attachmentLabels = labels, interrupted = entry.interrupted, timestamp = timestamp, marks = marks)
    }
}

/** One tool call on its row; its sections are read only once the reader opens it. */
@Composable
private fun SingleTool(tool: Entry.Tool, key: String, expanded: Set<String>, onToggle: (String) -> Unit, onOpen: (() -> Unit)? = null) {
    val open = key in expanded
    // Read only once opened: a closed row never turns an output into text.
    val panel = if (open) toolPanel(tool) else null
    ToolRow(
        summary = toolLine(tool),
        hint = toolRowHint(tool),
        status = toolStatusOf(tool),
        expanded = open,
        onToggle = { onToggle(key) },
        kind = describeToolHead(tool).kind.wire,
        detailedSections = panel?.sections?.map { ToolSectionView(it.label, it.text, it.language) },
        detail = panel?.detail,
        onOpen = onOpen,
    )
}

/**
 * "Delivery unknown": the message, and the two ways forward as two buttons a thumb cannot
 * confuse: Discard on the left in the neutral kind, Send again on the right as the verb. A
 * wrong tap here is a duplicate message or a lost one, so neither is a small text link.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun UnknownSendCard(send: UnknownSendView, onResend: () -> Unit, onDiscard: () -> Unit) {
    val c = Clave.colors
    val t = c.theme
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Metrics.radiusLg))
            .background(t.surface100)
            .semantics { liveRegion = LiveRegionMode.Polite }
            .padding(horizontal = Metrics.space(3), vertical = Metrics.space(2.5f)),
        verticalArrangement = Arrangement.spacedBy(Metrics.space(1.5f)),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(Metrics.space(2)), verticalAlignment = Alignment.CenterVertically) {
            Icon(ClaveIcon.ExclamationTriangle, contentDescription = null, tint = c.shared.destructive, size = Metrics.chatGlyph)
            // The red is the triangle's; the words take the primary ink, readable in every theme.
            BasicText("Delivery unknown", style = ClaveTypography.type(Metrics.textControl).copy(color = c.theme.textPrimary))
        }
        if (send.text.isNotBlank()) {
            BasicText(
                send.text,
                style = ClaveTypography.type(Metrics.textXs, lineHeight = Metrics.proseLineHeight).copy(color = t.textSecondary),
                maxLines = 3,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (send.attachments.isNotEmpty()) {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(Metrics.space(1.5f)),
                verticalArrangement = Arrangement.spacedBy(Metrics.space(1.5f)),
            ) {
                send.attachments.forEach { Chip(it, icon = ClaveIcon.Document) }
            }
        }
        Row(
            Modifier.fillMaxWidth().height(IntrinsicSize.Min).padding(top = Metrics.space(1)),
            horizontalArrangement = Arrangement.spacedBy(Metrics.controlGap),
        ) {
            OptionButton("Discard", onClick = onDiscard, modifier = Modifier.weight(1f).fillMaxHeight())
            OptionButton(
                "Send again (may duplicate)",
                onClick = onResend,
                kind = ButtonKind.Primary,
                modifier = Modifier.weight(1f).fillMaxHeight(),
            )
        }
    }
}

/** "Add to the message": photos, the camera, a document. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AttachSheet(onDismiss: () -> Unit, onPickPhotos: () -> Unit, onTakePhoto: () -> Unit, onPickDocuments: () -> Unit) {
    val t = Clave.colors.theme
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = t.surfaceRaised) {
        Column(Modifier.fillMaxWidth().navigationBarsPadding().padding(bottom = Metrics.space(4))) {
            listOf(
                Triple("Photos", ClaveIcon.Photo, onPickPhotos),
                Triple("Camera", ClaveIcon.Camera, onTakePhoto),
                Triple("Document", ClaveIcon.Document, onPickDocuments),
            ).forEach { (label, icon, action) ->
                ListRow(
                    title = label,
                    leading = { Icon(icon, contentDescription = null, tint = t.textSecondary) },
                    trailing = {},
                    onClick = {
                        onDismiss()
                        action()
                    },
                )
            }
            ListRow(title = "Cancel", trailing = {}, onClick = onDismiss)
        }
    }
}

/** What a search found, as the transcript marks it: the needle, the current match, and the count of moves to bring it into view. */
@Immutable
internal data class Found(val needle: String, val current: MatchRef?, val reveal: Int)

/** How far above the bottom edge a found match is brought: a third of a phone's height, roughly. */
private val FOUND_FROM_BOTTOM = 220.dp

/** The block a row draws a piece of, by the block's key; null for a row that draws no message words. */
private fun rowBlockKey(row: TranscriptRow): String? = when (row) {
    is TranscriptRow.Whole -> row.key
    is TranscriptRow.Prose -> row.key.substringBeforeLast('#')
    is TranscriptRow.Card -> row.key.substringBeforeLast('#')
    else -> null
}

/** How many times [needle] occurs in what [row] draws, counted as its marks are laid. */
private fun rowCount(row: TranscriptRow, needle: String, colors: com.clave.ui.theme.ClaveColors): Int = when (row) {
    is TranscriptRow.Prose -> proseCount(row.block, needle)
    is TranscriptRow.Card -> cardCount(row.card, needle, colors)
    is TranscriptRow.Whole -> when (val block = row.block) {
        is Entry.User -> occurrences(turnBody(block), needle)
        is Block.DeliveryGroup -> block.messages.sumOf { occurrences(turnBody(it), needle) }
        is Entry.Error -> occurrences(block.message, needle)
        else -> 0
    }
    else -> 0
}

/** The answer whose card is current (the desktop's `currentCard`), read off the drawn blocks: a
 *  message from another tab is a message too. */
private fun currentCardOf(blocks: List<Block>): Entry.Assistant? {
    for (block in blocks.asReversed()) {
        if (block is Entry.User && !block.withdrawn) return null
        if (block is Block.DeliveryGroup) return null
        if (block is Entry.Assistant && hasContent(block)) return if (block.card != null) block else null
    }
    return null
}

/**
 * Reads the conversation's older pages for a search, one at a time through the chat's own
 * "load earlier" path, until the search has a match above the one it stood on or the start is
 * reached. A page asked for that brings nothing (a read that failed) stops the reading.
 */
@Composable
private fun SearchDriver(search: TranscriptSearch, state: ChatScreenState, onLoadOlder: () -> Unit) {
    val latest by rememberUpdatedState(state)
    val loadOlder by rememberUpdatedState(onLoadOlder)
    // The query settles a moment after the last keystroke, then the walk starts on the newest match.
    LaunchedEffect(search.open, search.query) {
        if (!search.open || !search.pending) return@LaunchedEffect
        if (searchNeedle(search.query).isNotEmpty()) delay(SEARCH_DEBOUNCE_MS)
        val now = latest
        search.settle(findMatches(now.blocks, transcriptKeys(now.blocks, now.blockKeys), search.query))
    }
    LaunchedEffect(search.paging) {
        while (search.paging) {
            val now = latest
            val keys = transcriptKeys(now.blocks, now.blockKeys)
            if (!search.onPage(findMatches(now.blocks, keys, search.settled), now.hasOlder)) break
            val before = now.blocks.size to keys.firstOrNull()
            if (!now.loadingOlder) loadOlder()
            // The page is asked for: wait for it to start, then to land.
            withTimeoutOrNull(PAGE_START_MS) { snapshotFlow { latest.loadingOlder }.first { it } }
            snapshotFlow { latest.loadingOlder }.first { !it }
            val after = latest
            if (after.blocks.size to transcriptKeys(after.blocks, after.blockKeys).firstOrNull() == before && after.hasOlder) {
                search.pageFailed()
            }
        }
    }
}

/** How long a page asked for may take to start before the reading gives up on it. */
private const val PAGE_START_MS = 5_000L

/** "Search earlier messages": the conversation has older pages than the phone holds; a tap reads them. */
@Composable
private fun SearchEarlierRow(paging: Boolean, onClick: () -> Unit) {
    val t = Clave.colors.theme
    Row(
        Modifier
            .fillMaxWidth()
            .clickable(enabled = !paging, role = Role.Button, onClick = onClick)
            .heightIn(min = Metrics.controlHeight)
            .padding(horizontal = Metrics.gutter)
            .testTag(SEARCH_EARLIER),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Metrics.space(2)),
    ) {
        if (paging) SmallSpinner() else Icon(ClaveIcon.ArrowPath, contentDescription = null, tint = t.textTertiary, size = Metrics.chatGlyph)
        BasicText(
            if (paging) "Searching earlier messages…" else "Search earlier messages",
            style = ClaveTypography.type(Metrics.textXs).copy(color = if (paging) t.textSecondary else t.accent),
        )
    }
}

/** The test tag of the "Search earlier messages" row. */
const val SEARCH_EARLIER: String = "search-earlier"
