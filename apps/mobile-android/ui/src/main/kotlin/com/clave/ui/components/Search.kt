package com.clave.ui.components

import android.content.Context
import android.content.ContextWrapper
import androidx.activity.OnBackPressedCallback
import androidx.activity.OnBackPressedDispatcherOwner
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.background
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.clave.core.chat.matchStarts
import com.clave.ui.theme.Clave
import com.clave.ui.theme.ClaveColors
import com.clave.ui.theme.ClaveIcon
import com.clave.ui.theme.ClaveTypography
import com.clave.ui.theme.Icon
import com.clave.ui.theme.Metrics

/*
 * Find in this conversation (PRDCT-6332), the pieces every screen shares: the marks on the
 * words a search found, the field that takes the header's place, and Back closing it first.
 */

/**
 * The words a search marks in one text: every occurrence of [needle] gets the soft mark, the
 * [current]-th (counted in this text, -1 for none) the strong one. A text made of several
 * pieces hands each piece its own [current] with [after].
 */
@Immutable
data class SearchMarks(val needle: String, val current: Int = -1) {
    /** The marks of the piece that follows one holding [count] occurrences. */
    fun after(count: Int): SearchMarks = copy(current = if (current < 0) -1 else current - count)
}

/** The ink of the current match's words, on the strong mark: the darkest surface, which reads on
 *  the amber at 10:1 in every theme (the desktop's surface-0 reads at 2:1 on it in the light ones). */
private val MATCH_INK = Color(0xFF0E0D0C)

/** [text] with [marks] laid on it; the same text when there is nothing to mark. Styles and
 *  annotations already on it (a link, inline code) stay where they are. */
fun marked(text: AnnotatedString, marks: SearchMarks?, colors: ClaveColors): AnnotatedString {
    if (marks == null || marks.needle.isEmpty()) return text
    val starts = matchStarts(text.text, marks.needle)
    if (starts.isEmpty()) return text
    val soft = SpanStyle(background = colors.shared.statusWaiting.copy(alpha = 0.3f))
    val strong = SpanStyle(background = colors.shared.statusWaiting, color = MATCH_INK)
    return AnnotatedString.Builder(text).apply {
        starts.forEachIndexed { i, start ->
            addStyle(if (i == marks.current) strong else soft, start, start + marks.needle.length)
        }
    }.toAnnotatedString()
}

/** A plain [text] with [marks] laid on it. */
fun marked(text: String, marks: SearchMarks?, colors: ClaveColors): AnnotatedString = marked(AnnotatedString(text), marks, colors)

/**
 * The header while a search is open, the desktop's pane search on a phone: the field ("Search
 * this session"), the count or a spinner beside the words, the older and newer matches, and the
 * close. The field takes the focus when it opens; the keyboard's search key goes to the next
 * older match, as Enter does on the desktop.
 */
@Composable
fun SearchBar(
    query: String,
    onQueryChange: (String) -> Unit,
    status: String,
    busy: Boolean,
    canOlder: Boolean,
    canNewer: Boolean,
    onOlder: () -> Unit,
    onNewer: () -> Unit,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val t = Clave.colors.theme
    val focus = remember { FocusRequester() }
    LaunchedEffect(Unit) { focus.requestFocus() }
    Row(
        modifier
            .fillMaxWidth()
            .background(t.surface0)
            .windowInsetsPadding(WindowInsets.statusBars)
            .heightIn(min = Metrics.paneHeaderHeight)
            .padding(horizontal = Metrics.space(2), vertical = Metrics.space(1))
            .testTag(SEARCH_BAR),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(Metrics.space(0.5f)),
    ) {
        ClaveTextField(
            value = query,
            onValueChange = onQueryChange,
            modifier = Modifier.weight(1f).focusRequester(focus).semantics { contentDescription = "Search this session" },
            placeholder = "Search this session",
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
            keyboardActions = KeyboardActions(onSearch = { if (canOlder) onOlder() }),
            leading = { Icon(ClaveIcon.MagnifyingGlass, contentDescription = null, tint = t.textTertiary, size = Metrics.controlSmIcon) },
            trailing = when {
                busy -> ({
                    CircularProgressIndicator(
                        modifier = Modifier.padding(end = Metrics.space(1)).size(Metrics.controlSmIcon).semantics { contentDescription = "Searching" },
                        color = t.accent,
                        strokeWidth = Metrics.focusRing,
                    )
                })
                status.isNotEmpty() -> ({
                    BasicText(
                        status,
                        modifier = Modifier.padding(end = Metrics.space(1)).semantics { liveRegion = LiveRegionMode.Polite }.testTag(SEARCH_COUNT),
                        style = ClaveTypography.type(Metrics.textXs).copy(color = t.textTertiary),
                        maxLines = 1,
                    )
                })
                else -> null
            },
        )
        ClaveIconButton(
            ClaveIcon.ChevronDown,
            onClick = onOlder,
            contentDescription = "Older match",
            enabled = canOlder,
            modifier = Modifier.rotate(180f),
        )
        ClaveIconButton(ClaveIcon.ChevronDown, onClick = onNewer, contentDescription = "Newer match", enabled = canNewer)
        ClaveIconButton(ClaveIcon.XMark, onClick = onClose, contentDescription = "Close search")
    }
}

/** The test tags of the search, for the tests that look for them. */
const val SEARCH_BAR: String = "search-bar"
const val SEARCH_COUNT: String = "search-count"

/** The activity's Back, from the composition's context. */
private fun Context.backOwner(): OnBackPressedDispatcherOwner? =
    generateSequence(this) { (it as? ContextWrapper)?.baseContext }.filterIsInstance<OnBackPressedDispatcherOwner>().firstOrNull()

/**
 * Back does [onBack] while [enabled], before anything under it (the navigation's own Back): a
 * search open over a chat closes first, the chat stays. The library's BackHandler is in
 * activity-compose, which this module does not depend on; this is the same callback, taken
 * from the activity's dispatcher and tied to the composition's lifecycle.
 */
@Composable
fun BackWhile(enabled: Boolean, onBack: () -> Unit) {
    val owner = LocalContext.current.backOwner() ?: return
    val lifecycle = LocalLifecycleOwner.current
    val current by rememberUpdatedState(onBack)
    val callback = remember {
        object : OnBackPressedCallback(enabled) {
            override fun handleOnBackPressed() = current()
        }
    }
    SideEffect { callback.isEnabled = enabled }
    DisposableEffect(owner, lifecycle) {
        owner.onBackPressedDispatcher.addCallback(lifecycle, callback)
        onDispose { callback.remove() }
    }
}
