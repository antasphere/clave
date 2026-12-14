package com.clave.ui.screens

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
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
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import com.clave.core.contract.Session
import com.clave.core.contract.Transport
import com.clave.ui.components.ButtonKind
import com.clave.ui.components.Chip
import com.clave.ui.components.ClaveButton
import com.clave.ui.components.ClaveIconButton
import com.clave.ui.components.ClaveTextField
import com.clave.ui.components.EmptyState
import com.clave.ui.components.ListRow
import com.clave.ui.components.Notice
import com.clave.ui.components.NoticeAction
import com.clave.ui.components.NoticeKind
import com.clave.ui.components.PaneHeader
import com.clave.ui.components.ScreenScaffold
import com.clave.ui.components.Segment
import com.clave.ui.components.Segmented
import com.clave.ui.components.StatusDot
import com.clave.ui.components.StatusWord
import com.clave.ui.theme.Clave
import com.clave.ui.theme.ClaveIcon
import com.clave.ui.theme.ClaveTypography
import com.clave.ui.theme.Icon
import com.clave.ui.theme.Metrics
import com.clave.ui.theme.Reachability
import com.clave.ui.theme.SessionStatus
import com.clave.ui.theme.groupColorOf

/**
 * A session and the state the phone shows for it, already mapped (the fatal error folded in).
 * [at] is its last activity; [waitingFor] is what it waits on in one line (the pending
 * request's own words) when the phone knows.
 */
@Immutable
data class SessionRow(
    val session: Session,
    val status: SessionStatus,
    val workspaceName: String? = null,
    val at: Long? = null,
    val waitingFor: String? = null,
)

/** One section of the list: a desktop group (its colour, folded or open) or the sessions in none. */
@Immutable
data class SessionSectionView(
    /** The phone's key for the fold: the group's id, or null for the last section. */
    val groupId: String?,
    val name: String,
    val color: String?,
    val collapsed: Boolean,
    val rows: List<SessionRow>,
)

/**
 * The sessions of one workspace, or of all of them ([workspaceId] null), sectioned the way
 * the desktop's sidebar groups them; [sections] null until the first answer. [groupsNote]
 * says why there are no groups when the Mac does not offer them yet. [now] dates the rows'
 * "5 min ago"; [refreshing] says a pull's reads are still out; [lastSeen] is when the phone
 * last heard a machine that does not answer now.
 */
@Immutable
data class SessionsScreenState(
    val machineName: String?,
    val workspaces: List<WorkspaceChoice>,
    val workspaceId: String?,
    val sections: List<SessionSectionView>?,
    val error: String?,
    val reachability: Reachability,
    val groupsNote: String? = null,
    val now: Long = 0,
    val refreshing: Boolean = false,
    val lastSeen: Long? = null,
) {
    val workspaceName: String? get() = workspaces.firstOrNull { it.id == workspaceId }?.name
}

/** Which sessions the list shows: all of them, the ones the person is needed in, or the ones at work. */
enum class SessionFilter(val label: String) { All("All"), NeedsYou("Needs you"), Working("Working") }

/** From this many sessions on, the list offers a search by title: a shorter list is read at a glance. */
const val SEARCH_FROM: Int = 12

/** The test tag of the search field, for the tests that type into it. */
const val SESSIONS_SEARCH_FIELD: String = "sessions-search-field"

/** A session's name: its title, or the folder it runs in when it has none. */
internal fun sessionTitle(session: Session): String = session.title.ifEmpty { basename(session.cwd) }

/** Whether the person is needed in a session: it waits, it stopped on an error, or a request of its own is pending. */
internal fun needsPerson(row: SessionRow): Boolean =
    row.status == SessionStatus.Waiting || row.status == SessionStatus.Error || row.waitingFor != null

internal fun passes(row: SessionRow, filter: SessionFilter): Boolean = when (filter) {
    SessionFilter.All -> true
    SessionFilter.NeedsYou -> needsPerson(row)
    SessionFilter.Working -> row.status == SessionStatus.Working
}

