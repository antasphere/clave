package com.clave.ui.screens

import android.graphics.Bitmap
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.clave.core.chat.Entry
import com.clave.core.chat.groupEntries
import com.clave.core.contract.AgentState
import com.clave.core.contract.Session
import com.clave.core.contract.Transport
import com.clave.ui.chat.ChatChoice
import com.clave.ui.chat.ChatControlsView
import com.clave.ui.theme.ClaveTheme
import com.clave.ui.theme.Reachability
import com.clave.ui.theme.SessionStatus
import com.clave.ui.theme.ThemeName
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * A session's life from the phone (PRDCT-6331), photographed whole for the reviewer (the sheets
 * are windows of their own, so the device's screen is captured): the chat's actions, the close's
 * and the switch's questions, the switch sheet, Resume on an ended chat, the limit notice, the
 * waiting stack short and long, the messages handed back, and a list's long press. Dark and light.
 */
@RunWith(AndroidJUnit4::class)
class SessionLifecycleEvidenceTest {
    @get:Rule
    val rule = createComposeRule()

    private val now = Samples.now
    private val minute = 60_000L

    private fun shot(name: String) {
        rule.waitForIdle()
        // The sheet's own window settles a frame after the composition does.
        Thread.sleep(400)
        val bitmap: Bitmap = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
        writeEvidence(name, bitmap)
    }

    private val controls = ChatControlsView(
        provider = "claude",
        model = "Opus 5.5",
        models = listOf(ChatChoice("claude-opus-5-5", "Opus 5.5", selected = true)),
        effort = "High",
        efforts = listOf(ChatChoice("high", "High", selected = true)),
        mode = "Ask",
        modes = listOf(ChatChoice("default", "Ask", selected = true)),
        contextLabel = "312k/1M",
        contextRatio = 0.31f,
    )

    private fun chat(working: Boolean = true) = ChatScreenState(
        title = "Fix the parser",
        machineName = "Studio",
        provider = "claude",
        blocks = groupEntries(
            listOf(
                Entry.User("The parser drops the last token. Fix it and run the tests.", final = true, at = now - 6 * minute),
                Entry.Assistant("I found it: the loop stops one short. Fixing the bound now, then the tests.", final = true, at = now - 5 * minute),
            ),
        ),
        status = if (working) SessionStatus.Working else SessionStatus.Idle,
        reachability = Reachability.Reachable,
        loaded = true,
        hasOlder = false,
        loadingOlder = false,
        error = null,
        ended = false,
        exitCode = null,
        working = working,
        composer = ChatComposerState(text = "", attachments = emptyList(), sending = false, deliveryMark = null),
        unknownSend = null,
        pendingRequests = 0,
        pendingLabel = null,
        expanded = emptySet(),
        now = now,
        controls = controls,
        session = SessionTarget("s1", "Fix the parser", "Studio", switchable = true, working = working),
        accounts = AccountSwitchView(
            "claude",
            listOf(
                AccountChoice("acct-work", "Work", left = "0% left", exhausted = true, resets = "resets in 2 h 05", current = true),
                AccountChoice("acct-play", "Play", left = "58% left", resets = "resets in 4 h"),
                AccountChoice("acct-team", "Team", left = "91% left"),
            ),
            currentKnown = true,
        ),
    )

    private fun waitingRows(n: Int) = listOf(
        WaitingRowView("w1", "Also run the lint once the tests pass", "Also run the lint once the tests pass"),
        WaitingRowView("w2", "And update the CHANGELOG with the fix", "And update the CHANGELOG with the fix"),
        WaitingRowView("w3", "Tell me when the CI is green", "Tell me when the CI is green", from = "Lane B"),
        WaitingRowView("w4", "Then open the pull request", "Then open the pull request"),
        WaitingRowView("w5", "Mention the parser issue in its description", "Mention the parser issue in its description"),
        WaitingRowView("w6", "And ask Romain to review it", "And ask Romain to review it"),
    ).take(n)

