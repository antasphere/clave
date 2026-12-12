package com.clave.ui.screens

import android.graphics.Bitmap
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.test.swipeUp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.clave.core.contract.AgentState
import com.clave.core.contract.Session
import com.clave.core.contract.Transport
import com.clave.core.devices.PairingState
import com.clave.ui.theme.ClaveTheme
import com.clave.ui.theme.Reachability
import com.clave.ui.theme.SessionStatus
import com.clave.ui.theme.ThemeName
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The shell's states the screen-per-theme evidence does not reach, each photographed whole
 * (the sheets are windows of their own, so the device's screen is what is captured): a
 * machine that does not answer and one still connecting, a quiet Home, the session list
 * filtered and searched, the pull's refreshing mark, and the sheets that ask before an act
 * that cannot be undone. In dark and in light.
 */
@RunWith(AndroidJUnit4::class)
class ShellEvidenceTest {
    @get:Rule
    val rule = createComposeRule()

    private val now = Samples.now

    private fun shot(name: String) {
        rule.waitForIdle()
        // The sheet's own window settles a frame after the composition does.
        Thread.sleep(400)
        val bitmap: Bitmap = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
        writeEvidence(name, bitmap)
    }

    private fun session(id: String, title: String) = Session(
        id = id, provider = if (id.hashCode() % 3 == 0) "codex" else "claude", transport = Transport.Events, cwd = "/Users/ada/code/clave",
        windowKey = "main", state = AgentState.Idle, createdAt = now, adapterId = "claude", title = title,
    )

    private fun homeStates(theme: ThemeName) {
        var state by mutableStateOf(Samples.home())
        rule.setContent {
            ClaveTheme(theme) {
                HomeScreen(
                    state, onTextChange = {}, onSend = {}, onPickWorkspace = {}, onPickProfile = {}, onMoreOptions = {},
                    onOpenSession = {}, onAllSessions = {}, onRequests = {}, onLimits = {}, onSettings = {}, onSwitchMachine = {}, onRefresh = {},
                )
            }
        }
        state = Samples.home().copy(reachability = Reachability.Unreachable, lastSeen = now - 5 * 60_000)
        shot("shell-${theme.id}-home-unreachable")
        state = Samples.home().copy(reachability = Reachability.Connecting, needsYou = emptyList(), pendingRequests = 0, recent = null, limits = null)
        shot("shell-${theme.id}-home-connecting")
        state = Samples.home().copy(needsYou = emptyList(), pendingRequests = 0, composer = Samples.composer("Fix the flaky test in the parser and tell me what you changed"))
        shot("shell-${theme.id}-home-quiet")
        state = Samples.home().copy(needsYou = emptyList(), pendingRequests = 2)
        shot("shell-${theme.id}-home-requests-only")
        state = Samples.home().copy(refreshing = true)
        shot("shell-${theme.id}-home-refreshing")
        state = Samples.home().copy(composer = Samples.composer("ping").copy(starting = true))
        shot("shell-${theme.id}-home-starting")
        state = Samples.home().copy(composer = Samples.composer("ping").copy(error = "Program \"codex\" was not found on Studio."))
        shot("shell-${theme.id}-home-refused")
    }

    private fun sessionsStates(theme: ThemeName) {
        val long = (1..40).map {
            SessionRow(
                session("s$it", if (it % 7 == 0) "Fix the flaky test $it" else "Session $it"),
                when (it % 5) { 0 -> SessionStatus.Waiting; 1 -> SessionStatus.Working; else -> SessionStatus.Idle },
                workspaceName = "clave",
                at = now - it * 7 * 60_000L,
                waitingFor = if (it % 5 == 0) "Run ./gradlew test" else null,
            )
        }
        var state by mutableStateOf(Samples.sessions())
        var composing by mutableStateOf(false)
        rule.setContent {
            ClaveTheme(theme) {
                SessionsScreen(
                    state, onOpen = {}, onPickWorkspace = {}, onToggleGroup = { _, _ -> }, onRefresh = {}, onBack = {},
                    composer = Samples.composer(), composerActions = QuickComposerActions({}, {}, {}, {}, {}),
                    composing = composing, onComposing = { composing = it },
                )
            }
        }
        rule.onNodeWithText("Needs you").performClick()
        shot("shell-${theme.id}-sessions-needs-you")
        rule.onNodeWithText("All").performClick()
        state = Samples.sessions().copy(reachability = Reachability.Unreachable, lastSeen = now - 5 * 60_000)
        shot("shell-${theme.id}-sessions-unreachable")
        state = Samples.sessions().copy(
            workspaceId = null,
            sections = listOf(
                SessionSectionView("g1", "Parser", "blue", collapsed = false, rows = long.take(25)),
                SessionSectionView(null, "Other sessions", null, collapsed = false, rows = long.drop(25)),
            ),
        )
        shot("shell-${theme.id}-sessions-long")
        rule.onNodeWithTag(SESSIONS_LIST).performTouchInput { swipeUp(startY = centerY, endY = centerY - 900f, durationMillis = 300) }
        shot("shell-${theme.id}-sessions-long-scrolled")
        rule.onNodeWithTag(SESSIONS_LIST).performTouchInput { swipeDown(startY = centerY - 600f, endY = centerY + 900f, durationMillis = 300) }
        rule.onNodeWithTag(SESSIONS_SEARCH_FIELD).performTextInput("flaky")
        shot("shell-${theme.id}-sessions-search")
        rule.onNodeWithContentDescription("Clear the search").performClick()
        rule.onNodeWithText("New chat").performClick()
        shot("shell-${theme.id}-sessions-new-chat")
    }

    private fun machinesSheets(theme: ThemeName) {
        var state by mutableStateOf(Samples.machines())
        rule.setContent {
            ClaveTheme(theme) {
                MachinesScreen(
                    state = state,
                    onSignIn = {}, onSignOut = {}, onAddAddress = { _, _, _ -> }, onRenameAddress = { _, _ -> }, onRemoveAddress = {}, onRefresh = {},
                    onOpen = {}, onPair = {}, onMakeMain = {}, onForget = {}, onAppearance = {},
                )
            }
        }
        state = Samples.machines().copy(
            addresses = Samples.machines().addresses + AddressRow(
                com.clave.core.devices.MachineAddress("https://home.example"), machineCount = 0, error = "The address could not be reached.", fromCache = true,
            ),
        )
        shot("shell-${theme.id}-machines")
        rule.onNodeWithContentDescription("More about Studio").performClick()
        rule.onNodeWithText("Forget this machine").performClick()
        shot("shell-${theme.id}-confirm-forget")
        rule.onNodeWithText("Cancel").performClick()
        rule.onNodeWithText("Sign out").performClick()
        shot("shell-${theme.id}-confirm-sign-out")
        rule.onNodeWithText("Cancel").performClick()
        rule.onNodeWithText("Add an address").performClick()
        rule.onNodeWithContentDescription("Machine address").performTextInput("https://home.example")
        shot("shell-${theme.id}-add-address")
    }

    private fun pairingStates(theme: ThemeName) {
        var state by mutableStateOf<PairingState?>(Samples.pairing())
        rule.setContent {
            ClaveTheme(theme) {
                PairingScreen(machineName = "Studio", state = state, now = now, onCancel = {}, onRetry = {}, onDone = {}, onBack = {})
            }
        }
        shot("shell-${theme.id}-pairing-waiting")
        state = PairingState.Refused
        shot("shell-${theme.id}-pairing-refused")
    }

    @Test fun homeInDark() = homeStates(ThemeName.Dark)

    @Test fun homeInLight() = homeStates(ThemeName.Light)

    @Test fun sessionsInDark() = sessionsStates(ThemeName.Dark)

    @Test fun sessionsInLight() = sessionsStates(ThemeName.Light)

    @Test fun machinesInDark() = machinesSheets(ThemeName.Dark)

    @Test fun machinesInLight() = machinesSheets(ThemeName.Light)

    @Test fun pairingInDark() = pairingStates(ThemeName.Dark)

    @Test fun pairingInLight() = pairingStates(ThemeName.Light)
}