/**
 * The sections with no id twice: a section whose group id an earlier one carries is merged
 * into it, and a session listed already is dropped, so the list's keys (one per group, one
 * per session) are each used once whatever the caller handed in. The mapping already
 * answers such sections; the list must not crash the day it does not.
 */
internal fun withoutDuplicates(sections: List<SessionSectionView>): List<SessionSectionView> {
    val listed = HashSet<String>()
    val merged = LinkedHashMap<String?, SessionSectionView>()
    for (section in sections) {
        val rows = section.rows.filter { listed.add(it.session.id) }
        val held = merged[section.groupId]
        merged[section.groupId] = held?.copy(rows = held.rows + rows) ?: section.copy(rows = rows)
    }
    return merged.values.filter { it.rows.isNotEmpty() }
}

/** The list's key of a section's header: a group by its id, the sessions in none by a key no group id can spell. */
internal fun sectionKeyOf(section: SessionSectionView): String = section.groupId?.let { "group:$it" } ?: "ungrouped"

/**
 * The sections as [filter] and the search [query] leave them: a row stays when it passes the
 * filter and its title holds every word of the query, whatever the case; a section with no
 * row left is not shown. While either narrows the list, a folded group is opened, so what
 * was asked for is never hidden behind a fold.
 */
internal fun visibleSections(sections: List<SessionSectionView>, filter: SessionFilter, query: String): List<SessionSectionView> {
    val words = query.trim().lowercase().split(Regex("\\s+")).filter { it.isNotEmpty() }
    if (filter == SessionFilter.All && words.isEmpty()) return sections
    return sections.mapNotNull { section ->
        val rows = section.rows.filter { row ->
            val title = sessionTitle(row.session).lowercase()
            passes(row, filter) && words.all { it in title }
        }
        if (rows.isEmpty()) null else section.copy(rows = rows, collapsed = false)
    }
}

/**
 * A row's lines under the title. First what a waiting session waits for, when known. Then
 * what and where it is and when it was last active: the provider, the workspace in the list
 * of all workspaces, the folder when its name says more than the workspace's, "5 min ago".
 * [filteredTo] is the name of the workspace the list is filtered to, which no row repeats.
 * A terminal says what it is and that it stays on the Mac.
 */
internal fun sessionSubtitle(row: SessionRow, filteredTo: String?, now: Long): String {
    val s = row.session
    val folder = basename(s.cwd)
    val workspace = row.workspaceName.takeIf { filteredTo == null }
    val named = workspace ?: filteredTo
    val place = listOfNotNull(workspace, folder.takeIf { named == null || !it.equals(named, ignoreCase = true) })
    val where = if (s.transport == Transport.Events) {
        listOf(s.provider) + place + listOfNotNull(timeAgo(row.at, now).takeIf { now > 0 })
    } else {
        listOf("Terminal") + place + MAC_ONLY
    }
    return listOfNotNull(row.waitingFor?.takeIf { it.isNotBlank() }, where.joinToString(" · ")).joinToString("\n")
}

/** What the list says when the filter or the search left nothing. */
internal fun nothingMatches(filter: SessionFilter, query: String): String = when {
    query.isNotBlank() -> "No session titled \"${query.trim()}\""
    filter == SessionFilter.NeedsYou -> "No session needs you"
    filter == SessionFilter.Working -> "No session is working"
    else -> "No session"
}

