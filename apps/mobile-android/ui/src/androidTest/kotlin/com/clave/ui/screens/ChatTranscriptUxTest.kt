package com.clave.ui.screens

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.clave.core.chat.Conversation
import com.clave.core.chat.Entry
import com.clave.core.chat.transcriptOf
import com.clave.core.contract.AgentQuestion
import com.clave.core.contract.IdLabel
import com.clave.core.contract.InputKind
import com.clave.core.contract.SessionEvent
import com.clave.ui.chat.FormDraft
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
 * What the transcript says beyond its blocks: the message on its way, the agent at work before
 * its first word, one stamp per exchange, a tool row without its kind said twice, a form that
 * is still filled in after its card left the screen, and options whose labels are read whole.
 */
@RunWith(AndroidJUnit4::class)
class ChatTranscriptUxTest {
    @get:Rule
    val rule = createComposeRule()

    private val now = 1_800_000_000_000L
    private val minute = 60_000L

    private fun state(entries: List<Entry>) = transcriptOf(Conversation(entries = entries)).let { transcript ->
        ChatScreenState(
            title = "Fix the parser",
            machineName = "Studio",
            provider = "claude",
            blocks = transcript.blocks,
            status = SessionStatus.Idle,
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
            blockKeys = transcript.keys,
        )
    }

    private var shown by mutableStateOf(state(emptyList()))
    private var forms by mutableStateOf(emptyMap<String, FormDraft>())
    private var requests = 0
    private val answers = mutableListOf<Pair<String, String>>()

    private fun show(first: ChatScreenState, keepForms: Boolean = true) {
        shown = first
        rule.setContent {
            ClaveTheme(Appearance.Dark) {
                ChatScreen(
                    state = shown.copy(forms = forms),
                    onBack = {}, onRequests = { requests++ }, onLoadOlder = {},
                    onTextChange = { shown = shown.copy(composer = shown.composer.copy(text = it)) },
                    onSend = { shown = shown.copy(composer = shown.composer.copy(text = "")) },
                    onStop = {}, onPickPhotos = {}, onTakePhoto = {}, onPickDocuments = {},
                    onRemoveAttachment = {}, onAnswer = { id, option, _ -> answers += id to option }, onToggle = {},
                    onResend = {}, onDiscard = {}, onLink = {},
                    actions = if (keepForms) {
                        ChatActions(onFormChange = { id, change -> forms = forms + (id to change(forms[id] ?: FormDraft())) })
                    } else {
                        ChatActions()
                    },
                )
            }
        }
    }

    /**
     * A tap as a person makes it: once the keyboard the typing opened has stopped moving the
     * screen. A tap injected while its target still moves can land where the target was.
     */
    private fun tapAtRest(text: String) {
        val node = rule.onNodeWithText(text)
        rule.waitUntil("\"$text\" at rest", 10_000) {
            val before = node.fetchSemanticsNode().boundsInWindow
            Thread.sleep(300)
            rule.waitForIdle()
            before == node.fetchSemanticsNode().boundsInWindow
        }
        node.performClick()
    }

    private fun messages(range: IntRange): List<Entry> = range.map { Entry.User("Message $it", final = true, at = now + it) }

    @Test
    fun aMessageOnItsWayIsATranscriptEvenBeforeTheFirstPage() {
        show(state(emptyList()).copy(loaded = false, pendingTurn = PendingTurnView("Summarise the release", listOf("[Image #1] chart.png"))))
        rule.onNodeWithText("Summarise the release", useUnmergedTree = true).assertIsDisplayed()
        rule.onNodeWithText("[Image #1] chart.png", useUnmergedTree = true).assertIsDisplayed()
        rule.onNodeWithText("Sending…", useUnmergedTree = true).assertIsDisplayed()
        rule.onNodeWithText("Start a conversation").assertDoesNotExist()
        rule.onNodeWithContentDescription("Loading").assertDoesNotExist()
    }

    @Test
    fun aMessageTheMachineAcceptedNoLongerSaysItIsBeingSent() {
        val asked = listOf(Entry.User("Run the tests", final = true, at = now - 12_000))
        show(state(asked).copy(pendingTurn = PendingTurnView("And bump the version", sending = true)))
        rule.onNodeWithText("And bump the version", useUnmergedTree = true).assertIsDisplayed()
        rule.onNodeWithText("Sending…", useUnmergedTree = true).assertIsDisplayed()
        // Accepted, the conversation's own copy not here yet: the message stays, the caption goes.
        rule.runOnIdle { shown = shown.copy(pendingTurn = PendingTurnView("And bump the version", sending = false)) }
        rule.onNodeWithText("And bump the version", useUnmergedTree = true).assertIsDisplayed()
        rule.onNodeWithText("Sending…", useUnmergedTree = true).assertDoesNotExist()
    }

