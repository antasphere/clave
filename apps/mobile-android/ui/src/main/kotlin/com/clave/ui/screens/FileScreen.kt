package com.clave.ui.screens

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.style.TextAlign
import com.clave.core.chat.FileExcerpt
import com.clave.ui.components.ButtonKind
import com.clave.ui.components.ClaveButton
import com.clave.ui.components.Notice
import com.clave.ui.components.NoticeKind
import com.clave.ui.components.PaneHeader
import com.clave.ui.components.ScreenScaffold
import com.clave.ui.components.Segment
import com.clave.ui.components.Segmented
import com.clave.ui.markdown.Markdown
import com.clave.ui.theme.Clave
import com.clave.ui.theme.ClaveIcon
import com.clave.ui.theme.ClaveTypography
import com.clave.ui.theme.Metrics

/*
 * A file the agent named, read from the machine (PRDCT-6332): its name and its path, the text
 * in the mono face, scrolling sideways rather than wrapping code, selectable; a Markdown file
 * drawn as the chat draws an answer, with its source a tap away. Read-only: nothing here writes
 * to the machine. A file that is not text, a path the machine refuses or a read that fails says
 * so in the machine's words when it gave some, and offers the path to copy, as a link the phone
 * cannot open always did.
 */

/** What the screen has of the file. */
sealed interface FileContent {
    data object Loading : FileContent

    /** The text, cut to what a phone lays out ([FileExcerpt.cut]); [markdown] is drawn as Markdown first. */
    data class Text(val excerpt: FileExcerpt, val markdown: Boolean) : FileContent

    /** Not text: the machine found a NUL byte in it. */
    data object Binary : FileContent

    /** The read failed: the machine's sentence, or a plain one. */
    data class Failed(val message: String) : FileContent
}

/** A file on screen: its [name], its [path] as the chat named it, and the [line] it opens at. */
@Immutable
data class FileScreenState(
    val name: String,
    val path: String,
    val machineName: String?,
    val content: FileContent,
    val line: Int? = null,
)

/** The sentence of a file that is not text. */
const val FILE_BINARY: String = "This file is not text, so the phone cannot show it."

/** The words over a file cut to what the phone lays out. */
internal fun cutWords(excerpt: FileExcerpt): String = "Showing the first ${excerpt.lines} lines"

/** The test tags of the file screen. */
const val FILE_SCREEN: String = "file-screen"
const val FILE_TEXT: String = "file-text"

@Composable
fun FileScreen(
    state: FileScreenState,
    onBack: () -> Unit,
    onCopyPath: () -> Unit,
    onLink: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val content = state.content
    // A Markdown file opens drawn, unless the link named a line: a line is the source's.
    var source by rememberSaveable(state.path) { mutableStateOf(state.line != null) }
    ScreenScaffold(
        modifier = modifier.testTag(FILE_SCREEN),
        header = {
            PaneHeader(
                title = state.name,
                subtitle = listOfNotNull(state.path, state.machineName).joinToString(" · "),
                onBack = onBack,
            )
        },
    ) { padding ->
        Column(Modifier.fillMaxSize().padding(padding)) {
            when (content) {
                FileContent.Loading -> Loading()
                FileContent.Binary -> Refused(FILE_BINARY, onCopyPath)
                is FileContent.Failed -> Refused(content.message, onCopyPath)
                is FileContent.Text -> {
                    if (content.markdown) {
                        Segmented(
                            listOf(Segment("Rendered"), Segment("Source")),
                            selected = if (source) 1 else 0,
                            onSelect = { source = it == 1 },
                            modifier = Modifier.padding(horizontal = Metrics.gutter, vertical = Metrics.space(2)),
                        )
                    }
                    if (content.excerpt.cut) {
                        Notice(
                            cutWords(content.excerpt),
                            modifier = Modifier.padding(horizontal = Metrics.gutter).padding(bottom = Metrics.space(2)),
                        )
                    }
                    if (content.markdown && !source) {
                        Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(Metrics.gutter).testTag(FILE_TEXT)) {
                            // A file is the machine's: its images are named, never fetched, until the person taps one.
                            Markdown(content.excerpt.text, onLink = onLink, remoteImages = false)
                        }
                    } else {
                        SourceText(content.excerpt.text, state.line)
                    }
                }
            }
        }
    }
}

