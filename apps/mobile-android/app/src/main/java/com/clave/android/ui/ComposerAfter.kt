package com.clave.android.ui

import com.clave.core.chat.DeliveryController
import com.clave.core.chat.DeliveryMark
import com.clave.core.chat.UnknownSend
import com.clave.core.chat.draftGivenBack
import com.clave.core.chat.returnedFiles
import com.clave.core.chat.returnedNotice
import com.clave.core.chat.returnedText
import com.clave.core.contract.Attachment
import com.clave.core.contract.ReturnedMessages
import com.clave.core.contract.ReturnedWhy
import com.clave.core.state.ARRIVED_NOTHING_DISCARDED
import com.clave.core.state.ARRIVED_NOTHING_SENT
import com.clave.core.state.BEING_COMPLETED
import com.clave.core.state.CHOICE_NOT_SAVED
import com.clave.core.state.STILL_SENDING

/**
 * What the composer shows after the person's choice on a send of unknown outcome, decided apart
 * from the screen so ComposerAfterTest holds each case. [clearsStored]: the stored draft, the
 * attachment draft and the mark go too (only a discard with no delivery ledger behind it; with one,
 * the ledger's own cleanup took out of the stores what the discarded message carried).
 */
internal data class ComposerAfter(
    val draft: String,
    val attachments: List<Attachment>,
    val error: String?,
    val clearsStored: Boolean,
)

/** The text and files of [unknown] as the composer held them when it was sent. */
internal fun sentText(unknown: UnknownSend): String = unknown.draftText ?: unknown.text
internal fun sentFiles(unknown: UnknownSend): List<Attachment> = unknown.attachments ?: emptyList()

/**
 * The composer once the conversation's unknown send has left the ledger under a Rejected mark of its
 * own: a later check found the machine had refused it, so it never arrived, and what it carried comes
 * back, its text ahead of what the field holds and its files ahead of the files there (neither twice).
 * Null when that is not what happened: the send still waits, or it left delivered or discarded.
 */
internal fun composerAfterRefusedLater(
    previous: UnknownSend?,
    now: UnknownSend?,
    mark: DeliveryMark?,
    draft: String,
    attachments: List<Attachment>,
): Pair<String, List<Attachment>>? {
    if (previous == null || now != null) return null
    if (mark?.kind != DeliveryMark.Kind.Rejected || mark.clientMessageId != previous.clientMessageId) return null
    return draftGivenBack(sentText(previous), draft) to (sentFiles(previous).filterNot { it in attachments } + attachments)
}

/**
 * The field and its files after "Send again" went for the message on the card. The field is the
 * person's own all along and stays so, with two exceptions. The message did not go and is on no
 * card ([givenBack]): it comes back ahead of the field. The message is delivered (sent now, or found
 * already arrived) while the field still holds its text, as a build before this one left it: that
 * copy goes, or one tap would send it again.
 */
internal fun composerAfterSendAgain(
    unknown: UnknownSend,
    delivered: Boolean,
    givenBack: Boolean,
    draft: String,
    attachments: List<Attachment>,
): Pair<String, List<Attachment>> = when {
    givenBack -> draftGivenBack(sentText(unknown), draft) to (sentFiles(unknown).filterNot { it in attachments } + attachments)
    delivered -> (if (draft == sentText(unknown)) "" else draft) to withoutSent(attachments, unknown)
    else -> draft to attachments
}

/** [attachments] without the records [unknown] sent: a file the person added since stays, the one
 *  delivered never sits beside it one tap from going again under a new id. */
private fun withoutSent(attachments: List<Attachment>, unknown: UnknownSend): List<Attachment> =
    sentFiles(unknown).let { sent -> attachments.filterNot { it in sent } }

/**
 * After a Discard, by what it did. Discarded: what the discarded message carried goes, the text
 * while the field still holds it and its files; an edit and a file added since are the person's
 * and stay, as the ledger's cleanup kept them in the stores. With no ledger behind it, everything
 * goes. Already delivered: the delivered text and files leave the composer (left there, one tap
 * would send them again under a new id) and it says so. Already rejected: the rejection's mark says
 * why, the draft stays. Being completed, in flight, the choice not saved: nothing changes and it
 * says why. Nothing to discard: nothing changes.
 */
internal fun composerAfterDiscard(
    result: DeliveryController.DiscardResult?,
    draft: String,
    attachments: List<Attachment>,
    unknown: UnknownSend,
): ComposerAfter = when (result) {
    DeliveryController.DiscardResult.Discarded -> ComposerAfter(
        draft = if (draft == sentText(unknown)) "" else draft,
        attachments = withoutSent(attachments, unknown),
        error = null,
        clearsStored = false,
    )
    null -> ComposerAfter("", emptyList(), null, clearsStored = true)
    DeliveryController.DiscardResult.AlreadyDelivered -> ComposerAfter(
        draft = if (draft == sentText(unknown)) "" else draft,
        attachments = withoutSent(attachments, unknown),
        error = ARRIVED_NOTHING_DISCARDED,
        clearsStored = false,
    )
    DeliveryController.DiscardResult.AlreadyRejected -> ComposerAfter(draft, attachments, null, clearsStored = false)
    DeliveryController.DiscardResult.BeingCompleted -> ComposerAfter(draft, attachments, BEING_COMPLETED, clearsStored = false)
    DeliveryController.DiscardResult.InFlight -> ComposerAfter(draft, attachments, STILL_SENDING, clearsStored = false)
    DeliveryController.DiscardResult.NothingToDiscard -> ComposerAfter(draft, attachments, null, clearsStored = false)
    DeliveryController.DiscardResult.NotSaved -> ComposerAfter(draft, attachments, CHOICE_NOT_SAVED, clearsStored = false)
    // A notice an older build left without its send: that mark alone went; whether the message
    // arrived is not known, so the draft and its files stay as they are.
    DeliveryController.DiscardResult.OrphanCleared -> ComposerAfter(draft, attachments, null, clearsStored = false)
}

