package com.clave.android.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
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

@Composable
internal fun FileRoute(nav: NavHostController, viewModel: ClaveViewModel, machineId: String, sessionId: String, link: FileLink) {
    val context = LocalContext.current
    val store by viewModel.store.collectAsStateWithLifecycle()
    val holder: FileHolder = entryViewModel()
    val content by holder.content.collectAsStateWithLifecycle()
    LaunchedEffect(holder) {
        holder.read { fileContentOf(link, viewModel.readFile(machineId, link.root, link.path)) }
    }
    FileScreen(
        state = FileScreenState(
            name = link.name,
            path = link.shown,
            machineName = store.machines.firstOrNull { it.id == machineId }?.name,
            content = content,
            line = link.line,
        ),
        onBack = { nav.popBackStack() },
        onCopyPath = { copyText(context, absolutePath(link), "Path", viewModel::showNotice, PATH_COPIED) },
        onLink = { url ->
            openLink(context, url, viewModel::showNotice, folder = folderOf(link), openFile = openFileRoute(nav, machineId, sessionId))
        },
    )
}

@Composable
internal fun SubagentRoute(nav: NavHostController, viewModel: ClaveViewModel, machineId: String, sessionId: String, agentId: String) {
    val context = LocalContext.current
    val store by viewModel.store.collectAsStateWithLifecycle()
    val now = rememberNow(30_000)
    val conversation = store.conversations[conversationKey(machineId, sessionId)]?.conversation ?: emptyConversation
    val cwd = store.sessions[machineId]?.firstOrNull { it.id == sessionId }?.cwd
    SubagentScreen(
        state = subagentState(conversation, agentId, store.machines.firstOrNull { it.id == machineId }?.name, now),
        onBack = { nav.popBackStack() },
        onLink = { url -> openLink(context, url, viewModel::showNotice, folder = cwd, openFile = openFileRoute(nav, machineId, sessionId)) },
    )
}
