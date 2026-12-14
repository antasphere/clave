package com.clave.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import com.clave.core.contract.Session
import com.clave.core.contract.Transport
import com.clave.ui.chat.ProviderMark
import com.clave.ui.components.Badge
import com.clave.ui.components.ClaveIconButton
import com.clave.ui.components.EmptyState
import com.clave.ui.components.ListRow
import com.clave.ui.components.Notice
import com.clave.ui.components.NoticeAction
import com.clave.ui.components.NoticeKind
import com.clave.ui.components.PaneHeader
import com.clave.ui.components.Rule
import com.clave.ui.components.ScreenScaffold
import com.clave.ui.components.SectionLabel
import com.clave.ui.components.StatusDot
import com.clave.ui.components.StatusWord
import com.clave.ui.theme.Clave
import com.clave.ui.theme.ClaveIcon
import com.clave.ui.theme.ClaveTypography
import com.clave.ui.theme.Icon
import com.clave.ui.theme.Metrics
import com.clave.ui.theme.Reachability
import com.clave.ui.theme.SessionStatus

/** A paired machine the top bar can switch to. */
@Immutable
data class MachineChoice(val id: String, val name: String)

/**
 * One account in the Home strip: its tightest shared cap, when it comes back, and whether it
 * is out. [note] stands in for the numbers when there are none ("No usage read yet").
 */
@Immutable
data class LimitChip(
    val provider: String,
    val label: String,
    val usedPercentage: Double?,
    val resetsAt: Long?,
    val exhausted: Boolean,
    val note: String? = null,
)

/** A recent session, where it is: its workspace and the desktop group holding it; [at] is its last activity. */
@Immutable
data class RecentRow(
    val session: Session,
    val status: SessionStatus,
    val workspaceName: String?,
    val groupName: String?,
    val at: Long? = null,
)

/**
 * A session the person is needed in: it waits for an answer or stopped on an error. [line]
 * is what it waits for in one line (the pending request's own words, the error's) when the
 * phone knows; [at] is its last activity.
 */
@Immutable
data class NeedsYouRow(
    val session: Session,
    val status: SessionStatus,
    val line: String? = null,
    val workspaceName: String? = null,
    val at: Long? = null,
)

/**
 * The landing screen of a paired phone, in the order a person reads it: what needs them
 * ([needsYou], every such session of the machine, not only the recent ones), the limits of
 * the machine's accounts, the sessions most recently active, and the quick composer docked
 * at the bottom, under the thumb. [pendingRequests] counts the requests no session under
 * "Needs you" accounts for: they keep a line of their own, so nothing pending goes unsaid.
 * [limits] is null while the first read is out; [limitsNote] replaces the strip when the Mac
 * does not offer the limits yet. [recent] is null until the sessions are in. [refreshing]
 * says a pull's reads are still out; [lastSeen] is when the phone last heard a machine that
 * does not answer now.
 */
@Immutable
data class HomeScreenState(
    val machineName: String?,
    val machines: List<MachineChoice>,
    val currentMachineId: String?,
    val reachability: Reachability,
    val composer: QuickComposerState,
    val pendingRequests: Int,
    val limits: List<LimitChip>?,
    val limitsNote: String? = null,
    val recent: List<RecentRow>?,
    val recentError: String? = null,
    val now: Long,
    /** Focus the composer as the screen opens: a cold launch that lands here with nothing waiting, never a return. */
    val autoFocus: Boolean = false,
    val needsYou: List<NeedsYouRow> = emptyList(),
    val refreshing: Boolean = false,
    val lastSeen: Long? = null,
)

/** "3 requests waiting", "1 request waiting". */
internal fun requestsWaiting(n: Int): String = if (n == 1) "1 request waiting" else "$n requests waiting"

/** The line of the requests no listed session accounts for: "2 more requests waiting" under a list, else [requestsWaiting]. */
internal fun otherRequestsWaiting(n: Int, listed: Boolean): String = when {
    !listed -> requestsWaiting(n)
    n == 1 -> "1 more request waiting"
    else -> "$n more requests waiting"
}

/**
 * Where a recent session is and when it was last active, under its title: "clave · Auth ·
 * 5 min ago", "claude · just now". A terminal says first that it stays on the Mac.
 */
internal fun recentSubtitle(row: RecentRow, now: Long): String {
    val s = row.session
    val place = listOfNotNull(row.workspaceName, row.groupName).joinToString(" · ").ifEmpty { s.provider }
    return listOfNotNull(MAC_ONLY.takeIf { s.transport != Transport.Events }, place, timeAgo(row.at, now)).joinToString(" · ")
}

