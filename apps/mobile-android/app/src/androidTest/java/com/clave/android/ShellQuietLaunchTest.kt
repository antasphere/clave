package com.clave.android

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsNotFocused
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.clave.android.fake.FakeMachineServer
import com.clave.core.state.LAST_MACHINE_KEY
import com.clave.core.state.shellComposerKey
import com.clave.ui.screens.QUICK_COMPOSER_FIELD
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.RuleChain
import org.junit.runner.RunWith

/**
 * A plain cold launch on a machine where nothing waits for the person: Home's composer takes
 * the focus once its lists are in, with the text a previous process left in it, so the
 * person opens the app, types and sends. Coming back to Home from another screen never
 * raises the keyboard again.
 */
@RunWith(AndroidJUnit4::class)
class ShellQuietLaunchTest {
    private val server = FakeMachineServer(TOKEN).apply { settleRequest() }
    private val nonce = Integer.toHexString((System.nanoTime() and 0xffffff).toInt())
    private val rule = createAndroidComposeRule<MainActivity>()

    private val start = ShellStart { owner ->
        val machine = owner.store.addDeveloperMachine(server.url, TOKEN, "$SHELL_STAND_IN$nonce")
        owner.kv.set(LAST_MACHINE_KEY, machine.id)
        // What the person had typed when the last process died.
        owner.kv.set(shellComposerKey(machine.id), "Left unsent")
    }

    @get:Rule
    val chain: RuleChain = RuleChain.outerRule(start).around(rule)

    @After
    fun stopServer() = server.close()

    private fun waitForDescription(description: String) = rule.waitUntil(SHELL_WAIT_MS) {
        rule.onAllNodesWithContentDescription(description).fetchSemanticsNodes().isNotEmpty()
    }

    private fun fieldText(): String? =
        rule.onNodeWithTag(QUICK_COMPOSER_FIELD).fetchSemanticsNode().config.getOrNull(SemanticsProperties.EditableText)?.text

    private fun focused(): Boolean =
        rule.onNodeWithTag(QUICK_COMPOSER_FIELD).fetchSemanticsNode().config.getOrNull(SemanticsProperties.Focused) == true

    @Test
    fun theComposerTakesTheFocusWithTheTextLeftInItAndAReturnDoesNotRaiseItAgain() {
        waitForDescription("Workspace: Scratch")
        rule.waitUntil(SHELL_WAIT_MS) { fieldText() == "Left unsent" }
        rule.waitUntil(SHELL_WAIT_MS) { focused() }
        rule.onNodeWithTag(QUICK_COMPOSER_FIELD).assertIsFocused()
        rule.onAllNodesWithText("Needs you").assertCountEquals(0)

        // Away and back: a return, which leaves the keyboard down.
        rule.onNodeWithText("All sessions").performClick()
        waitForDescription("Tests, 1")
        rule.waitUntil(SHELL_WAIT_MS) { rule.onAllNodesWithContentDescription("Back").fetchSemanticsNodes().size == 1 }
        rule.onNodeWithContentDescription("Back").performClick()
        waitForDescription("Workspace: Scratch")
        // Longer than the wait a cold launch gives its lists: a late focus would have come by now.
        Thread.sleep(2_500)
        rule.waitForIdle()
        rule.onNodeWithTag(QUICK_COMPOSER_FIELD).assertIsNotFocused()
        assertEquals("Left unsent", fieldText())
    }

    private companion object {
        const val TOKEN = "test-token"
    }
}