    @Test
    fun theAgentsWorkIsSaidUntilItsFirstWordThenTheAnswerBreathes() {
        val asked = listOf(Entry.User("Run the tests", final = true, at = now - 12_000))
        show(state(asked).copy(working = true, workingSince = now - 12_000))
        rule.onNodeWithText("Working…", substring = true, useUnmergedTree = true).assertIsDisplayed()
        rule.onNodeWithContentDescription("Writing").assertDoesNotExist()
        rule.runOnIdle {
            shown = state(asked + Entry.Assistant("Running them now.", final = false, at = now)).copy(working = true, workingSince = now - 12_000)
        }
        rule.onNodeWithText("Working…", substring = true, useUnmergedTree = true).assertDoesNotExist()
        rule.onNodeWithContentDescription("Writing").assertIsDisplayed()
        // Between its words (a tool at work) the row is back.
        rule.runOnIdle {
            shown = state(
                asked + Entry.Assistant("Running them now.", final = true, at = now) + Entry.Tool(id = "t1", name = "Bash", complete = false, at = now),
            ).copy(working = true, workingSince = now - 12_000)
        }
        rule.onNodeWithText("Working…", substring = true, useUnmergedTree = true).assertIsDisplayed()
    }

    @Test
    fun theWorkingRowCountsFromTheTurnsStart() {
        rule.setContent {
            ClaveTheme(Appearance.Dark) { com.clave.ui.chat.WorkingRow(since = now - 12_000, clockStart = now) }
        }
        rule.onNodeWithText("Working… 12s", useUnmergedTree = true).assertIsDisplayed()
    }

    @Test
    fun theWorkingRowIsFollowedByAReaderAtTheEnd() {
        val entries = messages(0..39)
        show(state(entries))
        rule.runOnIdle { shown = state(entries).copy(working = true, workingSince = now) }
        rule.onNodeWithText("Working…", substring = true, useUnmergedTree = true).assertIsDisplayed()
        rule.onNodeWithContentDescription("Jump to latest").assertDoesNotExist()
    }

    @Test
    fun aSendBringsAReaderWhoScrolledUpBackToTheEnd() {
        val entries = messages(0..39)
        show(state(entries).copy(composer = ChatComposerState("One more thing", emptyList(), sending = false, deliveryMark = null)))
        rule.onNodeWithTag("chat-transcript").performScrollToIndex(25)
        rule.onNodeWithContentDescription("Jump to latest").assertIsDisplayed()
        rule.onNodeWithContentDescription("Send message").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("Message 39", useUnmergedTree = true).assertIsDisplayed()
        rule.onNodeWithContentDescription("Jump to latest").assertDoesNotExist()
    }

    @Test
    fun anExchangeIsStampedAndCopiedOnceHoweverManyNotesItHolds() {
        val entries = listOf(
            Entry.User("Fix the parser", final = true, at = now - 9 * minute),
            Entry.Assistant("I will read the parser first.", final = true, at = now - 8 * minute),
            Entry.Tool(id = "t1", name = "Read", complete = true, at = now - 8 * minute),
            Entry.Assistant("The loop stops one short.", final = true, at = now - 7 * minute),
            Entry.Tool(id = "t2", name = "Edit", complete = true, at = now - 7 * minute),
            Entry.Assistant("Fixed: the last token is read now.", final = true, at = now - 6 * minute),
            Entry.User("Thanks. And the tests?", final = true, at = now - 2 * minute),
            Entry.Assistant("Running them.", final = true, at = now - minute),
        )
        show(state(entries))
        // Two exchanges, each over: one copy button and one stamp under the last answer of each.
        rule.onAllNodesWithContentDescription("Copy answer").assertCountEquals(2)
        rule.onNodeWithText("6 min ago", useUnmergedTree = true).assertIsDisplayed()
        rule.onNodeWithText("8 min ago", useUnmergedTree = true).assertDoesNotExist()
        rule.onNodeWithText("7 min ago", useUnmergedTree = true).assertDoesNotExist()
        // The agent is still on the last exchange: nothing is put under an answer that may not be its last.
        rule.runOnIdle { shown = state(entries).copy(working = true) }
        rule.onAllNodesWithContentDescription("Copy answer").assertCountEquals(1)
    }

    @Test
    fun aToolRowSaysItsLineAndNotItsKindAgain() {
        val entries = listOf(
            Entry.User("Read it", final = true, at = now),
            Entry.Tool(id = "t1", name = "Read", complete = true, at = now),
            Entry.Assistant("Read.", final = true, at = now),
            Entry.Tool(id = "t2", name = "mcp__linear__list_issues", complete = true, at = now),
        )
        show(state(entries))
        rule.onNodeWithText("Read").assertIsDisplayed()
        rule.onNodeWithText("File read", substring = true).assertDoesNotExist()
        // An MCP call's server is not in its line, so it is still said.
        rule.onNodeWithText("list_issues  linear MCP").assertIsDisplayed()
    }

