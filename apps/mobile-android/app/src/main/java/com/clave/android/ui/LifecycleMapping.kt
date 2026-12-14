package com.clave.android.ui

import com.clave.core.chat.Conversation
import com.clave.core.chat.markerOf
import com.clave.core.chat.parseDelivery
import com.clave.core.chat.providerLabel
import com.clave.core.chat.waitingCountLine
import com.clave.core.contract.AccountOverride
import com.clave.core.contract.Attachment
import com.clave.core.contract.FileAttachment
import com.clave.core.contract.GroupAttachment
import com.clave.core.contract.LimitScope
import com.clave.core.contract.SessionAttachment
import com.clave.core.contract.UsageRead
import com.clave.core.state.LimitReport
import com.clave.core.state.MachineShell
import com.clave.core.state.ShellRead
import com.clave.core.state.StoreState
import com.clave.core.state.accountLimitsOf
import com.clave.core.state.conversationKey
import com.clave.core.state.valueOrNull
import com.clave.ui.screens.AccountChoice
import com.clave.ui.screens.AccountSwitchView
import com.clave.ui.screens.LimitNoticeView
import com.clave.ui.screens.SessionActionsHost
import com.clave.ui.screens.SessionBusy
import com.clave.ui.screens.WaitingRowView
import com.clave.ui.screens.WaitingStackView
import com.clave.ui.screens.backIn
import com.clave.ui.screens.canSwitchAccount
import com.clave.ui.screens.percentLeft
import com.clave.ui.screens.resetsIn

/*
 * A session's life from the phone (PRDCT-6331), from the store and the shell's reads to the
 * chat's and the lists' states, as pure functions like Mapping.kt's.
 */

/** What the phone says when a session came back without its conversation. */
const val STARTED_FRESH: String = "Started fresh: the conversation could not be resumed."

/** What the switch sheet says when the Mac does not offer its accounts to the phone. */
const val UPDATE_FOR_ACCOUNTS: String = "Update Clave on your Mac to switch accounts from here."

/** The account a pick names, in the restart's own shape: the Claude account or the Codex account. */
fun accountOverrideOf(provider: String, choice: AccountChoice): AccountOverride =
    if (provider == "codex") {
        AccountOverride(codexAccountId = choice.id, codexAccountLabel = choice.label)
    } else {
        AccountOverride(claudeProfileId = choice.id, claudeProfileLabel = choice.label)
    }

/** The account the phone knows [sessionId] runs on, by its id; null when it does not know. */
fun currentAccountOf(store: StoreState, machineId: String, sessionId: String): String? =
    store.accounts[machineId]?.get(sessionId)?.accountId

/** One account as the switch sheet lists it: what is left of its tightest cap, whether it is out, when it comes back. */
private fun choiceOf(id: String, label: String, read: UsageRead?, current: String?, now: Long): AccountChoice {
    val limits = accountLimitsOf(read)
    val tightest = limits?.tightest
    return AccountChoice(
        id = id,
        label = label,
        left = tightest?.let { percentLeft(it.usedPercentage) },
        exhausted = limits?.exhausted == true,
        resets = tightest?.let { resetsIn(it.resetsAt, now) },
        current = id == current,
    )
}

private fun <T> switchView(provider: String, read: ShellRead<List<T>>, current: String?, choices: (List<T>) -> List<AccountChoice>): AccountSwitchView =
    when (read) {
        is ShellRead.Loaded -> AccountSwitchView(provider, choices(read.value), currentKnown = current != null)
        is ShellRead.Unsupported -> AccountSwitchView(provider, null, note = UPDATE_FOR_ACCOUNTS)
        is ShellRead.Failed -> AccountSwitchView(provider, null, error = read.message)
        is ShellRead.Loading -> AccountSwitchView(provider, null)
    }

/**
 * The accounts a session of [provider] may move to, from the reads Accounts & limits shows: the
 * ones that can run an agent (a Claude account with a token the service has not refused, a
 * Codex account with a credential), each with what is left of it, the one the session runs on
 * ([current], when the phone knows it) marked. Null for a provider whose accounts cannot be
 * switched from the phone.
 */
