package com.clave.ui.screens

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotDisplayed
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.clave.core.chat.Block
import com.clave.core.chat.Conversation
import com.clave.core.chat.Entry
import com.clave.core.chat.transcriptOf
import com.clave.ui.theme.Appearance
import com.clave.ui.theme.ClaveTheme
import com.clave.ui.theme.Reachability
import com.clave.ui.theme.SessionStatus
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The transcript while its data moves: a block arriving at the end, a page of the past put in
 * front, an answer growing under the reader. Each transcript here is taller than the screen,
 * since a short one fits whatever the list does.
 */
@RunWith(AndroidJUnit4::class)
class ChatScrollTest {
    @get:Rule
    val rule = createComposeRule()

    private val now = 1_800_000_000_000L

    /** The screen's state as the app maps it: the core's transcript of a conversation, its keys with it. */
    private fun state(entries: List<Entry>, first: Int = 0): ChatScreenState {
        val transcript = transcriptOf(Conversation(entries = entries, first = first))
        return state(transcript.blocks).copy(blockKeys = transcript.keys)
    }

    private fun state(blocks: List<Block>) = ChatScreenState(
        title = "Fix the parser",
        machineName = "Studio",
        provider = "claude",
        blocks = blocks,
        status = SessionStatus.Working,
        reachability = Reachability.Reachable,
        loaded = true,
        hasOlder = false,
        loadingOlder = false,
        error = null,
        ended = false,
        exitCode = null,
        working = false,
        composer = ChatComposerState(text = "", attachments = emptyList(), sending = false, deliveryMark = null),
        unknownSend = null,
        pendingRequests = 0,
        pendingLabel = null,
        expanded = emptySet(),
        now = now,
    )

    private var shown by mutableStateOf(state(emptyList<Block>()))
    private var olders = 0

    private fun show(first: ChatScreenState) {
        shown = first
        rule.setContent {
            ClaveTheme(Appearance.Dark) {
                ChatScreen(
                    state = shown,
                    onBack = {}, onRequests = {}, onLoadOlder = { olders++ }, onTextChange = {},
                    onSend = {}, onStop = {}, onPickPhotos = {}, onTakePhoto = {}, onPickDocuments = {},
                    onRemoveAttachment = {}, onAnswer = { _, _, _ -> }, onToggle = {},
                    onResend = {}, onDiscard = {}, onLink = {},
                )
            }
        }
    }

    private fun messages(range: IntRange): List<Entry> = range.map { Entry.User("Message $it", final = true, at = now + it) }

    private fun paragraphs(range: IntRange): String = range.joinToString("\n\n") { "Paragraph $it of the answer, long enough to fill its line." }

    private fun boundsOf(text: String): Rect = rule.onNodeWithText(text, useUnmergedTree = true).fetchSemanticsNode().boundsInRoot

    @Test
    fun aNewBlockIsFollowedWhenTheReaderIsAtTheEnd() {
        val entries = messages(0..39)
        show(state(entries))
        rule.onNodeWithText("Message 39", useUnmergedTree = true).assertIsDisplayed()
        shown = state(entries + Entry.Assistant("The answer arrives.", final = false, at = now + 100))
        rule.waitForIdle()
        rule.onNodeWithText("The answer arrives.", useUnmergedTree = true).assertIsDisplayed()
        rule.onNodeWithContentDescription("Jump to latest").assertDoesNotExist()
    }

    @Test
    fun aNewBlockLeavesAReaderWhoScrolledUpWhereTheyAre() {
        val entries = messages(0..39)
        show(state(entries))
        rule.onNodeWithTag("chat-transcript").performScrollToIndex(20)
        rule.waitForIdle()
        val before = boundsOf("Message 19")
        shown = state(entries + Entry.Assistant("The answer arrives.", final = false, at = now + 100))
        rule.waitForIdle()
        assertEquals(before, boundsOf("Message 19"))
        rule.onNodeWithContentDescription("Jump to latest").assertIsDisplayed()
    }

