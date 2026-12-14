package com.clave.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import com.clave.core.contract.AgentState
import com.clave.core.contract.Session
import com.clave.ui.components.ButtonKind
import com.clave.ui.components.ClaveButton
import com.clave.ui.components.ListRow
import com.clave.ui.components.Notice
import com.clave.ui.components.NoticeKind
import com.clave.ui.theme.Clave
import com.clave.ui.theme.ClaveIcon
import com.clave.ui.theme.ClaveTypography
import com.clave.ui.theme.Icon
import com.clave.ui.theme.Metrics

/*
 * A session's life from the phone (PRDCT-6331): the sheet of its actions (switch the account
 * it runs on, close it), the questions before what cannot be undone, the accounts it may move
 * to, the notice of a limit hit, and the stack of messages waiting for the agent. Stateless:
 * the states below and the callbacks; the sheet on screen is the only thing held here.
 */

/** The act under way on a session, said by a spinner where it was asked for. */
enum class SessionBusy { Closing, Resuming, Switching }

/** Whether a session's account can be switched from the phone: Claude's and Codex's, whose accounts the Mac lists. */
fun canSwitchAccount(provider: String): Boolean = provider == "claude" || provider == "codex"

/** Whether a switch would cut a turn under way: the agent is at work, or waits on the person mid-turn. */
fun turnUnderway(state: AgentState): Boolean = state == AgentState.Working || state == AgentState.Blocked

/**
 * The session the actions act on, as their sheets name it: its title, the machine it runs on,
 * whether its account can be switched, whether a switch would stop a running turn, and the act
 * already under way on it, if any.
 */
@Immutable
data class SessionTarget(
    val id: String,
    val title: String,
    val machineName: String?,
    val switchable: Boolean,
    val working: Boolean,
    val busy: SessionBusy? = null,
)

/**
 * One account a session may run on, as the switch sheet lists it: its label, what is left of its
 * tightest cap ("58% left"), whether a cap is out, when it comes back. [current] is the one the
 * session runs on now: marked, and not a choice.
 */
@Immutable
data class AccountChoice(
    val id: String,
    val label: String,
    val left: String? = null,
    val exhausted: Boolean = false,
    val resets: String? = null,
    val current: Boolean = false,
)

/**
 * The accounts of a session's provider: null [accounts] while the first read is out, [error] a
 * read that failed, [note] when the Mac does not offer them. [currentKnown] false: the phone does
 * not know which one the session runs on (the server's list does not say), so none is marked.
 */
@Immutable
data class AccountSwitchView(
    val provider: String,
    val accounts: List<AccountChoice>?,
    val error: String? = null,
    val note: String? = null,
    val currentKnown: Boolean = false,
)

/** Which of a session's sheets is up. */
sealed interface SessionSheet {
    data object Actions : SessionSheet
    data object ConfirmClose : SessionSheet

    /** The accounts; [fromLimit]: opened by the limit notice, so the switch sends the refused message again. */
    data class Accounts(val fromLimit: Boolean) : SessionSheet

    /** The question before a switch that stops a running turn. */
    data class ConfirmSwitch(val account: AccountChoice, val fromLimit: Boolean) : SessionSheet
}

/** The question before a close, in its three parts. */
internal fun closeTitle(title: String): String = "Close $title?"

internal fun closeConsequence(machineName: String?): String =
    "The agent stops on ${machineName ?: "the machine"} and its tab closes there too."

internal fun switchTitle(label: String): String = "Switch to $label?"

internal fun switchConsequence(label: String): String = "The running turn stops and the conversation continues on $label."

/** The words under an account in the switch sheet: what is left, or that it is out, then when it comes back. */
internal fun accountLine(choice: AccountChoice): String? =
    listOfNotNull(if (choice.exhausted) "Exhausted" else choice.left, choice.resets).joinToString(" · ").ifEmpty { null }

