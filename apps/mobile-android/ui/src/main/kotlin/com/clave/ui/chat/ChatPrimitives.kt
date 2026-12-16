package com.clave.ui.chat

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.layout.layout
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import com.clave.ui.components.ButtonKind
import com.clave.ui.components.Chip
import com.clave.ui.components.ClaveButton
import com.clave.ui.components.ClaveIconButton
import com.clave.ui.components.ClaveTextField
import com.clave.ui.components.Notice
import com.clave.ui.components.NoticeKind
import com.clave.ui.components.StatusDot
import com.clave.ui.components.StatusWord
import com.clave.ui.markdown.Markdown
import com.clave.ui.theme.Clave
import com.clave.ui.theme.ClaveIcon
import com.clave.ui.theme.ClaveTypography
import com.clave.ui.theme.Icon
import com.clave.ui.theme.Metrics
import com.clave.ui.theme.shadow
import com.clave.ui.components.SearchMarks
import com.clave.ui.components.marked
import com.clave.core.chat.elapsed
import kotlinx.coroutines.delay

/**
 * The chat's visual pieces, fed plain values: the transcript logic that decides what they
 * show lives in another module, so these stay drawable alone in a preview or a test.
 */

/** A turn the person sent: boxed on surface-100 at the end of the column; an interrupted one goes hollow. */
@OptIn(ExperimentalLayoutApi::class, ExperimentalFoundationApi::class)
@Composable
fun UserTurn(
    text: String,
    modifier: Modifier = Modifier,
    attachmentLabels: List<String> = emptyList(),
    interrupted: Boolean = false,
    /** When it was said ("5 min ago"); null draws no stamp. */
    timestamp: String? = null,
    /** Its write is out and not answered yet: drawn dimmed, "Sending…" under it. */
    pending: Boolean = false,
    /** The words a search marks in it. */
    marks: SearchMarks? = null,
) {
    val t = Clave.colors.theme
    val shape = RoundedCornerShape(Metrics.radiusXxl)
    val clipboard = LocalClipboardManager.current
    val haptics = LocalHapticFeedback.current
    Column(
        modifier.fillMaxWidth().padding(start = Metrics.userTurnInset),
        horizontalAlignment = Alignment.End,
        verticalArrangement = Arrangement.spacedBy(Metrics.space(1.5f)),
    ) {
        // The message is dimmed while it is on its way; the caption under it keeps its ink, to be read.
        val dim = Modifier.alpha(if (pending) PENDING_TURN_ALPHA else 1f)
        if (attachmentLabels.isNotEmpty()) {
            FlowRow(
                modifier = dim,
                horizontalArrangement = Arrangement.spacedBy(Metrics.space(1.5f), Alignment.End),
                verticalArrangement = Arrangement.spacedBy(Metrics.space(1.5f)),
            ) {
                attachmentLabels.forEach { Chip(it, icon = ClaveIcon.Document) }
            }
        }
        val body = text.trimEnd()
        if (body.isNotEmpty()) {
            val frame = if (interrupted) {
                Modifier.border(Metrics.hairline, t.borderSubtle, shape)
            } else {
                Modifier.background(t.surface100, shape)
            }
            val colors = Clave.colors
            BasicText(
                text = remember(body, marks, colors) { marked(body, marks, colors) },
                modifier = dim
                    .clip(shape)
                    // A long press copies the message, as the desktop's copy button does.
                    .combinedClickable(
                        onClickLabel = null,
                        onLongClickLabel = "Copy",
                        onClick = {},
                        onLongClick = {
                            clipboard.setText(AnnotatedString(body))
                            haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                        },
                    )
                    .then(frame)
                    .padding(horizontal = Metrics.userTurnPaddingX, vertical = Metrics.userTurnPaddingY),
                style = ClaveTypography.type(Metrics.textSm, lineHeight = Metrics.userTurnLineHeight)
                    .copy(color = if (interrupted) t.textTertiary else t.textPrimary),
            )
        }
        val under = listOfNotNull("Sending…".takeIf { pending }, "Interrupted".takeIf { interrupted }, timestamp).joinToString(" · ")
        if (under.isNotEmpty()) {
            BasicText(
                text = under,
                modifier = Modifier.padding(horizontal = Metrics.space(1)),
                style = ClaveTypography.type(Metrics.textXs).copy(color = t.textTertiary),
            )
        }
    }
}

