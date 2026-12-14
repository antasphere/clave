package com.clave.ui.screens

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import com.clave.ui.components.ButtonKind
import com.clave.ui.components.ClaveButton
import com.clave.ui.components.Notice
import com.clave.ui.components.NoticeAction
import com.clave.ui.components.NoticeKind
import com.clave.ui.components.StatusDot
import com.clave.ui.components.StatusWord
import com.clave.ui.theme.Clave
import com.clave.ui.theme.ClaveTypography
import com.clave.ui.theme.Metrics
import com.clave.ui.theme.Reachability
import com.clave.ui.theme.SessionStatus

/**
 * The few pieces every screen repeats, so a list waiting for its first answer, the machine
 * that does not answer and the question before an act that cannot be undone read the same
 * on each.
 */

/** A list still waiting for its first answer: the spinner in the accent, centred. */
@Composable
internal fun Loading(modifier: Modifier = Modifier) {
    Box(
        modifier
            .fillMaxWidth()
            .padding(vertical = Metrics.space(8))
            .semantics { contentDescription = "Loading" },
        contentAlignment = Alignment.Center,
    ) {
        CircularProgressIndicator(color = Clave.colors.theme.accent)
    }
}

/** A spinner at a row's glyph size, for one item at work inside a list. */
@Composable
internal fun SmallSpinner(modifier: Modifier = Modifier) {
    CircularProgressIndicator(
        modifier = modifier.size(Metrics.controlSmIcon),
        color = Clave.colors.theme.accent,
        strokeWidth = Metrics.focusRing,
    )
}

/** "Machine" and whether it answers: apart from any session's state, never folded in. */
@Composable
internal fun MachineReachabilityRow(reachability: Reachability, modifier: Modifier = Modifier) {
    Row(
        modifier.padding(horizontal = Metrics.gutter, vertical = Metrics.space(2)),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Metrics.space(2)),
    ) {
        BasicText("Machine", style = ClaveTypography.type(Metrics.textXs).copy(color = Clave.colors.theme.textTertiary))
        StatusWord(reachability)
    }
}

/** What a terminal session's row says on the phone: it is listed for what it is, and it is used on the Mac. */
const val MAC_ONLY: String = "On the Mac only"

/** The sentence a tap on a terminal session's row gets, as a notice. */
const val MAC_ONLY_NOTICE: String = "This session is a terminal. Open it in Clave on the Mac."

/** A session's state at the end of its row: the dot in the state's hue, breathing while it works, then the word. */
@Composable
internal fun SessionStateWord(status: SessionStatus, modifier: Modifier = Modifier) {
    Row(
        modifier,
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Metrics.space(1.5f)),
    ) {
        StatusDot(status.color(Clave.colors.shared), pulsing = status.pulses)
        StatusWord(status)
    }
}

/** What the machine notice says of a machine that does not answer: its name, and when the phone last heard it. */
internal fun notAnswering(machineName: String?, lastSeen: Long?, now: Long): String =
    listOfNotNull("${machineName ?: "The machine"} is not answering.", lastSeenLine(lastSeen, now)).joinToString(" ")

/** What the machine notice says while the first connection is being made. */
internal fun connectingTo(machineName: String?): String = "Connecting to ${machineName ?: "the machine"}…"

/**
 * Whether the machine answers, said only when it does not. Reachable draws nothing. Connecting
 * is a quiet line with a spinner, its own words: nothing is wrong yet. Not reachable is a
 * notice with the machine's name, when the phone last heard it and Retry. A refused token
 * says what to do about it, since trying again cannot help.
 */
@Composable
internal fun MachineNotice(
    reachability: Reachability,
    machineName: String?,
    lastSeen: Long?,
    now: Long,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier,
) {
    when (reachability) {
        Reachability.Reachable -> Unit
        Reachability.Connecting -> Row(
            modifier.padding(horizontal = Metrics.gutter, vertical = Metrics.space(1)),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(Metrics.space(2)),
        ) {
            SmallSpinner()
            BasicText(
                connectingTo(machineName),
                style = ClaveTypography.type(Metrics.textXs).copy(color = Clave.colors.theme.textSecondary),
            )
        }
        Reachability.Unreachable -> Notice(
            notAnswering(machineName, lastSeen, now),
            kind = NoticeKind.Warning,
            action = NoticeAction("Retry", onRetry),
            modifier = modifier.padding(horizontal = Metrics.gutter),
        )
        Reachability.Refused -> Notice(
            "${machineName ?: "The machine"} refused this phone's token. Pair this phone with it again, from Machines.",
            kind = NoticeKind.Destructive,
            modifier = modifier.padding(horizontal = Metrics.gutter),
        )
    }
}

/**
 * The question before an act that cannot be undone from the phone: what it is, what follows
 * from it in a sentence, then the act itself by its own name and the way out. The act is the
 * destructive button, never the first thing under the thumb by accident: Cancel sits beside it.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ConfirmSheet(
    title: String,
    consequence: String,
    confirm: String,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
    /** The act's kind: destructive for what cannot be undone, primary for an act that only reads. */
    confirmKind: ButtonKind = ButtonKind.Destructive,
    /** The consequence can be selected and copied (a path the person decides on). */
    selectable: Boolean = false,
) {
    val t = Clave.colors.theme
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = t.surfaceRaised) {
        Column(
            Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = Metrics.gutter)
                .padding(top = Metrics.space(1), bottom = Metrics.space(4)),
            verticalArrangement = Arrangement.spacedBy(Metrics.space(3)),
        ) {
            BasicText(
                title,
                modifier = Modifier.semantics { heading() },
                style = ClaveTypography.type(Metrics.textBase, FontWeight.Medium).copy(color = t.textPrimary),
            )
            val words = @Composable {
                BasicText(
                    consequence,
                    style = ClaveTypography.type(Metrics.textSm, lineHeight = Metrics.proseLineHeight).copy(color = t.textSecondary),
                )
            }
            if (selectable) SelectionContainer { words() } else words()
            Row(
                Modifier.fillMaxWidth().padding(top = Metrics.space(1)),
                horizontalArrangement = Arrangement.spacedBy(Metrics.space(2), Alignment.End),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                ClaveButton("Cancel", onClick = onDismiss, kind = ButtonKind.Secondary)
                ClaveButton(
                    confirm,
                    onClick = {
                        onDismiss()
                        onConfirm()
                    },
                    kind = confirmKind,
                )
            }
        }
    }
}
