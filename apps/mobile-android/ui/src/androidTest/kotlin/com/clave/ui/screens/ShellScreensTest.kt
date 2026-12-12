package com.clave.ui.screens

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsNotFocused
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performTextInput
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.clave.core.contract.AgentState
import com.clave.core.contract.Session
import com.clave.core.contract.Transport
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
 * The shell's screens as the second round of the interface review left them: Home leads with
 * what needs the person and docks its composer at the bottom, a machine that does not answer
 * says so with Retry, and the session list filters, searches and keeps its group headers.
 */
@RunWith(AndroidJUnit4::class)
class ShellScreensTest {
    @get:Rule
    val rule = createComposeRule()

    private val now = Samples.now

    private class HomeEvents {
        val opened = mutableListOf<String>()
        val macOnly = mutableListOf<String>()
        var retries = 0
        var refreshes = 0
        var requests = 0
    }

    private fun home(state: HomeScreenState, events: HomeEvents = HomeEvents()): HomeEvents {
        rule.setContent {
            ClaveTheme(Appearance.Dark) {
                HomeScreen(
                    state = state,
                    onTextChange = {}, onSend = {}, onPickWorkspace = {}, onPickProfile = {}, onMoreOptions = {},
                    onOpenSession = { events.opened += it.id }, onAllSessions = {}, onRequests = { events.requests++ }, onLimits = {},
                    onSettings = {}, onSwitchMachine = {}, onRefresh = { events.refreshes++ },
                    onRetry = { events.retries++ }, onMacOnly = { events.macOnly += it.id },
                )
            }
        }
        return events
    }

    @Test
    fun homeReadsNeedsYouThenLimitsThenRecentWithTheComposerDockedUnderThem() {
        home(Samples.home())
        val needsYou = rule.onNodeWithText("Needs you", useUnmergedTree = true).getUnclippedBoundsInRoot()
        val limits = rule.onNodeWithText("Limits", useUnmergedTree = true).getUnclippedBoundsInRoot()
        val recent = rule.onNodeWithText("Recent", useUnmergedTree = true).getUnclippedBoundsInRoot()
        val field = rule.onNodeWithTag(QUICK_COMPOSER_FIELD).getUnclippedBoundsInRoot()
        val send = rule.onNodeWithContentDescription("Send").getUnclippedBoundsInRoot()
        val root = rule.onRoot().getUnclippedBoundsInRoot()
        assertTrue("Needs you is above Limits", needsYou.bottom <= limits.top)
        assertTrue("Limits is above Recent", limits.bottom <= recent.top)
        assertTrue("the composer is under the lists", recent.bottom <= field.top)
        // Docked: its Send is in the bottom fifth of the screen, where the thumb is.
        assertTrue("Send sits at the bottom: ${send.bottom} of ${root.bottom}", send.bottom > root.bottom * 0.8f)
        // The sessions listed above are not listed again under Recent.
        rule.onAllNodesWithText("Review the release").assertCountEquals(1)
        rule.onNodeWithText("clave · Parser · just now", useUnmergedTree = true).assertIsDisplayed()
    }

    @Test
    fun aSessionThatNeedsThePersonOpensAndATerminalSaysWhereItIsUsed() {
        val events = home(Samples.home())
        rule.onNodeWithText("The agent stopped: the store is locked.", useUnmergedTree = true).assertIsDisplayed()
        rule.onNodeWithText("Migrate the store").performClick()
        rule.onNodeWithText("On the Mac only · clave · 2 d ago", useUnmergedTree = true).assertIsDisplayed()
        rule.onNodeWithText("Dev server").performClick()
        rule.runOnIdle {
            assertEquals(listOf("s5"), events.opened)
            assertEquals(listOf("s6"), events.macOnly)
        }
    }