/**
 * The sessions, grouped as on the desktop: a header per group with its colour, its name and
 * how many it holds, folding at a tap (the phone remembers each fold) and staying at the top
 * while its rows scroll under it, and the sessions in no group last. Above them: the
 * workspace chips, the filter (all, the ones that need the person, the ones at work, each
 * with its count), a search by title once the list is long, and the machine only when it
 * does not answer. A chat opens on the phone; a terminal is listed for what it is, dimmed,
 * and its tap is [onMacOnly]. "New chat" opens the quick composer over the list: the caller
 * holds whether it is open ([composing], [onComposing]) and closes it once its send has
 * created the session.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
fun SessionsScreen(
    state: SessionsScreenState,
    onOpen: (Session) -> Unit,
    onPickWorkspace: (String?) -> Unit,
    onToggleGroup: (String, Boolean) -> Unit,
    onRefresh: () -> Unit,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
    composer: QuickComposerState? = null,
    composerActions: QuickComposerActions? = null,
    composing: Boolean = false,
    onComposing: (Boolean) -> Unit = {},
    onRetry: () -> Unit = onRefresh,
    onMacOnly: (Session) -> Unit = {},
    sessionActions: SessionActionsHost? = null,
) {
    val c = Clave.colors
    var filter by rememberSaveable { mutableStateOf(SessionFilter.All) }
    // The session whose row was held, and which of its sheets is up.
    var held by remember { mutableStateOf<Session?>(null) }
    var heldSheet by remember { mutableStateOf<SessionSheet?>(null) }
    val onHold: ((Session) -> Unit)? = sessionActions?.let {
        { session ->
            held = session
            heldSheet = SessionSheet.Actions
        }
    }
    var query by rememberSaveable { mutableStateOf("") }
    ScreenScaffold(
        modifier = modifier,
        header = {
            PaneHeader(
                title = state.workspaceName ?: "All sessions",
                subtitle = state.machineName,
                onBack = onBack,
            )
        },
    ) { padding ->
        val all = withoutDuplicates(state.sections.orEmpty())
        val rows = all.flatMap { it.rows }
        val sections = visibleSections(all, filter, query)
        PullToRefreshBox(isRefreshing = state.refreshing, onRefresh = onRefresh, modifier = Modifier.fillMaxSize()) {
            LazyColumn(
                Modifier.fillMaxSize().padding(padding).testTag(SESSIONS_LIST),
                contentPadding = PaddingValues(top = Metrics.space(2), bottom = Metrics.space(20)),
            ) {
                if (state.workspaces.size > 1) {
                    item(key = "workspaces") {
                        Row(
                            Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = Metrics.gutter, vertical = Metrics.space(1)),
                            horizontalArrangement = Arrangement.spacedBy(Metrics.space(2)),
                        ) {
                            // A chip's label takes a weight: in a scrolling row it needs a bounded width to show at all.
                            val bounded = Modifier.widthIn(max = Metrics.space(50))
                            Chip("All workspaces", modifier = bounded, selected = state.workspaceId == null, onClick = { onPickWorkspace(null) })
                            state.workspaces.forEach { w ->
                                Chip(w.name, modifier = bounded, selected = state.workspaceId == w.id, onClick = { onPickWorkspace(w.id) })
                            }
                        }
                    }
                }
                if (rows.isNotEmpty()) {
                    item(key = "filter") {
                        Segmented(
                            segments = SessionFilter.entries.map { f -> Segment(f.label, rows.count { passes(it, f) }) },
                            selected = filter.ordinal,
                            onSelect = { filter = SessionFilter.entries[it] },
                            modifier = Modifier.padding(horizontal = Metrics.gutter, vertical = Metrics.space(1)),
                        )
                    }
                }
                if (rows.size >= SEARCH_FROM || query.isNotEmpty()) {
                    item(key = "search") {
                        ClaveTextField(
                            value = query,
                            onValueChange = { query = it },
                            placeholder = "Search by title",
                            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = Metrics.gutter, vertical = Metrics.space(1))
                                .testTag(SESSIONS_SEARCH_FIELD),
                            trailing = if (query.isEmpty()) null else ({
                                ClaveIconButton(ClaveIcon.XMark, onClick = { query = "" }, contentDescription = "Clear the search", size = Metrics.controlSmHeight)
                            }),
                            leading = { Icon(ClaveIcon.MagnifyingGlass, contentDescription = null, tint = c.theme.textTertiary) },
                        )
                    }
                }
                if (state.reachability != Reachability.Reachable) {
                    item(key = "machine") {
                        MachineNotice(
                            state.reachability, state.machineName, state.lastSeen, state.now, onRetry,
                            Modifier.padding(vertical = Metrics.space(1)),
                        )
                    }
                }
                // A machine that does not answer has said so above, with Retry: the list's own error would only repeat it.
                val answering = state.reachability == Reachability.Reachable || state.reachability == Reachability.Connecting
                if (state.error != null && answering) {
                    item(key = "error") {
                        Notice(
                            state.error,
                            kind = NoticeKind.Destructive,
                            action = NoticeAction("Retry", onRefresh),
                            modifier = Modifier.padding(horizontal = Metrics.gutter, vertical = Metrics.space(2)),
                        )
                    }
                }
                if (state.groupsNote != null) {
                    item(key = "groups-note") {
                        BasicText(
                            state.groupsNote,
                            modifier = Modifier.padding(horizontal = Metrics.gutter, vertical = Metrics.space(1)),
                            style = ClaveTypography.type(Metrics.textXs, lineHeight = Metrics.proseLineHeight).copy(color = c.theme.textTertiary),
                        )
                    }
                }
                when {
                    sections.isNotEmpty() -> sections.forEach { section ->
                        val sectionKey = sectionKeyOf(section)
                        stickyHeader(key = sectionKey) {
                            GroupHeader(section, onToggle = { g -> onToggleGroup(g, !section.collapsed) })
                        }
                        if (!section.collapsed) {
                            items(section.rows, key = { "session:${it.session.id}" }) { row ->
                                SessionListRow(row, state.workspaceName, state.now, onOpen, onMacOnly, onHold, sessionActions?.busy?.get(row.session.id))
                            }
                        }
                    }
                    rows.isNotEmpty() -> item(key = "nothing") {
                        EmptyState(
                            ClaveIcon.MagnifyingGlass,
                            nothingMatches(filter, query),
                            action = {
                                ClaveButton("Show all", onClick = {
                                    filter = SessionFilter.All
                                    query = ""
                                })
                            },
                        )
                    }
                    state.sections == null && state.error == null -> item(key = "loading") { if (answering) Loading() }
                    else -> item(key = "empty") {
                        EmptyState(
                            ClaveIcon.ChatBubbleLeftRight,
                            "No session in ${state.workspaceName ?: "any workspace"} yet",
                            text = "Start a chat from here.",
                            action = if (composer != null) ({ ClaveButton("New chat", onClick = { onComposing(true) }, kind = ButtonKind.Primary) }) else null,
                        )
                    }
                }
            }
        }
        if (composer != null) {
            Box(Modifier.fillMaxSize().padding(padding).navigationBarsPadding(), contentAlignment = Alignment.BottomEnd) {
                NewChatButton(onClick = { onComposing(true) }, modifier = Modifier.padding(Metrics.gutter))
            }
        }
    }
    if (sessionActions != null) {
        // The session as the list holds it now: its state and the act under way stay current under the sheet.
        val current = held?.let { h -> state.sections.orEmpty().flatMap { it.rows }.firstOrNull { it.session.id == h.id }?.session ?: h }
        ListSessionSheets(sessionActions, current, heldSheet) { next ->
            heldSheet = next
            if (next == null) held = null
        }
    }
    if (composing && composer != null && composerActions != null) {
        ModalBottomSheet(onDismissRequest = { onComposing(false) }, containerColor = c.theme.surfaceRaised) {
            QuickComposer(
                state = composer,
                onTextChange = composerActions.onTextChange,
                onSend = composerActions.onSend,
                onPickWorkspace = composerActions.onPickWorkspace,
                onPickProfile = composerActions.onPickProfile,
                onMoreOptions = {
                    onComposing(false)
                    composerActions.onMoreOptions()
                },
                modifier = Modifier.padding(horizontal = Metrics.gutter).padding(bottom = Metrics.space(4)).navigationBarsPadding(),
                autoFocus = true,
            )
        }
    }
}

/** The test tag of the session list, for the tests that scroll it. */
const val SESSIONS_LIST: String = "sessions-list"