/** How far a message on its way is dimmed: still read at a glance, plainly not yet the conversation's. */
const val PENDING_TURN_ALPHA: Float = 0.6f

/**
 * Under the last answer of an exchange: its copy button and when it was said. One per exchange,
 * so a turn of six notes and an answer carries one stamp, not seven.
 */
@Composable
fun AnswerFoot(markdown: String, timestamp: String?, modifier: Modifier = Modifier) {
    val t = Clave.colors.theme
    val clipboard = LocalClipboardManager.current
    Row(modifier, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Metrics.space(1))) {
        ClaveIconButton(
            icon = ClaveIcon.ClipboardDocument,
            onClick = { clipboard.setText(AnnotatedString(markdown.trim())) },
            contentDescription = "Copy answer",
            size = Metrics.controlXsHeight,
        )
        if (timestamp != null) BasicText(timestamp, style = ClaveTypography.type(Metrics.textXs).copy(color = t.textTertiary))
    }
}

/** The dot that breathes under an answer still being written. */
@Composable
fun WritingDot(modifier: Modifier = Modifier) {
    StatusDot(
        color = Clave.colors.shared.statusWorking,
        pulsing = true,
        modifier = modifier.semantics { contentDescription = "Writing" },
    )
}

/**
 * The transcript's sign that the agent is at work while it writes nothing: the breathing dot,
 * "Working…" and how long since the turn began, ticking each second. [since] is epoch
 * milliseconds, null when the conversation cannot say; [clockStart] freezes the clock (a test,
 * a screenshot).
 */
@Composable
fun WorkingRow(since: Long?, modifier: Modifier = Modifier, clockStart: Long = 0) {
    val t = Clave.colors.theme
    var now by remember { mutableLongStateOf(if (clockStart > 0) clockStart else System.currentTimeMillis()) }
    LaunchedEffect(clockStart) {
        if (clockStart > 0) return@LaunchedEffect
        while (true) {
            now = System.currentTimeMillis()
            delay(1_000)
        }
    }
    val words = if (since == null) "Working…" else "Working… ${elapsed(since, now)}"
    Row(
        modifier.fillMaxWidth().heightIn(min = Metrics.controlXsHeight).semantics(mergeDescendants = true) {},
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Metrics.space(2)),
    ) {
        Box(Modifier.size(Metrics.chatGlyph), contentAlignment = Alignment.Center) {
            StatusDot(color = Clave.colors.shared.statusWorking, pulsing = true)
        }
        BasicText(words, style = ClaveTypography.type(Metrics.codeSize).copy(color = t.textTertiary), maxLines = 1)
    }
}

/** The assistant's answer on the ground, no box; a working dot breathes while it streams. */
@Composable
fun AssistantProse(
    markdown: String,
    modifier: Modifier = Modifier,
    streaming: Boolean = false,
    onLink: ((String) -> Unit)? = null,
    /** When it was said; with it, a finished answer gets its copy button and its stamp. */
    timestamp: String? = null,
) {
    val t = Clave.colors.theme
    val clipboard = LocalClipboardManager.current
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(Metrics.space(2))) {
        // The prose is selectable: a long press picks words and offers Copy.
        if (markdown.isNotBlank()) Markdown(markdown, onLink = onLink)
        if (streaming) {
            StatusDot(
                color = Clave.colors.shared.statusWorking,
                pulsing = true,
                modifier = Modifier.semantics { contentDescription = "Writing" },
            )
        } else if (timestamp != null && markdown.isNotBlank()) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Metrics.space(1))) {
                ClaveIconButton(
                    icon = ClaveIcon.ClipboardDocument,
                    onClick = { clipboard.setText(AnnotatedString(markdown.trim())) },
                    contentDescription = "Copy answer",
                    size = Metrics.controlXsHeight,
                )
                BasicText(timestamp, style = ClaveTypography.type(Metrics.textXs).copy(color = t.textTertiary))
            }
        }
    }
}