/** What a session under "Needs you" says under its title: what it waits for, else its state in words. */
internal fun needsYouLine(row: NeedsYouRow): String = row.line?.takeIf { it.isNotBlank() } ?: when (row.status) {
    SessionStatus.Error -> "Stopped on an error"
    else -> SessionStatus.Waiting.label
}

/** The words of one limit chip: "58% left · resets in 2 h 10", or "Exhausted · resets in 12 min". */
internal fun limitLine(chip: LimitChip, now: Long): String {
    if (chip.usedPercentage == null) return chip.note ?: "No usage read yet"
    val head = if (chip.exhausted) "Exhausted" else percentLeft(chip.usedPercentage)
    return listOfNotNull(head, resetsIn(chip.resetsAt, now)).joinToString(" · ")
}

/**
 * Home. [onRetry] connects again to a machine that does not answer; [onMacOnly] is the tap on
 * a terminal session's row, which the phone cannot open.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun HomeScreen(
    state: HomeScreenState,
    onTextChange: (String) -> Unit,
    onSend: () -> Unit,
    onPickWorkspace: (String) -> Unit,
    onPickProfile: (String) -> Unit,
    onMoreOptions: () -> Unit,
    onOpenSession: (Session) -> Unit,
    onAllSessions: () -> Unit,
    onRequests: () -> Unit,
    onLimits: () -> Unit,
    onSettings: () -> Unit,
    onSwitchMachine: (String) -> Unit,
    onRefresh: () -> Unit,
    modifier: Modifier = Modifier,
    onRetry: () -> Unit = onRefresh,
    onMacOnly: (Session) -> Unit = {},
    sessionActions: SessionActionsHost? = null,
) {
    val c = Clave.colors
    val t = c.theme
    var switching by rememberSaveable { mutableStateOf(false) }
    // The session whose row was held, and which of its sheets is up.
    var held by remember { mutableStateOf<Session?>(null) }
    var heldSheet by remember { mutableStateOf<SessionSheet?>(null) }
    val onHold: ((Session) -> Unit)? = sessionActions?.let {
        { session ->
            held = session
            heldSheet = SessionSheet.Actions
        }
    }
    val busy = sessionActions?.busy.orEmpty()
    ScreenScaffold(
        modifier = modifier,
        header = {
            PaneHeader(
                title = state.machineName ?: "Clave",
                subtitle = state.reachability.label,
                actions = {
                    if (state.machines.size > 1) {
                        ClaveIconButton(ClaveIcon.ComputerDesktop, onClick = { switching = true }, contentDescription = "Switch machine")
                    }
                    ClaveIconButton(ClaveIcon.Cog6Tooth, onClick = onSettings, contentDescription = "Settings")
                },
            )
        },
        bottom = {
            QuickComposer(
                state = state.composer,
                onTextChange = onTextChange,
                onSend = onSend,
                onPickWorkspace = onPickWorkspace,
                onPickProfile = onPickProfile,
                onMoreOptions = onMoreOptions,
                modifier = Modifier.padding(horizontal = Metrics.gutter).padding(top = Metrics.space(1), bottom = Metrics.space(2)),
                autoFocus = state.autoFocus,
            )
        },
    ) { padding ->
        PullToRefreshBox(isRefreshing = state.refreshing, onRefresh = onRefresh, modifier = Modifier.fillMaxSize()) {
            Column(
                Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(padding)
                    .padding(vertical = Metrics.space(3)),
                verticalArrangement = Arrangement.spacedBy(Metrics.space(2)),
            ) {
                MachineNotice(state.reachability, state.machineName, state.lastSeen, state.now, onRetry)
                NeedsYouSection(state, onOpenSession, onMacOnly, onRequests, onHold, busy)
                LimitsStrip(state, onLimits)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    SectionLabel("Recent", Modifier.weight(1f))
                    SectionLink("All sessions", onAllSessions)
                }
                val recent = state.recent
                // A machine that does not answer has said so above, with Retry: its lists' own errors would only repeat it.
                val answering = state.reachability == Reachability.Reachable || state.reachability == Reachability.Connecting
                when {
                    state.recentError != null && recent.isNullOrEmpty() -> if (answering) {
                        Notice(
                            state.recentError,
                            kind = NoticeKind.Destructive,
                            action = NoticeAction("Retry", onRefresh),
                            modifier = Modifier.padding(horizontal = Metrics.gutter),
                        )
                    }
                    recent == null -> if (answering) Loading()
                    recent.isEmpty() -> if (state.needsYou.isEmpty()) {
                        EmptyState(ClaveIcon.ChatBubbleLeftRight, "No session yet", text = "Type below to start one.")
                    } else {
                        Caption("Every session of ${state.machineName ?: "this machine"} is listed above.")
                    }
                    else -> Column {
                        recent.forEach { row -> RecentSessionRow(row, state.now, onOpenSession, onMacOnly, onHold, busy[row.session.id]) }
                    }
                }
            }
        }
    }
    if (sessionActions != null) {
        // The session as the list holds it now: its state and the act under way stay current under the sheet.
        val current = held?.let { h -> state.needsYou.firstOrNull { it.session.id == h.id }?.session ?: state.recent?.firstOrNull { it.session.id == h.id }?.session ?: h }
        ListSessionSheets(sessionActions, current, heldSheet) { next ->
            heldSheet = next
            if (next == null) held = null
        }
    }
    if (switching) {
        ChoiceSheet(title = "Machines", onDismiss = { switching = false }) {
            state.machines.forEach { m ->
                ListRow(
                    title = m.name,
                    leading = { Icon(ClaveIcon.ComputerDesktop, contentDescription = null, tint = t.textTertiary) },
                    trailing = { if (m.id == state.currentMachineId) Icon(ClaveIcon.Check, contentDescription = "Current", tint = t.accent) },
                    selected = m.id == state.currentMachineId,
                    onClick = {
                        switching = false
                        if (m.id != state.currentMachineId) onSwitchMachine(m.id)
                    },
                )
            }
        }
    }
}

/** A section's way to its own page, at the end of its label's row. */
@Composable
private fun SectionLink(label: String, onClick: () -> Unit) {
    BasicText(
        label,
        modifier = Modifier
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = Metrics.gutter, vertical = Metrics.space(2)),
        style = ClaveTypography.type(Metrics.textXs).copy(color = Clave.colors.theme.accent),
    )
}