/** What the quick composer does, handed down together by a screen that shows it in a sheet. */
@Immutable
data class QuickComposerActions(
    val onTextChange: (String) -> Unit,
    val onSend: () -> Unit,
    val onPickWorkspace: (String) -> Unit,
    val onPickProfile: (String) -> Unit,
    val onMoreOptions: () -> Unit,
)

@Composable
private fun GroupHeader(section: SessionSectionView, onToggle: (String) -> Unit) {
    val c = Clave.colors
    val t = c.theme
    val groupId = section.groupId
    val dot = groupColorOf(section.color) ?: t.textTertiary
    val fold = if (section.collapsed) "folded" else "open"
    Row(
        Modifier
            .fillMaxWidth()
            // Opaque: the header stays at the top of the list while its rows scroll under it.
            .background(t.surface0)
            .heightIn(min = Metrics.rowMinHeight)
            .then(if (groupId != null) Modifier.clickable(role = Role.Button) { onToggle(groupId) } else Modifier)
            .semantics(mergeDescendants = true) {
                heading()
                contentDescription = "${section.name}, ${section.rows.size}"
                if (groupId != null) stateDescription = fold
            }
            .padding(horizontal = Metrics.gutter, vertical = Metrics.space(2)),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Metrics.space(2)),
    ) {
        if (groupId != null) {
            Icon(
                ClaveIcon.ChevronDown,
                contentDescription = null,
                tint = t.textTertiary,
                size = Metrics.controlSmIcon,
                modifier = Modifier.rotate(if (section.collapsed) -90f else 0f),
            )
            Box(Modifier.size(Metrics.statusDot + Metrics.space(0.5f)).clip(CircleShape).background(dot))
        }
        BasicText(
            section.name,
            modifier = Modifier.weight(1f, fill = false),
            style = ClaveTypography.type(Metrics.textXs, FontWeight.Medium).copy(color = t.textSecondary),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        BasicText(
            section.rows.size.toString(),
            style = ClaveTypography.type(Metrics.textMeta).copy(color = t.textTertiary),
        )
    }
}

