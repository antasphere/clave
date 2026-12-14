package com.clave.ui.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import com.clave.core.chat.StatusCard
import com.clave.core.chat.occurrences
import com.clave.core.chat.statusNeedsYou
import com.clave.ui.components.SearchMarks
import com.clave.ui.components.marked
import com.clave.ui.markdown.MdBlock
import com.clave.ui.markdown.MdInline
import com.clave.ui.markdown.parseMarkdown
import com.clave.ui.theme.Clave
import com.clave.ui.theme.ClaveColors
import com.clave.ui.theme.ClaveTypography
import com.clave.ui.theme.Metrics

/*
 * The status card (PRDCT-5166), the desktop's StatusCard.tsx and status-card.css on a phone:
 * what the agent's answer ended on, under the answer, the width of the answer. The quiet head
 * says what the work is, one paragraph where it stands, the decisions as a short list, and the
 * foot the next step. It is the notice card's material (a breath of ground, the subtle edge) so
 * it reads as part of the history and never as a control: it answers nothing and offers no tap.
 * The accent goes once, on what the person must do; a status the person has since answered
 * ([past]) keeps every word, in muted ink.
 */

/** A field's prose as the card draws it: inline code, emphasis and strong; a link is its words. */
fun statusFieldText(text: String, colors: ClaveColors): AnnotatedString = buildAnnotatedString {
    val code = SpanStyle(fontFamily = ClaveTypography.mono, fontSize = Metrics.codeSize, background = colors.theme.surface100)
    fun append(items: List<MdInline>) {
        items.forEach { inline ->
            when (inline) {
                is MdInline.Text -> append(inline.text)
                is MdInline.Strong -> withStyle(SpanStyle(fontWeight = FontWeight.Medium)) { append(inline.children) }
                is MdInline.Emphasis -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { append(inline.children) }
                is MdInline.Strikethrough -> append(inline.children)
                is MdInline.Code -> withStyle(code) { append(inline.code) }
                is MdInline.Link -> if (inline.children.isEmpty()) append(inline.url) else append(inline.children)
                MdInline.SoftBreak, MdInline.HardBreak -> append(' ')
                is MdInline.Image -> append(inline.alt)
            }
        }
    }
    // A field is one line of prose: whatever blocks the parser reads it as, their words in a row.
    parseMarkdown(text).forEachIndexed { i, block ->
        if (i > 0) append(' ')
        when (block) {
            is MdBlock.Paragraph -> append(block.inlines)
            is MdBlock.Heading -> append(block.inlines)
            is MdBlock.CodeBlock -> append(block.code)
            is MdBlock.Html -> append(block.raw)
            else -> Unit
        }
    }
}

/** The texts the card draws as fields, in its order: what a search counts on it. */
fun statusFieldTexts(card: StatusCard, colors: ClaveColors): List<String> =
    listOfNotNull(card.doing, card.where).plus(card.decide).plus(listOfNotNull(card.next)).map { statusFieldText(it, colors).text }

/** The test tag of a status card. */
const val STATUS_CARD: String = "status-card"

/** The card under an answer: [past] once the person has answered it; [marks] the words a search found in its fields. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun StatusCardView(card: StatusCard, past: Boolean = false, modifier: Modifier = Modifier, marks: SearchMarks? = null) {
    val c = Clave.colors
    val t = c.theme
    val owed = statusNeedsYou(card)
    // The accent's one place: the next step when there is one, else the decisions; never on a status already answered.
    val accent = if (past || !owed) null else if (card.next != null) "next" else "decide"
    val shape = RoundedCornerShape(Metrics.radiusXl)
    val ink = if (past) t.textSecondary else t.textPrimary
    val label = ClaveTypography.type(Metrics.textXs, FontWeight.Medium)
    val body = ClaveTypography.type(Metrics.textSm, lineHeight = Metrics.proseLineHeight)
    // Each field's own marks, in the order the card draws them: the current match is counted across them all.
    val shownDoing = card.doing?.replaceFirstChar { it.uppercaseChar() }
    val fields = listOfNotNull(shownDoing, card.where) + card.decide + listOfNotNull(card.next)
    val fieldMarks = remember(fields, marks, c) {
        var m = marks
        fields.map { text ->
            val mine = m
            m = mine?.after(occurrences(statusFieldText(text, c).text, mine.needle))
            mine
        }
    }
    val whereAt = if (shownDoing != null) 1 else 0
    val decideAt = whereAt + if (card.where != null) 1 else 0
    val nextAt = decideAt + card.decide.size
    Column(
        modifier
            .fillMaxWidth()
            .clip(shape)
            .background(if (past) Color.Transparent else t.surface100.copy(alpha = t.surface100.alpha * 0.6f))
            .border(Metrics.hairline, t.borderSubtle, shape)
            .padding(horizontal = Metrics.space(3), vertical = Metrics.space(2.5f))
            .semantics { contentDescription = "Status" }
            .testTag(STATUS_CARD),
        verticalArrangement = Arrangement.spacedBy(Metrics.space(1.5f)),
    ) {
        // An agent writes "a few words", often with no capital: the head reads as a title whichever model wrote it.
        shownDoing?.let { Field(it, label.copy(color = t.textTertiary), fieldMarks[0]) }
        card.where?.let { Field(it, body.copy(color = ink), fieldMarks[whereAt]) }
        if (card.decide.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(Metrics.space(0.5f))) {
                BasicText("To decide", style = label.copy(color = if (accent == "decide") t.accent else t.textTertiary))
                card.decide.forEachIndexed { i, decision ->
                    Row(horizontalArrangement = Arrangement.spacedBy(Metrics.space(2))) {
                        BasicText("•", style = body.copy(color = t.textTertiary))
                        Field(decision, body.copy(color = ink), fieldMarks[decideAt + i], Modifier.weight(1f))
                    }
                }
            }
        }
        // The foot: set off from the status by a hairline, the label and the step on one line while they fit.
        val next = card.next
        if (next != null || !owed) Box(Modifier.fillMaxWidth().height(Metrics.hairline).background(t.borderSubtle))
        if (next != null) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(Metrics.space(2)), verticalArrangement = Arrangement.spacedBy(Metrics.space(0.5f))) {
                BasicText("Next", modifier = Modifier.padding(top = Metrics.space(0.5f)), style = label.copy(color = if (accent == "next") t.accent else t.textTertiary))
                Field(next, body.copy(color = ink), fieldMarks[nextAt])
            }
        } else if (!owed) {
            BasicText("Nothing needed from you", style = ClaveTypography.type(Metrics.textXs).copy(color = t.textTertiary))
        }
    }
}

/** One field of the card, its prose drawn inline with the words a search found in it. */
@Composable
private fun Field(text: String, style: TextStyle, marks: SearchMarks?, modifier: Modifier = Modifier) {
    val c = Clave.colors
    val annotated = remember(text, c, marks) { marked(statusFieldText(text, c), marks, c) }
    BasicText(annotated, modifier = modifier, style = style)
}