/**
 * The sheets of one session's actions, from the menu to the act: [sheet] is the one up (the
 * caller holds it, null for none) and [onSheet] moves between them. Close asks first, always;
 * a switch asks first only when it would stop a running turn. Every act goes once, from its own
 * button: dismissing a sheet, by Back or by a tap outside, does nothing.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SessionSheets(
    target: SessionTarget,
    sheet: SessionSheet?,
    onSheet: (SessionSheet?) -> Unit,
    accounts: AccountSwitchView?,
    onClose: () -> Unit,
    onOpenAccounts: () -> Unit,
    onSwitch: (account: AccountChoice, fromLimit: Boolean) -> Unit,
    /** Find in this conversation (PRDCT-6332); null offers no search. */
    onSearch: (() -> Unit)? = null,
) {
    when (sheet) {
        null -> Unit
        SessionSheet.Actions -> SessionActionsSheet(
            target,
            onDismiss = { onSheet(null) },
            onSearch = onSearch?.let { search -> {
                onSheet(null)
                search()
            } },
            onSwitchAccount = {
                onOpenAccounts()
                onSheet(SessionSheet.Accounts(fromLimit = false))
            },
            onClose = { onSheet(SessionSheet.ConfirmClose) },
        )
        SessionSheet.ConfirmClose -> ConfirmSheet(
            title = closeTitle(target.title),
            consequence = closeConsequence(target.machineName),
            confirm = "Close session",
            onConfirm = onClose,
            onDismiss = { onSheet(null) },
        )
        is SessionSheet.Accounts -> AccountSwitchSheet(
            accounts,
            onDismiss = { onSheet(null) },
            onPick = { choice ->
                if (target.working) {
                    onSheet(SessionSheet.ConfirmSwitch(choice, sheet.fromLimit))
                } else {
                    onSheet(null)
                    onSwitch(choice, sheet.fromLimit)
                }
            },
        )
        is SessionSheet.ConfirmSwitch -> ConfirmSheet(
            title = switchTitle(sheet.account.label),
            consequence = switchConsequence(sheet.account.label),
            confirm = "Switch account",
            onConfirm = { onSwitch(sheet.account, sheet.fromLimit) },
            onDismiss = { onSheet(null) },
        )
    }
}

