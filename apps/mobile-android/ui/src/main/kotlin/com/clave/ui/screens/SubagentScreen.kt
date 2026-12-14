package com.clave.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import com.clave.core.chat.Block
import com.clave.core.chat.Entry
import com.clave.ui.chat.AnswerFoot
import com.clave.ui.chat.ChatHeader
import com.clave.ui.chat.StatusCardView
import com.clave.ui.chat.UserTurn
import com.clave.ui.chat.WorkingRow
import com.clave.ui.chat.WritingDot
import com.clave.ui.components.EmptyState
import com.clave.ui.components.ScreenScaffold
import com.clave.ui.markdown.MarkdownBlock
import com.clave.ui.theme.ClaveIcon
import com.clave.ui.theme.Metrics
import com.clave.ui.theme.SessionStatus

/*
 * A window onto a subagent (PRDCT-6332), the desktop's SubAgentPeek.tsx on a phone: what it was
 * asked, what it says and what it does, as it happens, drawn with the transcript's own pieces.
 * A view only: there is no composer, nothing in it answers anything, and the agent reports to
 * the conversation when it is done, not to this screen. It follows the agent's work while the
 * reader is at its end and leaves a reader who scrolled up where they are.
 */

/**
 * One subagent's conversation as the screen draws it: [title] what it was launched for,
 * [status] whether it still runs, [steps] how many tool calls it made, [blocks] its own
 * transcript grouped as the chat's is, keyed by [keys].
 */
@Immutable
data class SubagentScreenState(
    val title: String,
    val status: SessionStatus,
    val statusWords: String,
    val machineName: String?,
    val blocks: List<Block>,
    val keys: List<String> = emptyList(),
    val steps: Int = 0,
    val now: Long = 0,
)

/** The line under the title: its state, how many steps, the machine. */
internal fun subagentSubtitle(state: SubagentScreenState): String = listOfNotNull(
    state.statusWords,
    state.steps.takeIf { it > 0 }?.let { "$it step${if (it == 1) "" else "s"}" },
    state.machineName,
).joinToString(" · ")

/** The words of the empty screen, the desktop's own. */
const val SUBAGENT_EMPTY: String = "Nothing from it yet: its brief, its words and its tool runs appear here as they reach this phone."

@Composable
fun SubagentScreen(
    state: SubagentScreenState,
    onBack: () -> Unit,
    onLink: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    // The reader's open tool rows here are this screen's own: a run opened here is not one opened in the chat.
    var expanded by remember { mutableStateOf(emptySet<String>()) }
    val toggle: (String) -> Unit = { key -> expanded = if (key in expanded) expanded - key else expanded + key }
    ScreenScaffold(
        modifier = modifier.testTag(SUBAGENT_SCREEN),
        header = {
            ChatHeader(
                title = state.title,
                subtitle = subagentSubtitle(state),
                provider = "",
                onBack = onBack,
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                status = state.status,
            )
        },
    ) { padding ->
        // What a subagent may not be asked from here: a request is the conversation's, a message from another tab the conversation's too.
        val (blocks, keys) = remember(state.blocks, state.keys) {
            val all = transcriptKeys(state.blocks, state.keys)
            val kept = state.blocks.indices.filter { state.blocks[it].let { b -> b !is Entry.Permission && b !is Block.ApprovalGroup && b !is Block.DeliveryGroup } }
            kept.map { state.blocks[it] } to kept.map { all[it] }
        }
        Box(Modifier.fillMaxSize().padding(padding)) {
            if (blocks.isEmpty()) {
                EmptyState(ClaveIcon.CpuChip, "Subagent", text = SUBAGENT_EMPTY)
            } else {
                PeekTranscript(blocks, keys, state, expanded, toggle, onLink)
            }
        }
    }
}

/** The test tag of the subagent's screen. */
const val SUBAGENT_SCREEN: String = "subagent-screen"

@Composable
private fun PeekTranscript(
    blocks: List<Block>,
    keys: List<String>,
    state: SubagentScreenState,
    expanded: Set<String>,
    onToggle: (String) -> Unit,
    onLink: (String) -> Unit,
) {
    val cache = remember { ProseCache() }
    val running = state.status == SessionStatus.Working
    val rows = remember(blocks, keys, running) { transcriptRows(blocks, keys, cache.read(blocks), running) }
    val silent = running && !(blocks.lastOrNull().let { it is Entry.Assistant && !it.final })
    val newestFirst = remember(rows, silent) {
        buildList {
            if (silent) add(TranscriptRow.Working(null))
            addAll(rows.asReversed())
        }
    }
    val list = rememberLazyListState()
    val followWithin = with(LocalDensity.current) { FOLLOW_WITHIN.roundToPx() }
    // A reader at the end is taken to the new end; one who scrolled up stays where they are.
    val newest = newestFirst.firstOrNull()?.key
    val shown = remember { arrayOfNulls<String>(1) }
    SideEffect {
        if (shown[0] != newest) {
            val atEnd = list.firstVisibleItemIndex == 0 && list.firstVisibleItemScrollOffset <= followWithin
            if (shown[0] != null && atEnd) list.requestScrollToItem(0)
            shown[0] = newest
        }
    }
    LazyColumn(
        state = list,
        reverseLayout = true,
        modifier = Modifier.fillMaxSize().testTag("subagent-transcript"),
        contentPadding = PaddingValues(horizontal = Metrics.gutter, vertical = Metrics.space(3)),
        verticalArrangement = Arrangement.spacedBy(Metrics.space(3)),
    ) {
        items(newestFirst, key = { it.key }, contentType = { it::class }) { row ->
            when (row) {
                // Nothing here answers: a request never reaches this list, and the actions are none.
                is TranscriptRow.Whole -> TranscriptBlock(
                    row.block, row.key, expanded, onAnswer = { _, _, _ -> }, onToggle = onToggle, onLink = onLink, now = state.now,
                )
                is TranscriptRow.Prose -> MarkdownBlock(row.block, Modifier.fillMaxWidth(), onLink = onLink)
                is TranscriptRow.Card -> StatusCardView(row.card, past = row.past)
                is TranscriptRow.Foot ->
                    if (row.answer.final) AnswerFoot(row.answer.text, stamp(row.answer.at, state.now)) else WritingDot()
                is TranscriptRow.Pending -> UserTurn(row.turn.text)
                is TranscriptRow.Working -> WorkingRow(row.since)
            }
        }
    }
}
