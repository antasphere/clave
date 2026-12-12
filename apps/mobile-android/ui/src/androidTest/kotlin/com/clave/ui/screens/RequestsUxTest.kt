package com.clave.ui.screens

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.clave.core.contract.IdLabel
import com.clave.core.contract.PendingRequest
import com.clave.core.contract.RequestKind
import com.clave.core.contract.RequestResponse
import com.clave.core.contract.RiskLevel
import com.clave.ui.chat.PROMPT_SETTLE_MILLIS
import com.clave.ui.chat.PromptView
import com.clave.ui.theme.Appearance
import com.clave.ui.theme.ClaveTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The Requests screen as the place a notification opens: it says which session asks and lets
 * the person into its chat, shows for a permission what the chat's card shows, lays its options
 * out to be read, brings the request a link named into view, and names its way out for what it does.
 */
@RunWith(AndroidJUnit4::class)
class RequestsUxTest {
    @get:Rule
    val rule = createComposeRule()

    private val now = 1_800_000_000_000L
    private val scope = "Yes, and don't ask again for npm test commands in /Users/ada/code/clave"

    private val edit = PendingRequest(
        id = "r1", sessionId = "s1", kind = RequestKind.Permission, description = "Edit", createdAt = now, toolName = "Edit",
        options = listOf(IdLabel("allow", "Yes"), IdLabel("allow_always", scope), IdLabel("deny", "No, and tell Claude what to do differently")),
    )
    private val editCard = PromptView(
        id = "r1",
        title = "Allow Claude to edit Parser.kt?",
        target = "/Users/ada/code/clave/core/Parser.kt",
        code = "- for (i in 0 until tokens.size - 1) {\n+ for (i in 0 until tokens.size) {",
        language = "diff",
        level = RiskLevel.Project,
        levelLabel = "Changes files of the project",
        sentence = "Changes the loop bound so the last token is read.",
        options = edit.options!!.map { it.id to it.label },
    )
    private val secret = PendingRequest(id = "r2", sessionId = "s2", kind = RequestKind.Secret, description = "The package registry key", createdAt = now)

    private fun state(pending: List<PendingRequest>, prompts: Map<String, PromptView> = emptyMap(), highlighted: String? = null) = RequestsScreenState(
        machineName = "Studio", loading = false, unavailable = false, error = null, pending = pending, busy = emptySet(), notices = emptyMap(),
        sessions = mapOf("s1" to RequestSessionView("Fix the parser", "clave"), "s2" to RequestSessionView("Publish", null)),
        prompts = prompts,
        highlighted = highlighted,
    )

    private var shown by mutableStateOf(state(emptyList()))
    private val resolved = mutableListOf<Pair<String, RequestResponse>>()
    private val opened = mutableListOf<String>()

    private fun show(first: RequestsScreenState) {
        shown = first
        rule.setContent {
            ClaveTheme(Appearance.Dark) {
                RequestsScreen(
                    state = shown,
                    onResolve = { id, response -> resolved += id to response },
                    onRefresh = {},
                    onBack = {},
                    onOpenChat = { opened += it },
                )
            }
        }
    }

    @Test
    fun eachRequestSaysWhichSessionAsksAndOpensItsChat() {
        show(state(listOf(edit, secret), mapOf("r1" to editCard)))
        rule.onNodeWithText("Fix the parser · clave").assertIsDisplayed()
        rule.onNodeWithText("Publish").assertIsDisplayed()
        rule.onAllNodesWithText("Open chat")[0].performClick()
        rule.onAllNodesWithText("Open chat")[1].performClick()
        rule.runOnIdle { assertEquals(listOf("s1", "s2"), opened) }
    }