/**
 * A session's row: its state's dot, its title, its lines, then the state in words. A terminal
 * is dimmed and takes its tap only to say where it is used.
 */
@Composable
private fun SessionListRow(
    row: SessionRow,
    filteredTo: String?,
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
        subtitle = sessionSubtitle(row, filteredTo, now),
        modifier = if (chat) Modifier else Modifier.alpha(Metrics.dimmedAlpha),
        leading = {
            Box(Modifier.size(Metrics.controlIcon), contentAlignment = Alignment.Center) {
                StatusDot(row.status.color(c.shared), pulsing = row.status.pulses)
            }
        },
        trailing = {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Metrics.space(2))) {
                if (busy != null) SmallSpinner() else StatusWord(row.status)
                if (chat) Icon(ClaveIcon.ChevronRight, contentDescription = null, tint = c.theme.textTertiary)
            }
        },
        onClick = { if (chat) onOpen(s) else onMacOnly(s) },
        // A long press is the row's menu: close it, switch its account; a terminal's too.
        onLongClick = onHold?.let { hold -> { hold(s) } },
        longClickLabel = "Session actions",
    )
}

/** The "New chat" button over the list's corner: the action fill, a pill, the glyph and the word. */
@Composable
private fun NewChatButton(onClick: () -> Unit, modifier: Modifier = Modifier) {
    val t = Clave.colors.theme
    val shape = RoundedCornerShape(Metrics.radiusXxl)
    Row(
        modifier
            .clip(shape)
            .background(t.action)
            .clickable(role = Role.Button, onClick = onClick)
            .heightIn(min = Metrics.space(12))
            .padding(horizontal = Metrics.space(4)),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Metrics.space(2)),
    ) {
        Icon(ClaveIcon.PencilSquare, contentDescription = null, tint = t.actionForeground)
        BasicText("New chat", style = ClaveTypography.type(Metrics.controlText, FontWeight.Medium).copy(color = t.actionForeground))
    }
}