/** A file that cannot be shown: why, and its path to copy. */
@Composable
private fun Refused(message: String, onCopyPath: () -> Unit) {
    Column(
        Modifier.fillMaxWidth().padding(Metrics.gutter),
        verticalArrangement = Arrangement.spacedBy(Metrics.space(3)),
    ) {
        Notice(message, kind = NoticeKind.Warning)
        ClaveButton("Copy path", onClick = onCopyPath, kind = ButtonKind.Secondary, icon = ClaveIcon.ClipboardDocument)
    }
}

/**
 * The text as the machine holds it: line numbers in their own column, the lines in the mono face
 * never wrapped, the block scrolling both ways and selectable. A [line] the link named is
 * brought into view once and tinted.
 */
@Composable
private fun SourceText(text: String, line: Int?) {
    val t = Clave.colors.theme
    val vertical = rememberScrollState()
    var layout by remember { mutableStateOf<TextLayoutResult?>(null) }
    val count = remember(text) { text.count { it == '\n' } + 1 }
    val numbers = remember(count) { (1..count).joinToString("\n") }
    val style = ClaveTypography.mono(Metrics.codeSize)
    val target = line?.takeIf { it in 1..count }
    ScrollToLine(vertical, layout, target)
    val tint = Clave.colors.shared.statusWaiting.copy(alpha = 0.18f)
    Row(
        Modifier
            .fillMaxSize()
            .verticalScroll(vertical)
            .padding(vertical = Metrics.space(2)),
    ) {
        BasicText(
            numbers,
            modifier = Modifier.padding(start = Metrics.space(2), end = Metrics.space(2)).semantics { contentDescription = "Line numbers" },
            style = style.copy(color = t.textTertiary, textAlign = TextAlign.End),
            softWrap = false,
        )
        Box(Modifier.weight(1f).horizontalScroll(rememberScrollState()).testTag(FILE_TEXT)) {
            SelectionContainer {
                BasicText(
                    text,
                    modifier = Modifier
                        .padding(end = Metrics.gutter)
                        .drawBehind {
                            val l = layout ?: return@drawBehind
                            val at = target ?: return@drawBehind
                            if (at - 1 >= l.lineCount) return@drawBehind
                            val top = l.getLineTop(at - 1)
                            drawRect(tint, Offset(0f, top), Size(size.width, l.getLineBottom(at - 1) - top))
                        },
                    style = style.copy(color = t.textPrimary),
                    softWrap = false,
                    onTextLayout = { layout = it },
                )
            }
        }
    }
}

/** Brings [line] near the top of the screen once the text is laid out, once. */
@Composable
private fun ScrollToLine(scroll: ScrollState, layout: TextLayoutResult?, line: Int?) {
    var done by remember(line) { mutableStateOf(false) }
    LaunchedEffect(layout, line) {
        val l = layout ?: return@LaunchedEffect
        if (done || line == null || line - 1 >= l.lineCount) return@LaunchedEffect
        // A few lines of context above it.
        val above = (line - 4).coerceAtLeast(0)
        scroll.scrollTo(l.getLineTop(above).toInt())
        done = true
    }
}

/** The question before a file outside the session's working folder is read. */
fun openFileTitle(machineName: String?): String = "Open this file from ${machineName ?: "the machine"}?"

/**
 * The question before a file outside the session's working folder is read: which machine, and
 * the file's whole path, never cut and selectable, since the path is what the person decides on.
 * Only Open reads it; Cancel, Back and a tap outside read nothing.
 */
@Composable
fun OpenFileSheet(path: String, machineName: String?, onOpen: () -> Unit, onDismiss: () -> Unit) {
    ConfirmSheet(
        title = openFileTitle(machineName),
        consequence = path,
        confirm = "Open",
        onConfirm = onOpen,
        onDismiss = onDismiss,
        confirmKind = ButtonKind.Primary,
        selectable = true,
    )
}