enum class ToolStatus { Running, Failed, Complete }

/** The glyph of a tool's kind, the desktop's `KIND_ICONS`. */
fun toolKindIcon(kind: String): ClaveIcon = when (kind) {
    "read" -> ClaveIcon.DocumentText
    "search" -> ClaveIcon.MagnifyingGlass
    "edit" -> ClaveIcon.PencilSquare
    "command" -> ClaveIcon.CommandLine
    "skill" -> ClaveIcon.BookOpen
    "web" -> ClaveIcon.GlobeAlt
    "agent" -> ClaveIcon.CpuChip
    else -> ClaveIcon.Wrench
}

/** The arrows turning while a tool runs: motion says "not finished" without a word. */
@Composable
private fun Spinning(content: @Composable (Modifier) -> Unit) {
    val transition = rememberInfiniteTransition(label = "tool spinner")
    val angle by transition.animateFloat(
        initialValue = 0f,
        targetValue = 360f,
        animationSpec = infiniteRepeatable(tween(Metrics.spinMillis, easing = LinearEasing)),
        label = "tool spinner angle",
    )
    content(Modifier.rotate(angle))
}

/**
 * `.chat-tool-row`: one muted line led by its kind's glyph (the spinner while running, the
 * warning when failed: the reader needs those more than the kind), opening to its sections.
 */
@Composable
fun ToolRow(
    summary: String,
    hint: String,
    status: ToolStatus,
    expanded: Boolean,
    onToggle: () -> Unit,
    modifier: Modifier = Modifier,
    failures: Int = 0,
    sections: List<Pair<String, String>> = emptyList(),
    kind: String = "other",
    /** The sections with their languages, read by the chat; wins over [sections]. */
    detailedSections: List<ToolSectionView>? = null,
    /** The call's few words beside its kind once opened: "Exit 1", "Lines 1–40". */
    detail: String? = null,
    /** A subagent's row: opens the agent's own conversation (PRDCT-6332). Null offers nothing. */
    onOpen: (() -> Unit)? = null,
) {
    val c = Clave.colors
    val t = c.theme
    Column(modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = Metrics.controlXsHeight)
                .clickable(role = Role.Button, onClick = onToggle)
                .semantics { stateDescription = if (expanded) "Expanded" else "Collapsed" },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Metrics.space(2)),
        ) {
            when (status) {
                ToolStatus.Running -> Spinning { spin ->
                    Icon(ClaveIcon.ArrowPath, null, spin, tint = t.textTertiary, size = Metrics.chatGlyph)
                }
                ToolStatus.Failed ->
                    Icon(ClaveIcon.ExclamationTriangle, null, tint = c.shared.destructive, size = Metrics.chatGlyph)
                ToolStatus.Complete -> Icon(toolKindIcon(kind), null, tint = t.textTertiary, size = Metrics.chatGlyph)
            }
            val line = if (hint.isBlank()) summary else "$summary  ${hint.lineSequence().first()}"
            BasicText(
                text = line,
                modifier = Modifier.weight(1f, fill = false),
                style = ClaveTypography.type(Metrics.codeSize).copy(color = t.textTertiary),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            // The red is the dot's, the count's words the readable ink.
            if (failures > 0) StatusWord("$failures failed", c.shared.destructive)
            if (onOpen != null) {
                // The glyph is the row's small one; the box that takes the tap is the full
                // [Metrics.touchTarget] square around it. The row keeps its own line: the box is
                // laid out the row's height and reaches above and below it, so an Agent row is
                // as tall as any other and still a full target.
                ClaveIconButton(
                    ClaveIcon.Eye,
                    onClick = onOpen,
                    contentDescription = "Show its work",
                    size = Metrics.touchTarget,
                    modifier = Modifier.layout { measurable, constraints ->
                        val placeable = measurable.measure(constraints.copy(minHeight = 0, maxHeight = Constraints.Infinity))
                        val line = Metrics.controlXsHeight.roundToPx()
                        layout(placeable.width, line) { placeable.place(0, (line - placeable.height) / 2) }
                    },
                    glyph = Metrics.controlSmIcon,
                )
            }
            Icon(
                ClaveIcon.ChevronRight,
                null,
                Modifier.rotate(if (expanded) 90f else 0f).alpha(if (expanded) 1f else Metrics.restingChevronAlpha),
                tint = t.textTertiary,
                size = Metrics.chatGlyph,
            )
        }
        if (expanded) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = Metrics.space(0.5f), bottom = Metrics.space(1.5f))
                    .clip(RoundedCornerShape(Metrics.radiusLg))
                    .background(t.surface50)
                    .border(Metrics.hairline, t.borderSubtle, RoundedCornerShape(Metrics.radiusLg))
                    .padding(horizontal = Metrics.space(2.5f), vertical = Metrics.space(2)),
                verticalArrangement = Arrangement.spacedBy(Metrics.space(1.5f)),
            ) {
                val shown = detailedSections ?: sections.map { (label, body) -> ToolSectionView(label, body, guessLanguage(body)) }
                if (detail != null) {
                    BasicText(detail, style = ClaveTypography.type(Metrics.textXs).copy(color = t.textTertiary))
                }
                if (shown.isEmpty()) {
                    BasicText(
                        text = if (status == ToolStatus.Running) "Waiting for output…" else "No output returned.",
                        style = ClaveTypography.type(Metrics.textXs).copy(color = t.textTertiary),
                    )
                }
                shown.forEach { ToolSection(it) }
            }
        }
    }
}