    @Test
    fun withNothingWaitingHomeSaysNothingOfItAndRequestsOfNoListedSessionKeepTheirLine() {
        var state by mutableStateOf(Samples.home().copy(needsYou = emptyList(), pendingRequests = 0))
        val events = HomeEvents()
        rule.setContent {
            ClaveTheme(Appearance.Dark) {
                HomeScreen(
                    state = state,
                    onTextChange = {}, onSend = {}, onPickWorkspace = {}, onPickProfile = {}, onMoreOptions = {},
                    onOpenSession = {}, onAllSessions = {}, onRequests = { events.requests++ }, onLimits = {},
                    onSettings = {}, onSwitchMachine = {}, onRefresh = {},
                )
            }
        }
        rule.onAllNodesWithText("Needs you", useUnmergedTree = true).assertCountEquals(0)
        rule.onAllNodesWithText("waiting", substring = true).assertCountEquals(0)
        state = state.copy(pendingRequests = 2)
        rule.onNodeWithText("2 requests waiting").performClick()
        rule.runOnIdle { assertEquals(1, events.requests) }
    }

    @Test
    fun aMachineThatDoesNotAnswerIsANoticeWithRetryAndConnectingIsAQuietLine() {
        var state by mutableStateOf(Samples.home().copy(reachability = Reachability.Unreachable, lastSeen = now - 5 * 60_000))
        val events = HomeEvents()
        rule.setContent {
            ClaveTheme(Appearance.Dark) {
                HomeScreen(
                    state = state,
                    onTextChange = {}, onSend = {}, onPickWorkspace = {}, onPickProfile = {}, onMoreOptions = {},
                    onOpenSession = {}, onAllSessions = {}, onRequests = {}, onLimits = {},
                    onSettings = {}, onSwitchMachine = {}, onRefresh = {}, onRetry = { events.retries++ },
                )
            }
        }
        rule.onNodeWithText("Studio is not answering. Last seen 5 min ago.", useUnmergedTree = true).assertIsDisplayed()
        rule.onNodeWithText("Retry", useUnmergedTree = true).performClick()
        rule.runOnIdle { assertEquals(1, events.retries) }
        state = state.copy(reachability = Reachability.Connecting)
        rule.onNodeWithText("Connecting to Studio…").assertIsDisplayed()
        rule.onAllNodesWithText("Retry", useUnmergedTree = true).assertCountEquals(0)
        state = state.copy(reachability = Reachability.Reachable)
        rule.onAllNodesWithText("Connecting to Studio…").assertCountEquals(0)
        rule.onAllNodesWithText("is not answering", substring = true, useUnmergedTree = true).assertCountEquals(0)
    }

    @Test
    fun theComposerTakesTheFocusOnlyWhenTheStateSaysSo() {
        var state by mutableStateOf(Samples.home())
        rule.setContent {
            ClaveTheme(Appearance.Dark) {
                HomeScreen(
                    state = state,
                    onTextChange = {}, onSend = {}, onPickWorkspace = {}, onPickProfile = {}, onMoreOptions = {},
                    onOpenSession = {}, onAllSessions = {}, onRequests = {}, onLimits = {},
                    onSettings = {}, onSwitchMachine = {}, onRefresh = {},
                )
            }
        }
        rule.onNodeWithTag(QUICK_COMPOSER_FIELD).assertIsNotFocused()
        state = state.copy(autoFocus = true)
        rule.onNodeWithTag(QUICK_COMPOSER_FIELD).assertIsFocused()
    }

    // ── the session list ──

    private fun session(id: String, title: String, transport: Transport = Transport.Events) = Session(
        id = id, provider = "claude", transport = transport, cwd = "/Users/ada/code/clave", windowKey = "main",
        state = AgentState.Idle, createdAt = now, adapterId = "claude", title = title,
    )

    private fun sessionsState(sections: List<SessionSectionView>, reachability: Reachability = Reachability.Reachable) = SessionsScreenState(
        machineName = "Studio",
        workspaces = listOf(WorkspaceChoice("w1", "clave")),
        workspaceId = null,
        sections = sections,
        error = null,
        reachability = reachability,
        now = now,
        lastSeen = now - 5 * 60_000,
    )

    private fun sessions(state: () -> SessionsScreenState, onRetry: () -> Unit = {}) = rule.setContent {
        ClaveTheme(Appearance.Dark) {
            SessionsScreen(
                state = state(), onOpen = {}, onPickWorkspace = {}, onToggleGroup = { _, _ -> }, onRefresh = {}, onBack = {}, onRetry = onRetry,
            )
        }
    }

