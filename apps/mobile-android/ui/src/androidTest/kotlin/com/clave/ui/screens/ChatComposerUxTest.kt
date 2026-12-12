package com.clave.ui.screens

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsNotFocused
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasProgressBarRangeInfo
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.clave.core.chat.Entry
import com.clave.core.chat.groupEntries
import com.clave.ui.chat.PROMPT_SETTLE_MILLIS
import com.clave.ui.chat.PromptView
import com.clave.ui.theme.Appearance
import com.clave.ui.theme.ClaveTheme
import com.clave.ui.theme.Reachability
import com.clave.ui.theme.SessionStatus
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The composer through a send: the field stays a field, the round button waits, nothing above
 * it moves; an upload is seen and Send says why it waits; what went wrong is said where the
 * thumb was, with the way out and the way to try again.
 */
@RunWith(AndroidJUnit4::class)
class ChatComposerUxTest {
    @get:Rule
    val rule = createComposeRule()

    private val now = 1_800_000_000_000L

    private fun state(text: String = "") = ChatScreenState(
        title = "Fix the parser",
        machineName = "Studio",
        provider = "claude",
        blocks = groupEntries(listOf(Entry.User("Fix the parser", final = true, at = now), Entry.Assistant("Done.", final = true, at = now))),
        status = SessionStatus.Idle,
        reachability = Reachability.Reachable,
        loaded = true,
        hasOlder = false,
        loadingOlder = false,
        error = null,
        ended = false,
        exitCode = null,
        working = false,
        composer = ChatComposerState(text = text, attachments = emptyList(), sending = false, deliveryMark = null),
        unknownSend = null,
        pendingRequests = 0,
        pendingLabel = null,
        expanded = emptySet(),
        now = now,
    )

    private var shown by mutableStateOf(state())
    private var sends = 0
    private var stops = 0
    private var resends = 0
    private var discards = 0
    private val buzzes = mutableListOf<HapticFeedbackType>()

    private val hand = object : HapticFeedback {
        override fun performHapticFeedback(hapticFeedbackType: HapticFeedbackType) {
            buzzes += hapticFeedbackType
        }
    }

    /** The screen over a host that does what the app's does on a send: the text leaves the field for the transcript. */
    private fun show(first: ChatScreenState, actions: ChatActions = ChatActions(), onAnswer: (String, String) -> Unit = { _, _ -> }) {
        shown = first
        rule.setContent {
            ClaveTheme(Appearance.Dark) {
                CompositionLocalProvider(LocalHapticFeedback provides hand) {
                    ChatScreen(
                        state = shown,
                        onBack = {}, onRequests = {}, onLoadOlder = {},
                        onTextChange = { shown = shown.copy(composer = shown.composer.copy(text = it)) },
                        onSend = {
                            sends++
                            shown = shown.copy(
                                composer = shown.composer.copy(text = "", sending = true),
                                pendingTurn = PendingTurnView(shown.composer.text),
                            )
                        },
                        onStop = { stops++ }, onPickPhotos = {}, onTakePhoto = {}, onPickDocuments = {},
                        onRemoveAttachment = {}, onAnswer = { id, option, _ -> onAnswer(id, option) }, onToggle = {},
                        onResend = { resends++ }, onDiscard = { discards++ }, onLink = {},
                        actions = actions,
                    )
                }
            }
        }
    }

    private val spinner = hasProgressBarRangeInfo(ProgressBarRangeInfo.Indeterminate)