/** One question the agent asks; multi-select picks several options, the field takes free words. */
@Immutable
data class QuestionView(
    val id: String,
    val prompt: String,
    val options: List<String> = emptyList(),
    val multiSelect: Boolean = false,
    val header: String? = null,
)

/** An option id that refuses: shown in the neutral kind, away from the verb. */
private fun isDeny(id: String): Boolean = Regex("deny|decline|cancel|reject|abort", RegexOption.IGNORE_CASE).containsMatchIn(id)

/**
 * `.chat-prompt`: what the agent waits on, on the raised card. Refusals sit on the left in
 * the neutral kind; the first allowing option is the one verb, last, where the eye ends.
 * With questions, the answers go out on Send as question id → the free text, or else the
 * picked options joined by ", ".
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ApprovalCard(
    title: String,
    target: String?,
    options: List<Pair<String, String>>,
    onAnswer: (optionId: String, answers: Map<String, String>) -> Unit,
    modifier: Modifier = Modifier,
    detail: String? = null,
    questions: List<QuestionView>? = null,
    answered: String? = null,
) {
    val c = Clave.colors
    val t = c.theme
    val shape = RoundedCornerShape(Metrics.radiusXl)
    val picks = remember(questions) { mutableStateMapOf<String, Set<String>>() }
    val words = remember(questions) { mutableStateMapOf<String, String>() }
    Column(
        modifier = modifier
            .fillMaxWidth()
            .shadow(Clave.shadows.raised, shape)
            .clip(shape)
            .background(t.surfaceRaised)
            .border(Metrics.hairline, t.borderSubtle, shape)
            .padding(horizontal = Metrics.space(3.5f), vertical = Metrics.space(3)),
        verticalArrangement = Arrangement.spacedBy(Metrics.space(2)),
    ) {
        BasicText(
            title,
            style = ClaveTypography.type(Metrics.textControl, FontWeight.Medium, Metrics.proseLineHeight).copy(color = t.textPrimary),
        )
        if (!target.isNullOrBlank()) {
            BasicText(target, style = ClaveTypography.type(Metrics.textXs, lineHeight = Metrics.proseLineHeight).copy(color = t.textTertiary))
        }
        if (!detail.isNullOrBlank()) {
            BasicText(detail, style = ClaveTypography.type(Metrics.codeSize, lineHeight = Metrics.proseLineHeight).copy(color = t.textSecondary))
        }
        questions.orEmpty().forEach { q ->
            Column(verticalArrangement = Arrangement.spacedBy(Metrics.space(1.5f))) {
                if (q.header != null) {
                    BasicText(q.header, style = ClaveTypography.type(Metrics.textMeta).copy(color = t.textTertiary))
                }
                BasicText(q.prompt, style = ClaveTypography.type(Metrics.textControl, lineHeight = Metrics.proseLineHeight).copy(color = t.textPrimary))
                if (q.options.isNotEmpty()) {
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(Metrics.space(1.5f)),
                        verticalArrangement = Arrangement.spacedBy(Metrics.space(1.5f)),
                    ) {
                        q.options.forEach { option ->
                            val chosen = picks[q.id].orEmpty()
                            Chip(
                                label = option,
                                selected = option in chosen,
                                onClick = if (answered != null) null else {
                                    {
                                        picks[q.id] = when {
                                            option in chosen -> chosen - option
                                            q.multiSelect -> chosen + option
                                            else -> setOf(option)
                                        }
                                    }
                                },
                            )
                        }
                    }
                }
                ClaveTextField(
                    value = words[q.id].orEmpty(),
                    onValueChange = { words[q.id] = it },
                    placeholder = "Type your own answer",
                    singleLine = false,
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                    enabled = answered == null,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
        if (answered != null) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Metrics.space(1.5f))) {
                Icon(ClaveIcon.Check, null, tint = t.textTertiary, size = Metrics.chatGlyph)
                BasicText(answered, style = ClaveTypography.type(Metrics.codeSize).copy(color = t.textTertiary))
            }
            return@Column
        }
        val denies = options.filter { isDeny(it.first) }
        val allows = options.filterNot { isDeny(it.first) }
        val haptics = LocalHapticFeedback.current
        val answer = { id: String, answers: Map<String, String> ->
            haptics.performHapticFeedback(HapticFeedbackType.Confirm)
            onAnswer(id, answers)
        }
        if (!questions.isNullOrEmpty()) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(top = Metrics.space(1)),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(Metrics.controlGap),
            ) {
                denies.forEach { (id, label) ->
                    ClaveButton(label, onClick = { answer(id, emptyMap()) }, kind = ButtonKind.Secondary, modifier = Modifier.heightIn(min = ThumbHeight))
                }
                Spacer(Modifier.weight(1f))
                ClaveButton("Send", kind = ButtonKind.Primary, modifier = Modifier.heightIn(min = ThumbHeight), onClick = {
                    val answers = questions.associate { q ->
                        val typed = words[q.id].orEmpty().trim()
                        q.id to typed.ifEmpty { picks[q.id].orEmpty().joinToString(", ") }
                    }
                    answer("answer", answers)
                })
            }
            return@Column
        }
        // The docked card's order and its rule: refusals first, the provider's default last;
        // two short options side by side, anything longer stacked with its label whole.
        val ordered = denies + allows.drop(1).reversed() + allows.take(1)
        val primary = allows.firstOrNull()?.first
        @Composable
        fun Option(id: String, label: String, sized: Modifier) = OptionButton(
            label,
            onClick = { answer(id, emptyMap()) },
            kind = if (id == primary) ButtonKind.Primary else ButtonKind.Secondary,
            modifier = sized,
        )
        if (optionsShareARow(ordered.map { it.second })) {
            Row(
                Modifier.fillMaxWidth().padding(top = Metrics.space(1)),
                horizontalArrangement = Arrangement.spacedBy(Metrics.controlGap),
            ) {
                ordered.forEach { (id, label) -> Option(id, label, Modifier.weight(1f)) }
            }
        } else {
            Column(Modifier.fillMaxWidth().padding(top = Metrics.space(1)), verticalArrangement = Arrangement.spacedBy(Metrics.controlGap)) {
                ordered.forEach { (id, label) -> Option(id, label, Modifier.fillMaxWidth()) }
            }
        }
    }
}

/** The small bar above the composer while requests wait: always in the same place, one tap away. */
@Composable
fun PromptDock(count: Int, label: String, onOpen: () -> Unit, modifier: Modifier = Modifier) {
    if (count <= 0) return
    val t = Clave.colors.theme
    val shape = RoundedCornerShape(Metrics.radiusXl)
    Row(
        modifier = modifier
            .fillMaxWidth()
            .shadow(Clave.shadows.raised, shape)
            .clip(shape)
            .background(t.surfaceRaised)
            .border(Metrics.hairline, t.borderSubtle, shape)
            .clickable(role = Role.Button, onClick = onOpen)
            .heightIn(min = Metrics.controlHeight)
            .padding(horizontal = Metrics.space(3)),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Metrics.space(2)),
    ) {
        Icon(ClaveIcon.ShieldCheck, null, tint = t.textSecondary, size = Metrics.chatGlyph)
        BasicText(
            label,
            modifier = Modifier.weight(1f),
            style = ClaveTypography.type(Metrics.textControl).copy(color = t.textPrimary),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        if (count > 1) {
            BasicText("1 of $count waiting", style = ClaveTypography.type(Metrics.textXs).copy(color = t.textTertiary))
        }
        Icon(ClaveIcon.ChevronRight, null, tint = t.textTertiary, size = Metrics.chatGlyph)
    }
}