/** A quiet line of a section, in the gutter. */
@Composable
private fun Caption(text: String) {
    BasicText(
        text,
        modifier = Modifier.padding(horizontal = Metrics.gutter),
        style = ClaveTypography.type(Metrics.textXs, lineHeight = Metrics.proseLineHeight).copy(color = Clave.colors.theme.textTertiary),
    )
}

/**
 * "Needs you": the sessions that wait for the person or stopped on an error, in one framed
 * list, each a tap from its chat; then the requests no listed session accounts for, as a
 * line of their own that opens the Requests page. Nothing is drawn when nothing waits.
 */
@Composable
private fun NeedsYouSection(
    state: HomeScreenState,
    onOpen: (Session) -> Unit,
    onMacOnly: (Session) -> Unit,
    onRequests: () -> Unit,
    onHold: ((Session) -> Unit)? = null,
    busy: Map<String, SessionBusy> = emptyMap(),
) {
    val t = Clave.colors.theme
    val rows = state.needsYou
    if (rows.isEmpty() && state.pendingRequests <= 0) return
    Column(verticalArrangement = Arrangement.spacedBy(Metrics.space(2))) {
        if (rows.isNotEmpty()) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                SectionLabel("Needs you")
                Badge("${rows.size}")
            }
            val shape = RoundedCornerShape(Metrics.radiusXl)
            Column(
                Modifier
                    .padding(horizontal = Metrics.gutter)
                    .fillMaxWidth()
                    .clip(shape)
                    .background(t.surface50)
                    .border(Metrics.hairline, t.border, shape),
            ) {
                rows.forEachIndexed { index, row ->
                    if (index > 0) Rule()
                    NeedsYouSessionRow(row, state.now, onOpen, onMacOnly, onHold, busy[row.session.id])
                }
            }
        }
        if (state.pendingRequests > 0) {
            RequestsBanner(
                otherRequestsWaiting(state.pendingRequests, listed = rows.isNotEmpty()),
                onRequests,
                Modifier.padding(horizontal = Metrics.gutter),
            )
        }
    }
}

@Composable
private fun NeedsYouSessionRow(
    row: NeedsYouRow,
    now: Long,
    onOpen: (Session) -> Unit,
    onMacOnly: (Session) -> Unit,
    onHold: ((Session) -> Unit)? = null,
    busy: SessionBusy? = null,
) {
    val c = Clave.colors
    val s = row.session
    val chat = s.transport == Transport.Events
    val line = needsYouLine(row)
    ListRow(
        title = sessionTitle(s),
        subtitle = if (chat) line else "$MAC_ONLY · $line",
        // The gutter is the frame's own inset here.
        modifier = Modifier.semantics { stateDescription = row.status.label },
        leading = {
            Box(Modifier.size(Metrics.controlIcon), contentAlignment = Alignment.Center) {
                StatusDot(row.status.color(c.shared))
            }
        },
        trailing = {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Metrics.space(2))) {
                if (busy != null) SmallSpinner() else timeAgo(row.at, now)?.let { StatusWord(it) }
                if (chat) Icon(ClaveIcon.ChevronRight, contentDescription = null, tint = c.theme.textTertiary)
            }
        },
        onClick = { if (chat) onOpen(s) else onMacOnly(s) },
        onLongClick = onHold?.let { hold -> { hold(s) } },
        longClickLabel = "Session actions",
    )
}