    @Test
    fun aSendKeepsTheFieldAFieldPutsTheKeyboardAwayAndMovesNothing() {
        show(state())
        val field = rule.onNodeWithContentDescription("Message")
        field.performTextInput("Also bump the version")
        field.assertIsFocused()
        // Measured against the transcript above it, and at rest: the keyboard comes and goes under both.
        fun gap(): Float {
            fun now() = field.fetchSemanticsNode().boundsInRoot.top -
                rule.onNodeWithTag("chat-transcript").fetchSemanticsNode().boundsInRoot.bottom
            var read = now()
            rule.waitUntil("the composer at rest", 10_000) {
                Thread.sleep(300)
                rule.waitForIdle()
                val next = now()
                (next == read).also { read = next }
            }
            return read
        }
        val before = gap()
        rule.onNodeWithContentDescription("Send message").performClick()
        rule.waitForIdle()
        assertEquals(1, sends)
        // Still a field, for the next draft; its focus dropped on purpose, so the keyboard goes.
        field.assertIsEnabled()
        field.assertIsNotFocused()
        // The wait is in the round button, which takes no second tap.
        rule.onNodeWithContentDescription("Sending").assertIsNotEnabled()
        rule.onNode(spinner and hasAnyAncestor(hasContentDescription("Sending")), useUnmergedTree = true).assertExists()
        rule.onNodeWithContentDescription("Send message").assertDoesNotExist()
        // Nothing appeared above the field: it sits as close under the transcript as before.
        assertEquals(before, gap())
        // The message is in the transcript at once, said to be on its way.
        rule.onNodeWithText("Also bump the version", useUnmergedTree = true).assertIsDisplayed()
        rule.onNodeWithText("Sending…", useUnmergedTree = true).assertIsDisplayed()
        // The next message can be drafted while the first is out.
        field.performTextInput("And tag it")
        rule.runOnIdle { assertEquals("And tag it", shown.composer.text) }
        assertEquals(1, sends)
        assertEquals(listOf(HapticFeedbackType.Confirm), buzzes)
    }

    @Test
    fun anUploadShowsAsAChipThatSpinsAndSendSaysWhyItWaits() {
        show(state("Look at this").let { it.copy(composer = it.composer.copy(attachments = listOf("notes.txt"), uploading = 2)) })
        rule.onNodeWithText("notes.txt").assertIsDisplayed()
        assertEquals(2, rule.onAllNodes(hasTextExactly("Uploading…"), useUnmergedTree = true).fetchSemanticsNodes().size)
        rule.onNodeWithText("Send waits for the upload").assertIsDisplayed()
        val send = rule.onNodeWithContentDescription("Send message")
        send.assertIsNotEnabled()
        send.assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Waiting for the upload"))
        rule.runOnIdle { shown = shown.copy(composer = shown.composer.copy(attachments = listOf("notes.txt", "[Image #1] cat.png"), uploading = 0)) }
        rule.onNodeWithText("Send waits for the upload").assertDoesNotExist()
        rule.onNodeWithContentDescription("Send message").assertIsEnabled()
    }

    private fun hasTextExactly(text: String) = SemanticsMatcher("draws exactly \"$text\"") { node ->
        node.config.getOrNull(SemanticsProperties.Text)?.any { it.text == text } == true
    }

    @Test
    fun aFailedSendIsSaidAboveTheComposerWithRetryAndTheWayOut() {
        var dismissed = 0
        show(
            state("Also bump the version").copy(notice = ComposerNoticeView("The machine did not answer.", retry = true)),
            ChatActions(onDismissNotice = { dismissed++ }),
        )
        val notice = rule.onNodeWithTag("composer-notice")
        notice.assertIsDisplayed()
        rule.onNodeWithText("The machine did not answer.").assertIsDisplayed()
        // Directly above the composer: under the transcript, over the field.
        val field = rule.onNodeWithContentDescription("Message").fetchSemanticsNode().boundsInRoot
        val transcript = rule.onNodeWithTag("chat-transcript").fetchSemanticsNode().boundsInRoot
        val said = notice.fetchSemanticsNode().boundsInRoot
        assertTrue("under the transcript", said.top >= transcript.bottom)
        assertTrue("over the field", said.bottom <= field.top)
        rule.onNodeWithText("Retry").performClick()
        rule.runOnIdle { assertEquals(1, sends) }
        rule.onNodeWithContentDescription("Dismiss").performClick()
        rule.runOnIdle { assertEquals(1, dismissed) }
    }

    @Test
    fun anAttachmentsSentenceOffersNoRetry() {
        show(state().copy(notice = ComposerNoticeView("The file could not be attached. Try again.")))
        rule.onNodeWithText("The file could not be attached. Try again.").assertIsDisplayed()
        rule.onNodeWithText("Retry").assertDoesNotExist()
        rule.onNodeWithContentDescription("Dismiss").assertIsDisplayed()
    }