    @Test
    fun theFilterShowsTheSessionsThatNeedThePersonAndCountsThem() {
        sessions({ Samples.sessions() })
        rule.onNodeWithText("Needs you").assertIsDisplayed()
        // The row says what the session waits for, and when it was last active.
        rule.onNodeWithText("Run ./gradlew test\nclaude · 4 min ago", useUnmergedTree = true).assertIsDisplayed()
        rule.onNodeWithText("Needs you").performClick()
        rule.onNodeWithText("Needs you").assertIsSelected()
        rule.onNodeWithText("Review the release").assertIsDisplayed()
        rule.onNodeWithText("Migrate the store").assertIsDisplayed()
        rule.onAllNodesWithText("Fix the parser").assertCountEquals(0)
        rule.onAllNodesWithText("Notes").assertCountEquals(0)
        // A folded group with nothing to show is gone; one that holds a match is opened.
        rule.onAllNodesWithText("Archive", useUnmergedTree = true).assertCountEquals(0)
        rule.onNodeWithContentDescription("Parser, 1").assertIsDisplayed()
        rule.onNodeWithText("All").performClick()
        rule.onNodeWithText("Fix the parser").assertIsDisplayed()
    }

    @Test
    fun aLongListOffersASearchByTitleAndKeepsItsGroupHeaderWhileItScrolls() {
        val rows = (1..40).map { SessionRow(session("s$it", if (it == 33) "Fix the flaky test" else "Session $it"), SessionStatus.Idle) }
        sessions({ sessionsState(listOf(SessionSectionView("g1", "Parser", "blue", collapsed = false, rows = rows))) })
        // Far down the list, the group's header is still at the top.
        rule.onNodeWithTag(SESSIONS_LIST).performScrollToIndex(35)
        rule.onNodeWithText("Session 40").assertIsDisplayed()
        rule.onNodeWithContentDescription("Parser, 40").assertIsDisplayed()
        rule.onNodeWithTag(SESSIONS_LIST).performScrollToIndex(0)
        rule.onNodeWithTag(SESSIONS_SEARCH_FIELD).performTextInput("flaky")
        rule.onNodeWithText("Fix the flaky test").assertIsDisplayed()
        rule.onAllNodesWithText("Session 1").assertCountEquals(0)
        rule.onNodeWithContentDescription("Parser, 1").assertIsDisplayed()
        rule.onNodeWithContentDescription("Clear the search").performClick()
        rule.onNodeWithText("Session 1").assertIsDisplayed()
    }

    @Test
    fun aListHandedTheSameGroupAndTheSameSessionTwiceStillDraws() {
        // What a server listing an id twice, or two desktop windows carrying one group, would give:
        // a lazy list refuses a key used twice, so each is drawn once.
        val one = SessionRow(session("s1", "Fix the parser"), SessionStatus.Working)
        val two = SessionRow(session("s2", "Notes"), SessionStatus.Idle)
        sessions({
            sessionsState(
                listOf(
                    SessionSectionView("g1", "Parser", "blue", collapsed = false, rows = listOf(one, one)),
                    SessionSectionView("g1", "Parser", "blue", collapsed = false, rows = listOf(two)),
                    SessionSectionView(null, "Other sessions", null, collapsed = false, rows = listOf(two, one)),
                ),
            )
        })
        rule.onNodeWithContentDescription("Parser, 2").assertIsDisplayed()
        rule.onAllNodesWithText("Fix the parser").assertCountEquals(1)
        rule.onAllNodesWithText("Notes").assertCountEquals(1)
        rule.onAllNodesWithText("Other sessions", useUnmergedTree = true).assertCountEquals(0)
    }