@Composable
private fun RequestsBanner(text: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val c = Clave.colors
    val t = c.theme
    Row(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Metrics.radiusLg))
            .background(t.surface100)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = Metrics.space(3), vertical = Metrics.space(2.5f)),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Metrics.space(2)),
    ) {
        Icon(ClaveIcon.Bell, contentDescription = null, tint = c.shared.statusWaiting, size = Metrics.chatGlyph)
        BasicText(
            text,
            modifier = Modifier.weight(1f),
            style = ClaveTypography.type(Metrics.textControl, FontWeight.Medium).copy(color = t.textPrimary),
        )
        Icon(ClaveIcon.ChevronRight, contentDescription = null, tint = t.textTertiary)
    }
}

@Composable
private fun LimitsStrip(state: HomeScreenState, onLimits: () -> Unit) {
    val note = state.limitsNote
    val limits = state.limits
    if (note == null && limits.isNullOrEmpty()) return
    Row(verticalAlignment = Alignment.CenterVertically) {
        SectionLabel("Limits", Modifier.weight(1f))
        SectionLink("Accounts", onLimits)
    }
    if (note != null) {
        Caption(note)
        return
    }
    Row(
        Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = Metrics.gutter),
        horizontalArrangement = Arrangement.spacedBy(Metrics.space(2)),
    ) {
        limits.orEmpty().forEach { chip -> LimitCard(chip, state.now, onLimits) }
    }
}

/**
 * One account's tightest cap. An account that is out says so in the primary ink, readable in
 * every theme, with the red on its border and on the triangle beside the words: red words at
 * this size fall under 4:1 on the light grounds. The line takes two lines when it must, so a
 * large font never cuts the reset time.
 */
@Composable
private fun LimitCard(chip: LimitChip, now: Long, onClick: () -> Unit) {
    val c = Clave.colors
    val t = c.theme
    val shape = RoundedCornerShape(Metrics.radiusLg)
    val line = limitLine(chip, now)
    Column(
        Modifier
            .widthIn(min = Metrics.space(36), max = Metrics.space(60))
            .clip(shape)
            .background(t.surface50)
            .border(Metrics.hairline, if (chip.exhausted) c.shared.destructive else t.border, shape)
            .clickable(role = Role.Button, onClick = onClick)
            .semantics(mergeDescendants = true) { contentDescription = "${chip.label}: $line" }
            .padding(horizontal = Metrics.space(3), vertical = Metrics.space(2)),
        verticalArrangement = Arrangement.spacedBy(Metrics.space(1)),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Metrics.space(1.5f))) {
            ProviderMark(chip.provider, size = Metrics.controlSmIcon)
            BasicText(
                chip.label,
                modifier = Modifier.weight(1f, fill = false),
                style = ClaveTypography.type(Metrics.textXs, FontWeight.Medium).copy(color = t.textPrimary),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (chip.exhausted) {
                Icon(ClaveIcon.ExclamationTriangle, contentDescription = null, tint = c.shared.destructive, size = Metrics.controlSmIcon)
            }
        }
        BasicText(
            line,
            style = ClaveTypography.type(Metrics.textXs, lineHeight = Metrics.proseLineHeight)
                .copy(color = if (chip.exhausted) t.textPrimary else t.textSecondary),
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/**
 * A recent session: the provider's mark, its title, where it is and when it was last active,
 * then its state. A terminal is listed for what it is, dimmed, and says it stays on the Mac.
 */
@Composable
private fun RecentSessionRow(
    row: RecentRow,
    now: Long,
    onOpen: (Session) -> Unit,
    onMacOnly: (Session) -> Unit,
    onHold: ((Session) -> Unit)? = null,
    busy: SessionBusy? = null,
) {
    val c = Clave.colors
    val s = row.session
    val chat = s.transport == Transport.Events
    ListRow(
        title = sessionTitle(s),
        subtitle = recentSubtitle(row, now),
        modifier = if (chat) Modifier else Modifier.alpha(Metrics.dimmedAlpha),
        leading = { ProviderMark(s.provider, size = Metrics.controlIcon) },
        trailing = {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Metrics.space(2))) {
                if (busy != null) SmallSpinner() else SessionStateWord(row.status)
                if (chat) Icon(ClaveIcon.ChevronRight, contentDescription = null, tint = c.theme.textTertiary)
            }
        },
        onClick = { if (chat) onOpen(s) else onMacOnly(s) },
        onLongClick = onHold?.let { hold -> { hold(s) } },
        longClickLabel = "Session actions",
    )
}