/**
 * The raised composer: attachments above the field, the field growing from one line to six,
 * the paper clip, and the round Send in the action ink that turns into Stop while the agent
 * works and nothing is typed (typing while it works still sends). A composer that is not
 * `enabled` (the session has ended) takes nothing and sends nothing; one whose send is
 * `sendBlocked` (a message's delivery is unknown) keeps its text editable and its Send
 * disabled until the person has chosen "Send again" or "Discard".
 *
 * While a message is `sending` the field stays a field: the next message can be drafted, and
 * only the round button waits, a spinner in the place of its arrow. Nothing appears above the
 * field for a send, so the composer never moves under the thumb. While files are `uploading`
 * each shows as a chip that spins and Send waits for them, saying so beside the chips.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun Composer(
    text: String,
    onTextChange: (String) -> Unit,
    onSend: () -> Unit,
    onStop: () -> Unit,
    onAttach: () -> Unit,
    modifier: Modifier = Modifier,
    working: Boolean = false,
    sending: Boolean = false,
    attachments: List<String> = emptyList(),
    /** Each chip's picture (a content URI), in order; null or missing draws the file glyph. */
    thumbnails: List<String?> = emptyList(),
    onRemoveAttachment: (Int) -> Unit = {},
    deliveryMark: String? = null,
    placeholder: String = "Write a message…",
    enabled: Boolean = true,
    sendBlocked: Boolean = false,
    /** How many picked files are still being read and uploaded. */
    uploading: Int = 0,
) {
    val t = Clave.colors.theme
    val shape = RoundedCornerShape(Metrics.radiusXxl)
    Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(Metrics.space(1.5f))) {
        if (deliveryMark != null) Notice(deliveryMark, kind = NoticeKind.Info)
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .shadow(Clave.shadows.raised, shape)
                .clip(shape)
                .background(t.surfaceRaised)
                .border(Metrics.hairline, t.borderSubtle, shape)
                .padding(Metrics.space(1.5f)),
            verticalArrangement = Arrangement.spacedBy(Metrics.space(1)),
        ) {
            if (attachments.isNotEmpty() || uploading > 0) {
                FlowRow(
                    modifier = Modifier.padding(horizontal = Metrics.space(1)),
                    horizontalArrangement = Arrangement.spacedBy(Metrics.space(1.5f)),
                    verticalArrangement = Arrangement.spacedBy(Metrics.space(1.5f)),
                    itemVerticalAlignment = Alignment.CenterVertically,
                ) {
                    attachments.forEachIndexed { index, label ->
                        val thumbnail = thumbnails.getOrNull(index)
                        if (thumbnail != null) {
                            ImageChip(label, thumbnail, onRemove = if (sending) null else { { onRemoveAttachment(index) } })
                        } else {
                            Chip(
                                label,
                                icon = ClaveIcon.Document,
                                onRemove = if (sending) null else { { onRemoveAttachment(index) } },
                            )
                        }
                    }
                    repeat(uploading) { UploadingChip() }
                    if (uploading > 0) {
                        BasicText(
                            "Send waits for the upload",
                            style = ClaveTypography.type(Metrics.textXs).copy(color = t.textTertiary),
                        )
                    }
                }
            }
            Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(Metrics.space(1))) {
                ClaveIconButton(
                    icon = ClaveIcon.PaperClip,
                    onClick = onAttach,
                    contentDescription = "Add files",
                    size = Metrics.controlSmHeight,
                    enabled = enabled && !sending,
                )
                val style = ClaveTypography.type(Metrics.textSm, lineHeight = Metrics.proseLineHeight).copy(color = t.textPrimary)
                // The field keeps its own caret; a text set from outside (a command picked under
                // "/", a draft restored) puts the caret at its end, where the next key belongs.
                // Only a change of the text handed in counts, never the echo of a key not yet back.
                var field by remember { mutableStateOf(TextFieldValue(text, TextRange(text.length))) }
                var handedIn by remember { mutableStateOf(text) }
                if (text != handedIn) {
                    handedIn = text
                    if (field.text != text) field = TextFieldValue(text, TextRange(text.length))
                }
                BasicTextField(
                    value = field,
                    onValueChange = {
                        field = it
                        if (it.text != text) onTextChange(it.text)
                    },
                    // Never switched off for a send: a field that goes disabled drops its focus
                    // and the keyboard with it, and the next message could not be drafted.
                    enabled = enabled,
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                    textStyle = style,
                    minLines = Metrics.composerMinLines,
                    maxLines = Metrics.composerMaxLines,
                    cursorBrush = SolidColor(t.accent),
                    modifier = Modifier
                        .weight(1f)
                        .heightIn(min = Metrics.controlSmHeight)
                        .semantics { contentDescription = "Message" },
                    decorationBox = { inner ->
                        Box(Modifier.padding(vertical = Metrics.space(1.5f)), contentAlignment = Alignment.CenterStart) {
                            if (text.isEmpty()) BasicText(placeholder, style = style.copy(color = t.textTertiary), maxLines = 1)
                            inner()
                        }
                    },
                )
                val canSend = enabled && (text.isNotBlank() || attachments.isNotEmpty()) && !sending && !sendBlocked && uploading == 0
                when {
                    sending -> RoundAction(ClaveIcon.ArrowUp, "Sending", enabled = false, onClick = {}, busy = true)
                    enabled && working && text.isBlank() -> RoundAction(ClaveIcon.Stop, "Interrupt", enabled = true, onClick = onStop)
                    else -> RoundAction(
                        ClaveIcon.ArrowUp,
                        "Send message",
                        enabled = canSend,
                        onClick = onSend,
                        waiting = "Waiting for the upload".takeIf { uploading > 0 },
                    )
                }
            }
        }
    }
}