    private val form = Entry.Permission(
        request = SessionEvent.PermissionRequest(
            id = "f1",
            description = "Set up the review",
            options = listOf(IdLabel("answer", "Approve"), IdLabel("deny", "Skip")),
            toolName = "clave_request_input",
            questions = listOf(
                AgentQuestion(id = "n", question = "How many reviewers?", options = emptyList(), kind = InputKind.Number, min = 1.0, max = 5.0),
                AgentQuestion(id = "why", question = "Why now?", options = emptyList(), kind = InputKind.Text),
            ),
        ),
        at = now,
    )

    @Test
    fun aFormKeepsItsAnswersAndItsStepWhenItsCardScrollsAway() {
        show(state(listOf<Entry>(form) + messages(0..39)))
        val transcript = rule.onNodeWithTag("chat-transcript")
        transcript.performScrollToIndex(40)
        rule.onNodeWithText("1 of 2").assertIsDisplayed()
        rule.onNodeWithText("Your answer").performTextInput("3")
        tapAtRest("Next")
        rule.onNodeWithText("2 of 2").assertExists()
        rule.onNodeWithText("Your answer").performTextInput("The release is on Thursday")
        // Away to re-read the latest, far enough for the list to throw the card away (it keeps
        // a row that holds the focus, so the focus goes to the composer first).
        rule.onNodeWithContentDescription("Message").performClick()
        transcript.performScrollToIndex(0)
        rule.onNodeWithTag("form-card").assertDoesNotExist()
        transcript.performScrollToIndex(40)
        // Composed again from what the host kept (the keyboard may hide the card's top: it only has to be there).
        rule.onNodeWithText("2 of 2").assertExists()
        rule.onNodeWithText("The release is on Thursday").assertExists()
        tapAtRest("Back")
        rule.onNodeWithText("3").assertExists()
        // The host holds it, per request: that is what brought it back.
        rule.runOnIdle { assertEquals(0, forms.getValue("f1").step) }
    }

    @Test
    fun aQuestionTheBarPointsAtIsBroughtByTheBar() {
        show(state(listOf<Entry>(form) + messages(0..39)).copy(pendingRequests = 1, pendingLabel = "Waiting for your answer"))
        // One pointer, not two: the bar above the composer, and no pill over the transcript.
        rule.onNodeWithTag("question-pill").assertDoesNotExist()
        rule.onNodeWithText("Waiting for your answer").performClick()
        rule.waitForIdle()
        rule.onNodeWithText("How many reviewers?", useUnmergedTree = true).assertIsDisplayed()
        rule.runOnIdle { assertEquals(0, requests) }
    }

    @Test
    fun aRequestTheChatDoesNotDrawStillLeadsToTheRequests() {
        show(state(messages(0..3)).copy(pendingRequests = 1, pendingLabel = "Waiting for your answer"))
        rule.onNodeWithText("Waiting for your answer").performClick()
        rule.runOnIdle { assertEquals(1, requests) }
    }

    @Test
    fun optionsThatSayAScopeStackFullWidthWithTheirLabelsWhole() {
        val scope = "Yes, and don't ask again for npm test commands in /Users/ada/code/clave"
        show(
            state(messages(0..3)).copy(
                prompt = PromptView(
                    id = "p1",
                    title = "Allow Claude to run a command?",
                    code = "npm test",
                    language = "bash",
                    options = listOf("allow" to "Yes", "allow_always" to scope, "deny" to "No, and tell Claude what to do differently"),
                ),
            ),
        )
        val yes = rule.onNodeWithText("Yes")
        val always = rule.onNodeWithText(scope)
        val no = rule.onNodeWithText("No, and tell Claude what to do differently")
        listOf(yes, always, no).forEach { it.assertIsDisplayed().assertHeightIsAtLeast(48.dp) }
        val card = rule.onNodeWithTag("permission-prompt").fetchSemanticsNode().boundsInRoot
        val bounds = listOf(no, always, yes).map { it.fetchSemanticsNode().boundsInRoot }
        // Each takes the card's width, one under the other: the refusal first, the provider's default last.
        bounds.forEach { assertTrue("full width", it.width > card.width * 0.85f) }
        assertTrue(bounds[0].bottom <= bounds[1].top && bounds[1].bottom <= bounds[2].top)
        // The long one wrapped instead of being cut: it is taller than a one-line option.
        assertTrue("wrapped", bounds[1].height > bounds[2].height)
        Thread.sleep(PROMPT_SETTLE_MILLIS)
        always.performClick()
        rule.runOnIdle { assertEquals(listOf("p1" to "allow_always"), answers) }
    }

    @Test
    fun twoShortOptionsStillShareARow() {
        show(state(messages(0..3)).copy(prompt = PromptView(id = "p1", title = "Run npm test?", options = listOf("deny" to "Deny", "allow" to "Allow"))))
        val deny = rule.onNodeWithText("Deny").fetchSemanticsNode().boundsInRoot
        val allow = rule.onNodeWithText("Allow").fetchSemanticsNode().boundsInRoot
        assertEquals(deny.top, allow.top)
        assertTrue(deny.right < allow.left)
    }
}