    @Test
    fun anOlderPageNeitherMovesTheViewNorLoadsTheNextOne() {
        val recent = messages(40..79)
        show(state(recent).copy(hasOlder = true))
        rule.onNodeWithTag("chat-transcript").performScrollToIndex(recent.size - 1)
        rule.waitForIdle()
        rule.onNodeWithText("Message 40", useUnmergedTree = true).assertIsDisplayed()
        rule.runOnIdle { assertEquals(1, olders) }
        // The store marks the page as loading, then puts it in front in one change.
        shown = shown.copy(loadingOlder = true)
        rule.waitForIdle()
        val before = boundsOf("Message 40")
        shown = state(messages(0..39) + recent, first = -40).copy(hasOlder = true)
        rule.waitForIdle()
        assertEquals(before, boundsOf("Message 40"))
        rule.runOnIdle { assertEquals(1, olders) }
    }

    /**
     * The reader went on up while the page was read and is looking at "Reading earlier
     * messages…", the list's last row, when the page arrives: the page takes that row's place
     * and no other page is asked for, since the reader is not at the oldest row any more.
     */
    @Test
    fun aPageThatArrivesUnderTheReadersEyesAsksForNoOtherOne() {
        val recent = messages(40..79)
        show(state(recent).copy(hasOlder = true))
        val transcript = rule.onNodeWithTag("chat-transcript")
        transcript.performScrollToIndex(recent.size - 1)
        rule.runOnIdle { assertEquals(1, olders) }
        shown = shown.copy(loadingOlder = true)
        rule.waitForIdle()
        transcript.performScrollToIndex(recent.size)
        rule.onNodeWithText("Reading earlier messages…", useUnmergedTree = true).assertIsDisplayed()
        rule.runOnIdle { assertEquals(1, olders) }
        shown = state(messages(0..39) + recent, first = -40).copy(hasOlder = true)
        rule.waitForIdle()
        rule.onNodeWithText("Reading earlier messages…", useUnmergedTree = true).assertDoesNotExist()
        rule.runOnIdle { assertEquals(1, olders) }
    }

    @Test
    fun insideALongNewestAnswerTheWayBackToTheLatestIsOffered() {
        val entries = messages(0..2) + Entry.Assistant(paragraphs(1..60), final = true, at = now + 100)
        show(state(entries))
        rule.onNodeWithContentDescription("Jump to latest").assertDoesNotExist()
        rule.onNodeWithTag("chat-transcript").performTouchInput { swipeDown(startY = centerY, endY = centerY + 700f) }
        rule.waitForIdle()
        rule.onNodeWithText("Paragraph 60 of the answer, long enough to fill its line.", useUnmergedTree = true).assertIsNotDisplayed()
        rule.onNodeWithContentDescription("Jump to latest").assertIsDisplayed()
    }

    @Test
    fun theTextBeingReadHoldsStillWhileAnAnswerStreams() {
        val entries = messages(0..2)
        show(state(entries + Entry.Assistant(paragraphs(1..40), final = false, at = now + 100)))
        rule.onNodeWithTag("chat-transcript").performTouchInput { swipeDown(startY = centerY, endY = centerY + 900f) }
        rule.waitForIdle()
        // Whatever paragraph ended up in the middle of the screen is the one being read.
        val read = (1..40).first { n ->
            val nodes = allBoundsOf("Paragraph $n of the answer, long enough to fill its line.")
            nodes.isNotEmpty() && nodes.first().top > 600f
        }
        val text = "Paragraph $read of the answer, long enough to fill its line."
        val before = boundsOf(text)
        shown = state(entries + Entry.Assistant(paragraphs(1..43), final = false, at = now + 100))
        rule.waitForIdle()
        assertEquals(before, boundsOf(text))
    }

    /** The on-screen bounds of every node drawing exactly [text]; none when it is not composed. */
    private fun allBoundsOf(text: String): List<Rect> =
        rule.onAllNodes(hasText(text), useUnmergedTree = true)
            .fetchSemanticsNodes(atLeastOneRootRequired = false)
            .map { it.boundsInRoot }
}