/** A file being read and uploaded: where its chip will be, spinning until it is one. */
@Composable
private fun UploadingChip() {
    val t = Clave.colors.theme
    Row(
        Modifier
            .heightIn(min = Metrics.controlSmHeight)
            .clip(RoundedCornerShape(Metrics.controlSmRadius))
            .background(t.surface200)
            .padding(horizontal = Metrics.controlSmPadding)
            .semantics(mergeDescendants = true) {},
        horizontalArrangement = Arrangement.spacedBy(Metrics.controlGap),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        CircularProgressIndicator(Modifier.size(Metrics.controlSmIcon), color = t.textTertiary, strokeWidth = Metrics.focusRing)
        BasicText("Uploading…", style = ClaveTypography.type(Metrics.controlSmText).copy(color = t.textSecondary), maxLines = 1)
    }
}

/**
 * The composer's round verb: the action fill when it can act, surface-200 when it cannot. A
 * [busy] one is the send on its way: a spinner where the arrow was. [waiting] says why an
 * enabled-looking verb does not act yet. A tap that acts is felt.
 */
@Composable
private fun RoundAction(
    icon: ClaveIcon,
    description: String,
    enabled: Boolean,
    onClick: () -> Unit,
    busy: Boolean = false,
    waiting: String? = null,
) {
    val t = Clave.colors.theme
    val haptics = LocalHapticFeedback.current
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val fill = when {
        !enabled -> t.surface200
        pressed -> t.actionHover
        else -> t.action
    }
    Box(
        modifier = Modifier
            .size(Metrics.sendButton)
            .clip(CircleShape)
            .background(fill)
            .clickable(interactionSource = interaction, indication = null, enabled = enabled, role = Role.Button) {
                haptics.performHapticFeedback(HapticFeedbackType.Confirm)
                onClick()
            }
            .semantics {
                contentDescription = description
                if (waiting != null) stateDescription = waiting
            },
        contentAlignment = Alignment.Center,
    ) {
        if (busy) {
            CircularProgressIndicator(Modifier.size(Metrics.controlIcon), color = t.textSecondary, strokeWidth = Metrics.focusRing)
        } else {
            Icon(icon, null, tint = if (enabled) t.actionForeground else t.textTertiary, size = Metrics.chatGlyph)
        }
    }
}