    @Test
    fun aShortListHasNoSearchAndASearchWithNoMatchSaysSo() {
        val rows = (1..12).map { SessionRow(session("s$it", "Session $it"), SessionStatus.Idle) }
        var sections by mutableStateOf(listOf(SessionSectionView(null, "Other sessions", null, false, rows.take(11))))
        sessions({ sessionsState(sections) })
        rule.onAllNodes(androidx.compose.ui.test.hasTestTag(SESSIONS_SEARCH_FIELD)).assertCountEquals(0)
        sections = listOf(SessionSectionView(null, "Other sessions", null, false, rows))
        rule.onNodeWithTag(SESSIONS_SEARCH_FIELD).performTextInput("nothing like it")
        rule.onNodeWithText("No session titled \"nothing like it\"").assertIsDisplayed()
        rule.onNodeWithText("Show all").performClick()
        rule.onNodeWithText("Session 1").assertIsDisplayed()
    }

    @Test
    fun theSessionListSaysTheMachineOnlyWhenItDoesNotAnswer() {
        var reachability by mutableStateOf(Reachability.Reachable)
        var retries = 0
        val rows = listOf(SessionRow(session("s1", "Fix the parser"), SessionStatus.Working))
        sessions({ sessionsState(listOf(SessionSectionView(null, "Other sessions", null, false, rows)), reachability) }, onRetry = { retries++ })
        rule.onAllNodesWithText("Machine", useUnmergedTree = true).assertCountEquals(0)
        rule.onAllNodesWithText("Reachable", useUnmergedTree = true).assertCountEquals(0)
        reachability = Reachability.Unreachable
        rule.onNodeWithText("Studio is not answering. Last seen 5 min ago.", useUnmergedTree = true).assertIsDisplayed()
        rule.onNodeWithText("Retry", useUnmergedTree = true).performClick()
        rule.runOnIdle { assertEquals(1, retries) }
        reachability = Reachability.Connecting
        rule.onNodeWithText("Connecting to Studio…").assertIsDisplayed()
    }

    @Test
    fun theNewChatSheetIsTheCallersToCloseOnceItsSendHasStartedTheChat() {
        var composing by mutableStateOf(false)
        var text by mutableStateOf("")
        var sends = 0
        rule.setContent {
            ClaveTheme(Appearance.Dark) {
                SessionsScreen(
                    state = Samples.sessions(), onOpen = {}, onPickWorkspace = {}, onToggleGroup = { _, _ -> }, onRefresh = {}, onBack = {},
                    composer = Samples.composer(text),
                    composerActions = QuickComposerActions(
                        onTextChange = { text = it },
                        // The route's send: the session exists, so the sheet goes before the chat opens.
                        onSend = {
                            sends++
                            composing = false
                        },
                        onPickWorkspace = {}, onPickProfile = {}, onMoreOptions = {},
                    ),
                    composing = composing,
                    onComposing = { composing = it },
                )
            }
        }
        rule.onNodeWithText("New chat").performClick()
        rule.onNodeWithTag(QUICK_COMPOSER_FIELD).performTextInput("Fix the flaky test")
        rule.onNodeWithContentDescription("Send").performClick()
        rule.runOnIdle {
            assertEquals(1, sends)
            assertEquals(false, composing)
        }
        rule.onAllNodes(androidx.compose.ui.test.hasTestTag(QUICK_COMPOSER_FIELD)).assertCountEquals(0)
    }

    // ── the acts that cannot be undone ──

    private val studio = Samples.studio

    private class MachinesEvents {
        var signOuts = 0
        val forgotten = mutableListOf<String>()
        val removed = mutableListOf<String>()
        val added = mutableListOf<Pair<String, String>>()
    }

    private fun machines(state: () -> MachinesScreenState, events: MachinesEvents = MachinesEvents()): MachinesEvents {
        rule.setContent {
            ClaveTheme(Appearance.Dark) {
                MachinesScreen(
                    state = state(),
                    onSignIn = {}, onSignOut = { events.signOuts++ },
                    onAddAddress = { url, name, onAdded ->
                        events.added += url to name
                        onAdded()
                    },
                    onRenameAddress = { _, _ -> }, onRemoveAddress = { events.removed += it.url }, onRefresh = {},
                    onOpen = {}, onPair = {}, onMakeMain = {}, onForget = { events.forgotten += it.id }, onAppearance = {},
                )
            }
        }
        return events
    }