    private fun chatScenes(theme: ThemeName) {
        var state by mutableStateOf(chat())
        rule.setContent {
            ClaveTheme(theme) {
                ChatScreen(
                    state = state,
                    onBack = {}, onRequests = {}, onLoadOlder = {}, onTextChange = {},
                    onSend = {}, onStop = {}, onPickPhotos = {}, onTakePhoto = {}, onPickDocuments = {},
                    onRemoveAttachment = {}, onAnswer = { _, _, _ -> }, onToggle = {},
                    onResend = {}, onDiscard = {}, onLink = {},
                )
            }
        }
        val t = theme.id
        rule.onNodeWithContentDescription("More").performClick()
        shot("lifecycle-$t-actions")
        rule.onNodeWithText("Close session").performClick()
        shot("lifecycle-$t-confirm-close")
        Espresso.pressBack()
        rule.onNodeWithContentDescription("More").performClick()
        rule.onNodeWithText("Switch account").performClick()
        shot("lifecycle-$t-switch-sheet")
        rule.onNodeWithText("Play").performClick()
        shot("lifecycle-$t-confirm-switch")
        Espresso.pressBack()

        state = chat().copy(session = chat().session!!.copy(busy = SessionBusy.Closing))
        shot("lifecycle-$t-closing")
        state = chat(working = false).copy(
            ended = true, exitCode = 0, canResume = true, workspaceName = "clave", status = SessionStatus.Finished,
        )
        shot("lifecycle-$t-ended-resume")
        state = state.copy(session = state.session!!.copy(busy = SessionBusy.Resuming))
        shot("lifecycle-$t-resuming")
        state = chat(working = false).copy(limit = LimitNoticeView("Work hit its limit", "Fable limit · Back in 2 h 05"))
        shot("lifecycle-$t-limit")
        state = chat().copy(waiting = WaitingStackView("2 messages waiting · Sent when this turn ends", waitingRows(2)))
        shot("lifecycle-$t-waiting")
        state = chat().copy(waiting = WaitingStackView("6 messages waiting · Pi takes it at its next step", waitingRows(6).mapIndexed { i, r -> if (i == 1) r.copy(takingBack = true) else r }))
        shot("lifecycle-$t-waiting-long")
        state = chat(working = false).copy(
            composer = ChatComposerState(text = "And update the CHANGELOG with the fix\n\nalso the README", attachments = emptyList(), sending = false, deliveryMark = null),
            notice = ComposerNoticeView("Withdrawn before the agent read it.", info = true),
            waiting = WaitingStackView("1 message waiting · Sent when this turn ends", waitingRows(1)),
        )
        shot("lifecycle-$t-taken-back")
    }

    private fun listed(id: String, title: String, state: AgentState = AgentState.Idle) = Session(
        id = id, provider = "claude", transport = Transport.Events, cwd = "/Users/ada/code/clave", windowKey = "main",
        state = state, createdAt = now, adapterId = "claude", title = title,
    )

    private fun listScenes(theme: ThemeName) {
        rule.setContent {
            ClaveTheme(theme) {
                SessionsScreen(
                    Samples.sessions().copy(
                        sections = listOf(
                            SessionSectionView(
                                "g1", "Parser", "blue", false,
                                listOf(
                                    SessionRow(listed("s1", "Fix the parser", AgentState.Working), SessionStatus.Working, workspaceName = "clave", at = now - 2 * minute),
                                    SessionRow(listed("s2", "Review the tests"), SessionStatus.Idle, workspaceName = "clave", at = now - 20 * minute),
                                ),
                            ),
                        ),
                    ),
                    onOpen = {}, onPickWorkspace = {}, onToggleGroup = { _, _ -> }, onRefresh = {}, onBack = {},
                    sessionActions = SessionActionsHost(machineName = "Studio", busy = mapOf("s2" to SessionBusy.Closing)),
                )
            }
        }
        rule.onNodeWithText("Fix the parser").performTouchInput { longClick() }
        shot("lifecycle-${theme.id}-list-long-press")
    }

    @Test fun chatInDark() = chatScenes(ThemeName.Dark)

    @Test fun chatInLight() = chatScenes(ThemeName.Light)

    @Test fun listInDark() = listScenes(ThemeName.Dark)

    @Test fun listInLight() = listScenes(ThemeName.Light)
}
