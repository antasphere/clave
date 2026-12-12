package com.clave.android

import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.RuleChain
import org.junit.runner.RunWith

/** A line only Machines draws, and one only Appearance draws. */
private const val ON_MACHINES = "Your Macs and Clave servers"
private const val ON_APPEARANCE = "Match the system"

/**
 * The navigation's motion, on the composed app with the test's own clock: a push and a pop
 * each take under 300 ms, both screens are on screen while it runs (a slide, not a cut), and
 * the screen left behind is gone when it ends. The library's default, a 700 ms cross-fade,
 * fails the two "gone" checks.
 */
@RunWith(AndroidJUnit4::class)
class ShellMotionTest {
    private val rule = createAndroidComposeRule<MainActivity>()

    @get:Rule
    val chain: RuleChain = RuleChain.outerRule(ShellStart()).around(rule)

    private fun shown(text: String): Boolean = rule.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty()

    @Test
    fun aPushAndAPopEachSettleInUnder300Ms() {
        rule.waitUntil(SHELL_WAIT_MS) { shown(ON_MACHINES) }
        rule.waitForIdle()
        rule.mainClock.autoAdvance = false

        rule.onNodeWithContentDescription("Appearance").performClick()
        rule.mainClock.advanceTimeBy(150)
        assertTrue("mid-push, the screen beneath is still drawn", shown(ON_MACHINES))
        assertTrue("mid-push, the new screen is already drawn", shown(ON_APPEARANCE))
        rule.mainClock.advanceTimeBy(200)
        rule.onAllNodesWithText(ON_MACHINES).assertCountEquals(0)

        rule.onNodeWithContentDescription("Back").performClick()
        rule.mainClock.advanceTimeBy(150)
        assertTrue("mid-pop, the screen leaving is still drawn", shown(ON_APPEARANCE))
        assertTrue("mid-pop, the screen beneath is already drawn", shown(ON_MACHINES))
        rule.mainClock.advanceTimeBy(200)
        rule.onAllNodesWithText(ON_APPEARANCE).assertCountEquals(0)
        rule.mainClock.autoAdvance = true
    }
}