fun accountSwitchState(shell: MachineShell?, provider: String, current: String?, now: Long): AccountSwitchView? {
    if (!canSwitchAccount(provider)) return null
    val s = shell ?: MachineShell()
    return if (provider == "codex") {
        val usage = s.codexUsage.valueOrNull()
        switchView(provider, s.codexAccounts, current) { list ->
            list.filter { it.hasCredential }.map { choiceOf(it.id, it.label, usage?.get(it.id), current, now) }
        }
    } else {
        val usage = s.claudeUsage.valueOrNull()
        switchView(provider, s.claudeAccounts, current) { list ->
            list.filter { it.hasToken && !it.tokenInvalid }.map { choiceOf(it.id, it.label, usage?.get(it.id), current, now) }
        }
    }
}

/**
 * The limit notice of a chat: who hit the limit (the account the phone knew the session on at
 * the report, else the session's account), the cap when the report named a family's, and when
 * it comes back; a switch offered only where the session's accounts can be switched.
 */
fun limitNotice(report: LimitReport?, provider: String, now: Long): LimitNoticeView? {
    if (report == null) return null
    val family = (report.scope as? LimitScope.Family)?.family
    val detail = listOfNotNull(family?.let { "$it limit" }, backIn(report.resetsAt, now)).joinToString(" · ")
    return LimitNoticeView(
        title = "${report.accountLabel ?: "This session's account"} hit its limit",
        detail = detail.ifEmpty { null },
        canSwitch = canSwitchAccount(provider),
    )
}

/** A file in a waiting message's words: its marker ("[File #1]") read as its name, the way its chip names it. */
private fun rowText(text: String, files: List<Attachment>): String = files.fold(text) { out, file ->
    val marker = markerOf(file) ?: return@fold out
    val name = when (file) {
        is FileAttachment -> file.name
        is SessionAttachment -> file.name
        is GroupAttachment -> file.name
    }
    out.replace(marker, name)
}

/**
 * The stack of messages waiting for the agent: the count line and when they go, then one row
 * each, in the order written: its first line, the whole of it, who sent it when another tab
 * did, and whether its take-back is on its way. Null when nothing waits.
 */
fun waitingStack(conversation: Conversation, takingBack: Set<String>, provider: String = ""): WaitingStackView? {
    if (conversation.waiting.isEmpty()) return null
    return WaitingStackView(
        countLine = waitingCountLine(conversation.waiting.size, conversation.takes, if (provider.isEmpty()) "The agent" else providerLabel(provider)),
        rows = conversation.waiting.map { m ->
            val delivery = parseDelivery(m.text)
            val files = m.attachments.orEmpty()
            val body = rowText(delivery?.body ?: m.text, files).trim()
            val filesLine = when (files.size) {
                0 -> ""
                1 -> rowText(markerOf(files[0]) ?: "", files).ifEmpty { "1 file" }
                else -> "${files.size} files"
            }
            val whole = body.ifEmpty { filesLine }
            WaitingRowView(
                id = m.id,
                gist = whole.lineSequence().firstOrNull { it.isNotBlank() }?.trim() ?: whole,
                whole = whole,
                from = delivery?.let { it.sender?.name ?: "Another agent" },
                takingBack = m.id in takingBack,
            )
        },
    )
}

/**
 * What a list's long press acts with on [machineId]: the acts under way, the accounts of
 * each provider (their usage from the shell's reads), the account each session runs on when
 * the phone knows it, and the acts.
 */
fun sessionActionsHost(
    store: StoreState,
    shell: MachineShell?,
    machineId: String,
    busy: Map<String, SessionBusy>,
    now: Long,
    onClose: (com.clave.core.contract.Session) -> Unit,
    onOpenAccounts: (com.clave.core.contract.Session) -> Unit,
    onSwitch: (com.clave.core.contract.Session, AccountChoice) -> Unit,
): SessionActionsHost {
    val prefix = conversationKey(machineId, "")
    return SessionActionsHost(
        machineName = store.machines.firstOrNull { it.id == machineId }?.name,
        busy = busy.filterKeys { it.startsWith(prefix) }.mapKeys { it.key.removePrefix(prefix) },
        accounts = listOf("claude", "codex").mapNotNull { p -> accountSwitchState(shell, p, null, now)?.let { p to it } }.toMap(),
        currentAccounts = store.accounts[machineId].orEmpty().mapNotNull { (id, a) -> a.accountId?.let { id to it } }.toMap(),
        onClose = onClose,
        onOpenAccounts = onOpenAccounts,
        onSwitch = onSwitch,
    )
}