/**
 * A notice of unknown delivery a build before this one left without its send
 * ([DeliveryController.orphan]), as the "Delivery unknown" card shows it: that mark's id, and the
 * draft kept as the text, since what went under that id is not known. Nothing of it is recorded,
 * and it carries no files, so nothing it stands for is ever taken out of the composer.
 */
internal fun orphanCard(machineId: String, sessionId: String, mark: DeliveryMark, storedDraft: String): UnknownSend =
    UnknownSend(machineId, sessionId, mark.clientMessageId, text = storedDraft, at = mark.at)

/** The sentence after a send: a Send again answered with the FIRST id as sent says that message had arrived and nothing more went. */
internal fun sentenceAfterSent(sentClientMessageId: String, unknownAtStart: String?): String? =
    if (sentClientMessageId == unknownAtStart) ARRIVED_NOTHING_SENT else null

/** What the composer holds after a send answered Sent. [clearsStoredFiles]: the stored attachment draft goes too. */
internal data class ComposerAfterSent(
    val draft: String,
    val attachments: List<Attachment>,
    val error: String?,
    val clearsStoredFiles: Boolean,
)

/**
 * After a send answered Sent. Its own write: what it sent leaves the field, the text while the field
 * still holds it and its files, the stored attachment draft with them. A Send again answered with
 * the FIRST id (it had arrived, nothing was sent now): only what that first message carried goes,
 * the text while the field still holds it and its files; an edit and a file added since were never
 * sent and stay, in the field and in the stores, which the first message's own end already settled.
 */
internal fun composerAfterSent(
    sentClientMessageId: String,
    unknownAtStart: UnknownSend?,
    text: String,
    files: List<Attachment>,
    draft: String,
    attachments: List<Attachment>,
): ComposerAfterSent {
    val error = sentenceAfterSent(sentClientMessageId, unknownAtStart?.clientMessageId)
    if (unknownAtStart != null && error != null) {
        return ComposerAfterSent(
            draft = if (draft == sentText(unknownAtStart)) "" else draft,
            attachments = withoutSent(attachments, unknownAtStart),
            error = error,
            clearsStoredFiles = false,
        )
    }
    return ComposerAfterSent(
        draft = if (draft == text) "" else draft,
        attachments = if (attachments == files) emptyList() else attachments,
        error = error,
        clearsStoredFiles = true,
    )
}

/**
 * When the conversation's unknown send has left the ledger without a mark (delivered: by the pass,
 * a completion that landed, or its own write), the composer's copy of it goes too, provided the
 * store's own draft went with it, the store's attachment draft holds none of the records sent (a
 * send refused or failed keeps them there, to be sent again) and the field still holds that text:
 * of the files, the records sent go and the ones added since stay. Null when nothing changes (an
 * edited text keeps everything).
 */
internal fun composerAfterDelivered(
    previous: UnknownSend?,
    now: UnknownSend?,
    mark: DeliveryMark?,
    storedDraft: String,
    storedFiles: List<Attachment>,
    draft: String,
    attachments: List<Attachment>,
): Pair<String, List<Attachment>>? {
    if (previous == null || now != null || mark != null) return null
    if (storedDraft.isNotEmpty() || draft != sentText(previous)) return null
    if (sentFiles(previous).any { it in storedFiles }) return null
    return "" to withoutSent(attachments, previous)
}

/**
 * The composer once the session handed messages back unsent (taken back, the turn stopped, the
 * session ended, the agent refused them): their words AHEAD of what the field holds, the way a
 * send that did not land comes back, their files ahead of the chips (none twice), and the
 * sentence saying why. A message this phone sent ([ownIds]: those its delivery ledger holds or
 * this chat sent) is its send's to give back, so it is left out here, and so is another tab's,
 * never the person's to edit. Null when nothing comes back to this field.
 */
internal fun composerAfterReturned(
    returned: ReturnedMessages,
    ownIds: Set<String>,
    draft: String,
    attachments: List<Attachment>,
    withdrawnHere: Set<String> = emptySet(),
): ComposerAfter? {
    val back = returned.messages.filter {
        (it.clientMessageId == null || it.clientMessageId !in ownIds) &&
            // Withdrawn elsewhere (the Mac), it went back to that composer: not this field's.
            (returned.why != ReturnedWhy.Withdrawn || it.id in withdrawnHere)
    }
    val text = returnedText(back)
    val files = returnedFiles(back)
    if (text.isEmpty() && files.isEmpty()) return null
    return ComposerAfter(
        draft = draftGivenBack(text, draft),
        attachments = files.filter { f -> attachments.none { it.id == f.id } } + attachments,
        error = returnedNotice(returned.why, back.size),
        clearsStored = false,
    )
}

/**
 * The field once the delivery ledger ended this phone's own waiting sends as handed back: each one's
 * words ahead of what the field holds and its files ahead of the chips, as its end put them in the
 * stores; [draftGivenBack] leaves a field that already opens with them as it is, so never twice.
 */
internal fun composerAfterOwnReturned(
    ended: List<UnknownSend>,
    draft: String,
    attachments: List<Attachment>,
): Pair<String, List<Attachment>> = ended.fold(draft to attachments) { (text, files), send ->
    draftGivenBack(sentText(send), text) to (sentFiles(send).filterNot { it in files } + files)
}