    @Test
    fun forgettingAMachineAsksFirstAndCancelForgetsNothing() {
        val events = machines({ Samples.machines() })
        rule.onNodeWithContentDescription("More about Studio").performClick()
        rule.onNodeWithText("Forget this machine").performClick()
        rule.onNodeWithText("Forget Studio?").assertIsDisplayed()
        rule.onNodeWithText(
            "This phone will no longer open Studio or get its notifications. To use it again, pair again and approve this phone on the Mac.",
        ).assertIsDisplayed()
        rule.onNodeWithText("Cancel").performClick()
        rule.onAllNodesWithText("Forget Studio?").assertCountEquals(0)
        rule.runOnIdle { assertTrue(events.forgotten.isEmpty()) }
        rule.onNodeWithContentDescription("More about Studio").performClick()
        rule.onNodeWithText("Forget this machine").performClick()
        rule.onNodeWithText("Forget this machine").performClick()
        rule.runOnIdle { assertEquals(listOf(studio.id), events.forgotten) }
    }

    @Test
    fun leavingAConfirmSheetByBackDoesNothingWhateverItAsked() {
        val events = machines({ Samples.machines() })
        // Forget this machine, left by the system's Back.
        rule.onNodeWithContentDescription("More about Studio").performClick()
        rule.onNodeWithText("Forget this machine").performClick()
        rule.onNodeWithText("Forget Studio?").assertIsDisplayed()
        Espresso.pressBack()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("Forget Studio?").fetchSemanticsNodes(atLeastOneRootRequired = false).isEmpty() }
        // Remove this address.
        rule.onNodeWithContentDescription("More about the address Team relay").performClick()
        rule.onNodeWithText("Remove this address").performClick()
        rule.onNodeWithText("Remove Team relay?").assertIsDisplayed()
        Espresso.pressBack()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("Remove Team relay?").fetchSemanticsNodes(atLeastOneRootRequired = false).isEmpty() }
        // Sign out.
        rule.onNodeWithText("Sign out").performClick()
        rule.onNodeWithText("Sign out?").assertIsDisplayed()
        Espresso.pressBack()
        rule.waitUntil(5_000) { rule.onAllNodesWithText("Sign out?").fetchSemanticsNodes(atLeastOneRootRequired = false).isEmpty() }
        rule.runOnIdle {
            assertTrue("Back forgot nothing: ${events.forgotten}", events.forgotten.isEmpty())
            assertTrue("Back removed nothing: ${events.removed}", events.removed.isEmpty())
            assertEquals("Back signed nobody out", 0, events.signOuts)
        }
        // The screen is as it was: the machine, the address and the account are all still listed.
        rule.onNodeWithText("Studio").assertIsDisplayed()
        rule.onNodeWithText("Team relay").assertIsDisplayed()
        rule.onNodeWithText("Ada Lovelace").assertIsDisplayed()
    }

    @Test
    fun aConfirmSheetsOwnDismissalNeverConfirms() {
        var confirmed = 0
        var dismissed = 0
        var open by mutableStateOf(true)
        rule.setContent {
            ClaveTheme(Appearance.Dark) {
                if (open) {
                    ConfirmSheet(
                        title = "Sign out?",
                        consequence = SIGN_OUT_CONSEQUENCE,
                        confirm = "Sign out",
                        onConfirm = { confirmed++ },
                        onDismiss = {
                            dismissed++
                            open = false
                        },
                    )
                }
            }
        }
        rule.onNodeWithText("Sign out?").assertIsDisplayed()
        // Cancel is a dismissal, and so is the system's Back: neither is the answer "yes".
        rule.onNodeWithText("Cancel").performClick()
        rule.runOnIdle {
            assertEquals(1, dismissed)
            assertEquals(0, confirmed)
        }
        open = true
        rule.onNodeWithText("Sign out?").assertIsDisplayed()
        Espresso.pressBack()
        rule.waitUntil(5_000) { !open }
        rule.runOnIdle {
            assertEquals(2, dismissed)
            assertEquals("Back confirmed nothing", 0, confirmed)
        }
        // The sheet's own button is the one way to confirm, and it does so once.
        open = true
        rule.onNodeWithText("Sign out").performClick()
        rule.runOnIdle { assertEquals(1, confirmed) }
    }

    @Test
    fun removingAnAddressAndSigningOutAskFirst() {
        val events = machines({ Samples.machines() })
        rule.onNodeWithContentDescription("More about the address Team relay").performClick()
        rule.onNodeWithText("Remove this address").performClick()
        rule.onNodeWithText("Remove Team relay?").assertIsDisplayed()
        rule.onNodeWithText(REMOVE_ADDRESS_CONSEQUENCE).assertIsDisplayed()
        rule.runOnIdle { assertTrue(events.removed.isEmpty()) }
        rule.onNodeWithText("Remove this address").performClick()
        rule.runOnIdle { assertEquals(listOf("https://relay.example"), events.removed) }

        rule.onNodeWithText("Sign out").performClick()
        rule.onNodeWithText("Sign out?").assertIsDisplayed()
        rule.onNodeWithText(SIGN_OUT_CONSEQUENCE).assertIsDisplayed()
        rule.onNodeWithText("Cancel").performClick()
        rule.runOnIdle { assertEquals(0, events.signOuts) }
        rule.onNodeWithText("Sign out").performClick()
        rule.onAllNodesWithText("Sign out")[1].performClick()
        rule.runOnIdle { assertEquals(1, events.signOuts) }
    }

    @Test
    fun anAddressIsAddedFromItsSheetWhichClosesOnceItIsKept() {
        val events = machines({ Samples.machines() })
        rule.onNodeWithText("Add an address").performClick()
        rule.onNodeWithContentDescription("Machine address").performTextInput("https://home.example")
        rule.onNodeWithContentDescription("Address name").performTextInput("Home")
        rule.onNodeWithText("Add address").performClick()
        rule.runOnIdle { assertEquals(listOf("https://home.example" to "Home"), events.added) }
        rule.onAllNodes(androidx.compose.ui.test.hasContentDescription("Machine address")).assertCountEquals(0)
    }

    @Test
    fun theDevelopmentSentenceIsADevelopmentBuildsOnly() {
        var development by mutableStateOf(false)
        val signedOut = AccountState(signedIn = false, name = null, email = null, signingIn = false, signingOut = false, lastFailure = null)
        machines({ MachinesScreenState(signedOut, emptyList(), loading = false, error = null, now = now, development = development) })
        rule.onNodeWithText("Sign in to see your own machines.").assertIsDisplayed()
        rule.onAllNodesWithText("development", substring = true).assertCountEquals(0)
        development = true
        rule.onNodeWithText("Sign in to see your own machines. This development build can also add a server below.").assertIsDisplayed()
    }

    // ── pairing ──

    @Test
    fun anApprovedPairingGoesOnByItselfAfterAMomentToReadIt() {
        var state by mutableStateOf<com.clave.core.devices.PairingState?>(Samples.pairing())
        var done = 0
        rule.setContent {
            ClaveTheme(Appearance.Dark) {
                PairingScreen(machineName = "Studio", state = state, now = now, onCancel = {}, onRetry = {}, onDone = { done++ }, onBack = {})
            }
        }
        rule.onNodeWithText("Expires in 4:05").assertIsDisplayed()
        rule.mainClock.autoAdvance = false
        state = com.clave.core.devices.PairingState.Approved(
            com.clave.core.devices.EnrollmentRecord(machineId = "studio", serverId = "srv", serverName = "Studio", deviceId = "d", pairedAt = now),
        )
        rule.mainClock.advanceTimeBy(300)
        rule.onNodeWithText("Paired with Studio.").assertIsDisplayed()
        rule.onAllNodesWithText("Continue").assertCountEquals(0)
        assertEquals("not before the pause", 0, done)
        rule.mainClock.advanceTimeBy(PAIRED_PAUSE_MS)
        rule.mainClock.autoAdvance = true
        rule.runOnIdle { assertEquals(1, done) }
    }
}