/** A sheet's heading: what it is about, in the sheet's own words. */
@Composable
private fun SheetHeading(text: String, detail: String? = null) {
    val t = Clave.colors.theme
    Column(
        Modifier.fillMaxWidth().padding(horizontal = Metrics.gutter).padding(top = Metrics.space(1), bottom = Metrics.space(2)),
        verticalArrangement = Arrangement.spacedBy(Metrics.space(1)),
    ) {
        BasicText(
            text,
            modifier = Modifier.semantics { heading() },
            style = ClaveTypography.type(Metrics.textBase, FontWeight.Medium).copy(color = t.textPrimary),
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
        if (detail != null) {
            BasicText(detail, style = ClaveTypography.type(Metrics.textSm, lineHeight = Metrics.proseLineHeight).copy(color = t.textSecondary))
        }
    }
}

/** The session's menu: switch its account (Claude and Codex), close it; the act under way said by a spinner. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun SessionActionsSheet(
    target: SessionTarget,
    onDismiss: () -> Unit,
    onSwitchAccount: () -> Unit,
    onClose: () -> Unit,
    onSearch: (() -> Unit)? = null,
) {
    val t = Clave.colors.theme
    val c = Clave.colors
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = t.surfaceRaised) {
        Column(Modifier.fillMaxWidth().navigationBarsPadding().padding(bottom = Metrics.space(4)).testTag(SESSION_ACTIONS)) {
            SheetHeading(target.title, target.machineName)
            if (onSearch != null) {
                ListRow(
                    title = "Search",
                    leading = { Icon(ClaveIcon.MagnifyingGlass, contentDescription = null, tint = t.textSecondary) },
                    trailing = {},
                    onClick = onSearch,
                )
            }
            val idle = target.busy == null
            if (target.switchable) {
                ListRow(
                    title = "Switch account",
                    leading = { Icon(ClaveIcon.UserCircle, contentDescription = null, tint = t.textSecondary) },
                    trailing = { if (target.busy == SessionBusy.Switching) SmallSpinner() },
                    onClick = if (idle) onSwitchAccount else null,
                )
            }
            ListRow(
                title = "Close session",
                leading = { Icon(ClaveIcon.XMark, contentDescription = null, tint = c.shared.destructive) },
                trailing = { if (target.busy == SessionBusy.Closing) SmallSpinner() },
                onClick = if (idle) onClose else null,
            )
            ListRow(title = "Cancel", trailing = {}, onClick = onDismiss)
        }
    }
}

/**
 * The accounts a session may move to, from the phone's reads of the Mac's accounts and their
 * usage: each with what is left of it, the one the session runs on marked and not a choice.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AccountSwitchSheet(view: AccountSwitchView?, onDismiss: () -> Unit, onPick: (AccountChoice) -> Unit) {
    val t = Clave.colors.theme
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = t.surfaceRaised) {
        Column(Modifier.fillMaxWidth().navigationBarsPadding().padding(bottom = Metrics.space(4)).testTag(ACCOUNT_SWITCH)) {
            SheetHeading(
                "Switch account",
                if (view != null && view.accounts != null && !view.currentKnown) {
                    "The phone does not know which account this session runs on now."
                } else {
                    "The conversation continues on the account you pick."
                },
            )
            val accounts = view?.accounts
            when {
                view?.error != null -> Notice(view.error, kind = NoticeKind.Destructive, modifier = Modifier.padding(horizontal = Metrics.gutter))
                view?.note != null -> Notice(view.note, modifier = Modifier.padding(horizontal = Metrics.gutter))
                accounts == null -> Loading()
                accounts.none { !it.current } -> Notice(
                    "No other account is signed in on this machine.",
                    modifier = Modifier.padding(horizontal = Metrics.gutter),
                )
                else -> Unit
            }
            accounts.orEmpty().forEach { choice ->
                ListRow(
                    title = choice.label,
                    subtitle = accountLine(choice),
                    modifier = Modifier.semantics { if (choice.current) stateDescription = "Current" },
                    selected = choice.current,
                    trailing = {
                        if (choice.current) {
                            BasicText("Current", style = ClaveTypography.type(Metrics.textXs).copy(color = t.textTertiary))
                        }
                    },
                    onClick = if (choice.current) null else ({ onPick(choice) }),
                )
            }
            ListRow(title = "Cancel", trailing = {}, onClick = onDismiss)
        }
    }
}

/** The test tags of the sheets, for the tests that look for them. */
const val SESSION_ACTIONS: String = "session-actions"
const val ACCOUNT_SWITCH: String = "account-switch"

/**
 * The account a chat runs on hit its limit, and no turn has been served since: who, the cap, when
 * it comes back, and the way on. [title] is "<account> hit its limit"; [detail] the cap and the
 * return; [canSwitch] false offers no switch (the session's provider has no accounts to move to).
 */
@Immutable
data class LimitNoticeView(val title: String, val detail: String? = null, val canSwitch: Boolean = true)

/** The limit notice above the composer, the desktop's proposal in the phone's words. */
@Composable
internal fun LimitNotice(view: LimitNoticeView, busy: Boolean, onContinue: () -> Unit) {
    val c = Clave.colors
    val t = c.theme
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Metrics.radiusLg))
            .background(t.surface100)
            .semantics(mergeDescendants = false) { liveRegion = LiveRegionMode.Polite }
            .padding(horizontal = Metrics.space(3), vertical = Metrics.space(2.5f))
            .testTag(LIMIT_NOTICE),
        verticalArrangement = Arrangement.spacedBy(Metrics.space(1.5f)),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(Metrics.space(2)), verticalAlignment = Alignment.CenterVertically) {
            Icon(ClaveIcon.ExclamationTriangle, contentDescription = null, tint = c.shared.warning, size = Metrics.chatGlyph)
            BasicText(view.title, style = ClaveTypography.type(Metrics.textControl).copy(color = t.textPrimary))
        }
        if (view.detail != null) {
            BasicText(view.detail, style = ClaveTypography.type(Metrics.textXs, lineHeight = Metrics.proseLineHeight).copy(color = t.textSecondary))
        }
        if (view.canSwitch) {
            ClaveButton("Continue on another account", onClick = onContinue, kind = ButtonKind.Secondary, busy = busy)
        }
    }
}

const val LIMIT_NOTICE: String = "limit-notice"

/** One message waiting for the agent: its id, its first line, the whole of it, who sent it when another tab did. */
@Immutable
data class WaitingRowView(val id: String, val gist: String, val whole: String, val from: String? = null, val takingBack: Boolean = false)

/** The messages waiting for the agent, docked above the composer: the count line, then one row each. */
@Immutable
data class WaitingStackView(val countLine: String, val rows: List<WaitingRowView>)

/** Past this many rows the stack scrolls inside itself. */
const val WAITING_ROWS_SHOWN: Int = 4

const val WAITING_STACK: String = "waiting-stack"
const val WAITING_LIST: String = "waiting-list"