    @Test
    fun sendAgainAndDiscardAreTwoButtonsAThumbCannotConfuse() {
        show(state("Also bump the version").copy(unknownSend = UnknownSendView("Also bump the version")))
        val again = rule.onNodeWithText("Send again (may duplicate)")
        val discard = rule.onNodeWithText("Discard")
        again.assertHeightIsAtLeast(48.dp)
        discard.assertHeightIsAtLeast(48.dp)
        val a = again.fetchSemanticsNode().boundsInRoot
        val d = discard.fetchSemanticsNode().boundsInRoot
        assertTrue("Discard on the left, Send again on the right, apart", d.right < a.left)
        assertTrue("each takes its half", d.width > 300f && a.width > 300f)
        discard.performClick()
        again.performClick()
        rule.runOnIdle {
            assertEquals(1, discards)
            assertEquals(1, resends)
        }
        // While the choice is owed, the composer's own Send stays off.
        rule.onNodeWithContentDescription("Send message").assertIsNotEnabled()
    }

    @Test
    fun theCardHoldsTheMessageWithItsFilesWhileTheFieldHoldsWhatWasTypedSince() {
        show(state("and more").copy(unknownSend = UnknownSendView("Also bump the version", listOf("[Image #1] chart.png"))))
        rule.onNodeWithText("Delivery unknown").assertIsDisplayed()
        rule.onNodeWithText("Also bump the version").assertIsDisplayed()
        rule.onNodeWithText("[Image #1] chart.png").assertIsDisplayed()
        rule.onNodeWithContentDescription("Message").assert(SemanticsMatcher.expectValue(SemanticsProperties.EditableText, androidx.compose.ui.text.AnnotatedString("and more")))
        // The choice is the card's; the composer's own Send waits for it.
        rule.onNodeWithContentDescription("Send message").assertIsNotEnabled()
    }

    @Test
    fun stopAndAnAnswerAreFelt() {
        val answers = mutableListOf<Pair<String, String>>()
        show(
            state().copy(
                working = true,
                prompt = PromptView(id = "p1", title = "Run npm test?", options = listOf("deny" to "Deny", "allow" to "Allow")),
            ),
            onAnswer = { id, option -> answers += id to option },
        )
        rule.onNodeWithContentDescription("Interrupt").performClick()
        rule.runOnIdle {
            assertEquals(1, stops)
            assertEquals(listOf(HapticFeedbackType.Confirm), buzzes)
        }
        // A card just drawn ignores taps for a moment, and a tap it ignores is not felt.
        rule.onNodeWithText("Deny").performClick()
        rule.runOnIdle { assertEquals(1, buzzes.size) }
        Thread.sleep(PROMPT_SETTLE_MILLIS)
        rule.onNodeWithText("Deny").performClick()
        rule.runOnIdle {
            assertEquals(listOf("p1" to "deny"), answers)
            assertEquals(listOf(HapticFeedbackType.Confirm, HapticFeedbackType.Confirm), buzzes)
        }
    }

    @Test
    fun connectingIsALineAndNotReachableIsANoticeWithRetry() {
        var retries = 0
        show(state().copy(reachability = Reachability.Connecting), ChatActions(onRetryConnection = { retries++ }))
        rule.onNodeWithText("Connecting to Studio…", useUnmergedTree = true).assertIsDisplayed()
        rule.onNodeWithText("Retry").assertDoesNotExist()
        rule.runOnIdle { shown = shown.copy(reachability = Reachability.Unreachable) }
        rule.onNodeWithText("Connecting to Studio…", useUnmergedTree = true).assertDoesNotExist()
        rule.onNodeWithText("Not reachable: Studio is not answering.").assertIsDisplayed()
        rule.onNodeWithText("Retry").performClick()
        rule.runOnIdle { assertEquals(1, retries) }
        rule.runOnIdle { shown = shown.copy(reachability = Reachability.Reachable) }
        rule.onNodeWithText("Not reachable: Studio is not answering.").assertDoesNotExist()
    }

    @Test
    fun anEndedSessionOffersANewChatInItsWorkspaceAndNoDeadComposer() {
        var started = 0
        show(state().copy(ended = true, exitCode = 0, workspaceName = "clave"), ChatActions(onNewChat = { started++ }))
        rule.onNodeWithText("This session has ended (exit 0)", useUnmergedTree = true).assertIsDisplayed()
        rule.onNodeWithContentDescription("Message").assertDoesNotExist()
        rule.onNodeWithText("New chat in clave").performClick()
        rule.runOnIdle { assertEquals(1, started) }
    }

    @Test
    fun anEndedSessionKeepsADraftInSight() {
        show(state("Half a thought").copy(ended = true, exitCode = 0))
        rule.onNodeWithContentDescription("Message").assertIsNotEnabled()
        rule.onNodeWithText("New chat in", substring = true).assertDoesNotExist()
    }
}
