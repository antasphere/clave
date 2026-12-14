package com.clave.android.ui

import com.clave.core.chat.Conversation
import com.clave.core.chat.Entry
import com.clave.core.chat.FileLink
import com.clave.core.chat.describeToolHead
import com.clave.core.chat.fileExcerpt
import com.clave.core.chat.isMarkdownPath
import com.clave.core.chat.transcriptOf
import com.clave.core.contract.AgentState
import com.clave.core.contract.FileText
import com.clave.core.transport.messageOf
import com.clave.ui.screens.FileContent
import com.clave.ui.screens.SubagentScreenState
import com.clave.ui.theme.SessionStatus

/*
 * What the phone reads in depth (PRDCT-6332), mapped for its screens: a subagent's own
 * conversation, and a file of the machine a link named.
 */

/** The key a subagent's conversation is held under: the call that started it, else its task (the desktop's `SubAgent.id`). */
internal fun subagentKey(toolUseId: String?, taskId: String): String = toolUseId ?: taskId

/**
 * One subagent of [conversation], by [agentId]: what it was launched for (its card's words, else
 * its call's description), whether it still runs (its card is up or its call has no result yet,
 * while the conversation lives), how many tool calls it made, and its own transcript.
 */
fun subagentState(conversation: Conversation, agentId: String, machineName: String?, now: Long): SubagentScreenState {
    val log = conversation.subagents[agentId]
    val task = conversation.backgroundTasks.firstOrNull { subagentKey(it.toolUseId, it.id) == agentId }
    val call = conversation.entries.lastOrNull { it is Entry.Tool && it.id == agentId } as Entry.Tool?
    val alive = conversation.state != AgentState.Ended && conversation.exitCode == null
    val running = alive && (task != null || (call != null && !call.complete))
    val status = when {
        running -> SessionStatus.Working
        call?.failed == true -> SessionStatus.Error
        else -> SessionStatus.Finished
    }
    val title = task?.description?.takeIf { it.isNotBlank() }
        ?: call?.let { describeToolHead(it).target }?.takeIf { it.isNotBlank() }?.lineSequence()?.first()
        ?: "Subagent"
    val transcript = log?.let(::transcriptOf)
    return SubagentScreenState(
        title = title,
        status = status,
        statusWords = when (status) {
            SessionStatus.Working -> "Working"
            SessionStatus.Error -> "Failed"
            else -> "Finished"
        },
        machineName = machineName,
        blocks = transcript?.blocks.orEmpty(),
        keys = transcript?.keys.orEmpty(),
        steps = log?.entries?.count { it is Entry.Tool } ?: 0,
        now = now,
    )
}

/** A read of a file as the file screen shows it: its text cut to what a phone lays out, the
 *  sentence of a binary file, or why the read failed in the machine's words. */
fun fileContentOf(link: FileLink, read: Result<FileText>): FileContent = read.fold(
    onSuccess = { file ->
        if (file.binary) FileContent.Binary
        else FileContent.Text(fileExcerpt(file.content, serverCut = file.truncated), markdown = isMarkdownPath(link.path))
    },
    onFailure = { FileContent.Failed(messageOf(it).ifBlank { FILE_UNREADABLE }) },
)

/** The plain sentence of a read that failed without a word from the machine. */
const val FILE_UNREADABLE: String = "The file could not be read from this machine."

/** The full path of a file as the machine names it, for "Copy path". */
fun absolutePath(link: FileLink): String = if (link.path.startsWith("/")) link.path else "${link.root.trimEnd('/')}/${link.path}"

/** The folder a link inside [link] is read from: the file's own folder. */
fun folderOf(link: FileLink): String = absolutePath(link).substringBeforeLast('/').ifEmpty { "/" }
