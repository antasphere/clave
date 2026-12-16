package com.clave.android.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel as entryViewModel
import androidx.navigation.NavHostController
import com.clave.core.chat.FileLink
import com.clave.core.chat.emptyConversation
import com.clave.core.state.conversationKey
import com.clave.ui.screens.FileContent
import com.clave.ui.screens.FileScreen
import com.clave.ui.screens.FileScreenState
import com.clave.ui.screens.OpenFileSheet
import com.clave.ui.screens.SubagentScreen
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch

/*
 * The screens that read the work in depth (PRDCT-6332), each over a chat: a subagent's own
 * conversation and a file a link named. Both are read-only; neither sends anything to the
 * machine but the file's one read.
 */

/**
 * The file screen's read, kept with the screen's place in the back stack: read once when the
 * screen first asks, and kept as the screen is recomposed or comes back on screen.
 */
internal class FileHolder : ViewModel() {
    private val _content = MutableStateFlow<FileContent>(FileContent.Loading)
    val content: StateFlow<FileContent> = _content
    private var asked = false

    fun read(load: suspend () -> FileContent) {
        if (asked) return
        asked = true
        viewModelScope.launch { _content.value = load() }
    }
}

/** A link's file opens over the chat it was named in; a link inside a file reads from that file's folder. */
internal fun openFileRoute(nav: NavHostController, machineId: String, sessionId: String): (FileLink) -> Unit = { file ->
    nav.navigate(Routes.file(machineId, sessionId, file.root, file.path, file.shown, file.line))
}

/**
 * A file a link names, opened or asked about first (Valentin's decision of 14 December 2026): a
 * file inside the session's working folder opens on the tap; any other is held here until the
 * person answers the sheet that names it whole ([FileAskSheet]), and only Open reads it. A link
 * is words an agent wrote, and an agent can be led to name any file of the machine.
 */
@Stable
internal class FileOpener {
    var asking by mutableStateOf<FileLink?>(null)

    /** A tap on a file link: [open] at once when inside the working folder, else asked first. */
    fun tap(link: FileLink, open: (FileLink) -> Unit) {
        if (link.inside) open(link) else asking = link
    }
}

@Composable
internal fun rememberFileOpener(): FileOpener = remember { FileOpener() }

/** The question of [opener], when one is pending; Open opens it through [open], once. */
@Composable
internal fun FileAskSheet(opener: FileOpener, machineName: String?, open: (FileLink) -> Unit) {
    val link = opener.asking ?: return
    OpenFileSheet(link.absolute, machineName, onOpen = { open(link) }, onDismiss = { opener.asking = null })
}

@Composable
internal fun FileRoute(nav: NavHostController, viewModel: ClaveViewModel, machineId: String, sessionId: String, link: FileLink) {
    val context = LocalContext.current
    val store by viewModel.store.collectAsStateWithLifecycle()
    val holder: FileHolder = entryViewModel()
    val content by holder.content.collectAsStateWithLifecycle()
    val opener = rememberFileOpener()
    val machineName = store.machines.firstOrNull { it.id == machineId }?.name
    val open = openFileRoute(nav, machineId, sessionId)
    // A link inside this file is read from the file's folder, and judged against the session's.
    val cwd = store.sessions[machineId]?.firstOrNull { it.id == sessionId }?.cwd
    LaunchedEffect(holder) {
        holder.read { fileContentOf(link, viewModel.readFile(machineId, link.root, link.path)) }
    }
    FileScreen(
        state = FileScreenState(
            name = link.name,
            path = link.shown,
            machineName = machineName,
            content = content,
            line = link.line,
        ),
        onBack = { nav.popBackStack() },
        onCopyPath = { copyText(context, absolutePath(link), "Path", viewModel::showNotice, PATH_COPIED) },
        onLink = { url ->
            openLink(context, url, viewModel::showNotice, folder = folderOf(link), openFile = { opener.tap(it, open) }, cwd = cwd)
        },
    )
    FileAskSheet(opener, machineName, open)
}

@Composable
internal fun SubagentRoute(nav: NavHostController, viewModel: ClaveViewModel, machineId: String, sessionId: String, agentId: String) {
    val context = LocalContext.current
    val store by viewModel.store.collectAsStateWithLifecycle()
    val now = rememberNow(30_000)
    val conversation = store.conversations[conversationKey(machineId, sessionId)]?.conversation ?: emptyConversation
    val cwd = store.sessions[machineId]?.firstOrNull { it.id == sessionId }?.cwd
    val machineName = store.machines.firstOrNull { it.id == machineId }?.name
    val opener = rememberFileOpener()
    val open = openFileRoute(nav, machineId, sessionId)
    SubagentScreen(
        state = subagentState(conversation, agentId, machineName, now),
        onBack = { nav.popBackStack() },
        onLink = { url -> openLink(context, url, viewModel::showNotice, folder = cwd, openFile = { opener.tap(it, open) }) },
    )
    FileAskSheet(opener, machineName, open)
}