/** The provider's mark: Claude keeps its colour, the others are drawn in ink, an unknown one is a dot. */
@Composable
fun ProviderMark(provider: String, modifier: Modifier = Modifier, size: Dp = Metrics.providerMark) {
    val c = Clave.colors
    val mark = when (provider) {
        "claude" -> ClaveIcon.LogoClaude
        "codex" -> ClaveIcon.LogoCodex
        "antigravity" -> ClaveIcon.LogoAntigravity
        "pi" -> ClaveIcon.LogoPi
        "opencode" -> ClaveIcon.LogoOpenCode
        else -> null
    }
    if (mark == null) {
        Box(modifier.size(size), contentAlignment = Alignment.Center) { StatusDot(c.theme.textPrimary) }
        return
    }
    Icon(
        mark,
        contentDescription = provider,
        modifier = modifier,
        tint = if (provider == "claude") c.shared.brandClaude else c.theme.textPrimary,
        size = size,
    )
}

/** An attached picture's chip: the picture itself, small and rounded, then its label and the way out. */
@Composable
fun ImageChip(label: String, model: String, onRemove: (() -> Unit)?, modifier: Modifier = Modifier) {
    val t = Clave.colors.theme
    val shape = RoundedCornerShape(Metrics.controlSmRadius)
    Row(
        modifier
            .heightIn(min = Metrics.controlHeight + Metrics.space(2))
            .clip(shape)
            .background(t.surface200)
            .padding(start = Metrics.space(1), end = if (onRemove != null) 0.dp else Metrics.controlSmPadding)
            .semantics { contentDescription = "Picture $label" },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Metrics.controlGap),
    ) {
        coil3.compose.AsyncImage(
            model = model,
            contentDescription = null,
            contentScale = androidx.compose.ui.layout.ContentScale.Crop,
            modifier = Modifier.size(Metrics.controlHeight).clip(RoundedCornerShape(Metrics.radiusMd)).background(t.surface100),
        )
        BasicText(
            label,
            modifier = Modifier.widthIn(max = 140.dp),
            style = ClaveTypography.type(Metrics.controlSmText).copy(color = t.textPrimary),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        if (onRemove != null) {
            ClaveIconButton(icon = ClaveIcon.XMark, onClick = onRemove, contentDescription = "Remove $label", size = Metrics.controlSmHeight)
        }
    }
}