    @Test
    fun aPermissionShowsWhatTheChatsCardShowsAndItsOptionsAreReadWhole() {
        show(state(listOf(edit), mapOf("r1" to editCard)))
        rule.onNodeWithTag("permission-prompt").assertIsDisplayed()
        rule.onNodeWithText("Allow Claude to edit Parser.kt?").assertIsDisplayed()
        rule.onNodeWithText("/Users/ada/code/clave/core/Parser.kt").assertIsDisplayed()
        rule.onNodeWithText("Changes files of the project").assertIsDisplayed()
        rule.onNodeWithText("Changes the loop bound so the last token is read.").assertIsDisplayed()
        rule.onNodeWithText("+ for (i in 0 until tokens.size) {").assertIsDisplayed()
        val card = rule.onNodeWithTag("permission-prompt").fetchSemanticsNode().boundsInRoot
        val options = listOf("No, and tell Claude what to do differently", scope, "Yes").map { rule.onNodeWithText(it) }
        options.forEach { it.assertIsDisplayed().assertHeightIsAtLeast(48.dp) }
        val bounds = options.map { it.fetchSemanticsNode().boundsInRoot }
        bounds.forEach { assertTrue("full width", it.width > card.width * 0.85f) }
        assertTrue(bounds[0].bottom <= bounds[1].top && bounds[1].bottom <= bounds[2].top)
        // The provider's denial is one of the buttons: no second way to say the same.
        rule.onNodeWithText("Dismiss").assertDoesNotExist()
        rule.onNodeWithText("Skip").assertDoesNotExist()
        Thread.sleep(PROMPT_SETTLE_MILLIS)
        rule.onNodeWithText(scope).performClick()
        rule.runOnIdle { assertEquals(listOf("r1" to RequestResponse.Permission("allow_always", null)), resolved) }
    }

    @Test
    fun aCardThatMovedUpIgnoresTheTapMeantForTheOneThatLeft() {
        val short = listOf(IdLabel("deny", "Deny"), IdLabel("allow", "Allow"))
        val first = edit.copy(id = "a", options = short)
        val second = edit.copy(id = "b", options = short)
        fun card(id: String) = editCard.copy(id = id, title = "Request $id", options = short.map { it.id to it.label })
        show(state(listOf(first, second), mapOf("a" to card("a"), "b" to card("b"))))
        Thread.sleep(PROMPT_SETTLE_MILLIS)
        rule.onAllNodesWithText("Allow")[0].performClick()
        rule.runOnIdle { assertEquals(listOf("a" to RequestResponse.Permission("allow", null)), resolved) }
        // The first is settled and leaves; the second is now where the thumb is.
        rule.runOnIdle { shown = state(listOf(second), mapOf("b" to card("b"))) }
        rule.onNodeWithText("Request b").assertIsDisplayed()
        rule.onNodeWithText("Allow").performClick()
        rule.runOnIdle { assertEquals(1, resolved.size) }
        Thread.sleep(PROMPT_SETTLE_MILLIS)
        rule.onNodeWithText("Allow").performClick()
        rule.runOnIdle { assertEquals(listOf("a", "b"), resolved.map { it.first }) }
    }

    @Test
    fun theWayOutIsNamedForWhatItDoes() {
        val noDenial = edit.copy(id = "r3", options = listOf(IdLabel("allow", "Allow")))
        show(state(listOf(noDenial, secret), mapOf("r3" to editCard.copy(id = "r3", options = listOf("allow" to "Allow")))))
        // No denial to give: the way out stops the agent's turn, and says so.
        rule.onNodeWithText("Stop the turn").performClick()
        // A secret not given is skipped, and the agent is told.
        rule.onNodeWithText("Skip").performClick()
        rule.runOnIdle { assertEquals(listOf("r3" to RequestResponse.Dismiss, "r2" to RequestResponse.Dismiss), resolved) }
    }

    @Test
    fun theRequestALinkNamedIsBroughtIntoViewAndRinged() {
        val many = (1..8).map { edit.copy(id = "e$it") } + secret.copy(id = "last", sessionId = "s1")
        show(state(many, many.dropLast(1).associate { it.id to editCard.copy(id = it.id) }, highlighted = "last"))
        rule.waitForIdle()
        rule.onNodeWithTag("request-highlighted").assertIsDisplayed()
        rule.onNodeWithText("The package registry key").assertIsDisplayed()
        // The ring is the moment's: the host takes it away.
        rule.runOnIdle { shown = shown.copy(highlighted = null) }
        rule.onAllNodesWithTag("request-highlighted").fetchSemanticsNodes(atLeastOneRootRequired = false).let { assertTrue(it.isEmpty()) }
    }
}