/**
 * The messages that wait for the agent (PRDCT-4566), docked directly above the composer, as the
 * desktop's `WaitingStack` draws them: the count line, then one row per message in the order
 * written, its first line and, on a tap, the whole of it; "Withdraw" on each, the desktop's word. Past
 * [WAITING_ROWS_SHOWN] rows the list scrolls inside, the count line staying in view, and the
 * stack never takes more than about a third of the screen. A row leaves as the agent takes its
 * message, which is then drawn in the transcript.
 */
@Composable
internal fun WaitingStack(view: WaitingStackView, onTakeBack: (String) -> Unit) {
    val t = Clave.colors.theme
    var open by remember { mutableStateOf<String?>(null) }
    val third = with(LocalDensity.current) { (LocalWindowInfo.current.containerSize.height / 3).toDp() }
    val fourRows = Metrics.rowMinHeight * WAITING_ROWS_SHOWN
    Column(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(Metrics.radiusLg))
            .background(t.surface100)
            .padding(vertical = Metrics.space(1.5f))
            .testTag(WAITING_STACK),
    ) {
        BasicText(
            view.countLine,
            modifier = Modifier.padding(horizontal = Metrics.space(3), vertical = Metrics.space(1)).semantics { heading() },
            style = ClaveTypography.type(Metrics.textXs).copy(color = t.textSecondary),
        )
        Column(
            Modifier
                .fillMaxWidth()
                .heightIn(max = minOf(third, fourRows))
                .verticalScroll(rememberScrollState())
                .testTag(WAITING_LIST),
        ) {
            view.rows.forEach { row ->
                val whole = open == row.id
                Row(
                    Modifier.fillMaxWidth().heightIn(min = Metrics.rowMinHeight).padding(start = Metrics.space(3)),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(Metrics.space(2)),
                ) {
                    Column(
                        Modifier
                            .weight(1f)
                            .clickable(role = Role.Button, onClickLabel = if (whole) "Fold" else "Read it whole") { open = if (whole) null else row.id }
                            .padding(vertical = Metrics.space(1.5f)),
                    ) {
                        if (row.from != null) {
                            BasicText(row.from, style = ClaveTypography.type(Metrics.textXs).copy(color = t.textTertiary), maxLines = 1)
                        }
                        BasicText(
                            if (whole) row.whole else row.gist,
                            style = ClaveTypography.type(Metrics.textControl, lineHeight = Metrics.proseLineHeight).copy(color = t.textPrimary),
                            maxLines = if (whole) Int.MAX_VALUE else 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                    ClaveButton(
                        "Withdraw",
                        onClick = { onTakeBack(row.id) },
                        kind = ButtonKind.Ghost,
                        busy = row.takingBack,
                    )
                }
            }
        }
    }
}

/** A session of a list as its sheets name it. */
fun Session.asTarget(machineName: String?, busy: SessionBusy? = null): SessionTarget = SessionTarget(
    id = id,
    title = sessionTitle(this),
    machineName = machineName,
    switchable = canSwitchAccount(provider),
    working = turnUnderway(state),
    busy = busy,
)

/**
 * What a list hands its rows' long press: the acts under way by session id, the accounts by
 * provider, the account each session runs on when the phone knows it, and the acts themselves.
 */
@Immutable
data class SessionActionsHost(
    val machineName: String?,
    val busy: Map<String, SessionBusy> = emptyMap(),
    val accounts: Map<String, AccountSwitchView> = emptyMap(),
    val currentAccounts: Map<String, String> = emptyMap(),
    val onClose: (Session) -> Unit = {},
    val onOpenAccounts: (Session) -> Unit = {},
    val onSwitch: (Session, AccountChoice) -> Unit = { _, _ -> },
) {
    /** The accounts [session] may move to, the one it runs on marked when known. */
    fun accountsFor(session: Session): AccountSwitchView? = accounts[session.provider]?.let { view ->
        val current = currentAccounts[session.id]
        view.copy(accounts = view.accounts?.map { it.copy(current = it.id == current) }, currentKnown = current != null)
    }
}

/** The long-press sheets of a list, over whichever session's row was held. */
@Composable
internal fun ListSessionSheets(host: SessionActionsHost, session: Session?, sheet: SessionSheet?, onSheet: (SessionSheet?) -> Unit) {
    if (session == null) return
    SessionSheets(
        target = session.asTarget(host.machineName, host.busy[session.id]),
        sheet = sheet,
        onSheet = onSheet,
        accounts = host.accountsFor(session),
        onClose = { host.onClose(session) },
        onOpenAccounts = { host.onOpenAccounts(session) },
        onSwitch = { account, _ -> host.onSwitch(session, account) },
    )
}
