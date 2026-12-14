package com.clave.ui.screens

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertHasNoClickAction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotDisplayed
import androidx.compose.ui.test.getBoundsInRoot
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.longClick
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.dp
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.clave.core.contract.AgentState
import com.clave.core.contract.Session
import com.clave.core.contract.Transport
import com.clave.ui.theme.ClaveTheme
import com.clave.ui.theme.Reachability
import com.clave.ui.theme.SessionStatus
import com.clave.ui.theme.ThemeName
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * A session's life from the phone on the screens (PRDCT-6331): the chat's More and a list's
 * long press open the session's actions; Close and a switch that would stop a turn ask first,
 * and only the confirm acts, once (Back and a dismissal do nothing); the account the session
 * runs on is not a choice; Resume on an ended chat; the limit notice's way on; the waiting
 * stack's count line, take-back and its scroll past four rows.
 */
@RunWith(AndroidJUnit4::class)
class SessionLifecycleUxTest {
    @get:Rule
    val rule = createComposeRule()

    private var shown by mutableStateOf(base())
    private var closes = 0
    private var resumes = 0
    private var accountReads = 0
    private val switches = mutableListOf<Pair<String, Boolean>>()
    private val takenBack = mutableListOf<String>()

    private fun base() = ChatScreenState(
        title = "Fix the parser",
        machineName = "Studio",
        provider = "claude",
        blocks = emptyList(),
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
        now = Samples.now,
        session = SessionTarget("s1", "Fix the parser", "Studio", switchable = true, working = false),
        accounts = AccountSwitchView(
            "claude",
            listOf(
                AccountChoice("acct-work", "Work", left = "12% left", current = true),
                AccountChoice("acct-play", "Play", left = "58% left"),
            ),
            currentKnown = true,
        ),
    )

    private fun show(state: ChatScreenState = base()) {
        shown = state
        rule.setContent {
            ClaveTheme(ThemeName.Dark) {
                ChatScreen(
                    state = shown,
                    onBack = {}, onRequests = {}, onLoadOlder = {}, onTextChange = {},
                    onSend = {}, onStop = {}, onPickPhotos = {}, onTakePhoto = {}, onPickDocuments = {},
                    onRemoveAttachment = {}, onAnswer = { _, _, _ -> }, onToggle = {},
                    onResend = {}, onDiscard = {}, onLink = {},
                    actions = ChatActions(
                        onCloseSession = { closes++ },
                        onResume = { resumes++ },
                        onOpenAccounts = { accountReads++ },
                        onSwitchAccount = { account, fromLimit -> switches += account.id to fromLimit },
                        onTakeBack = { takenBack += it },
                        onNewChat = {},
                    ),
                )
            }
        }
    }

    @Test
    fun closeAsksFirstAndOnlyTheConfirmClosesOnce() {
        show()
        rule.onNodeWithContentDescription("More").performClick()
        rule.onNodeWithText("Switch account").assertIsDisplayed()
        rule.onNodeWithText("Close session").performClick()
        rule.onNodeWithText("Close Fix the parser?").assertIsDisplayed()
        rule.onNodeWithText("The agent stops on Studio and its tab closes there too.").assertIsDisplayed()
        // Back leaves the question unanswered: nothing is closed.
        Espresso.pressBack()
        rule.onNodeWithText("Close Fix the parser?").assertDoesNotExist()
        rule.onNodeWithText("Cancel").assertDoesNotExist()
        rule.runOnIdle { assertEquals(0, closes) }

        rule.onNodeWithContentDescription("More").performClick()
        rule.onNodeWithText("Close session").performClick()
        rule.onNodeWithText("Cancel").performClick()
        rule.runOnIdle { assertEquals(0, closes) }

        rule.onNodeWithContentDescription("More").performClick()
        rule.onNodeWithText("Close session").performClick()
        // The confirm button carries the act's own name, beside the question's title.
        rule.onAllNodesWithText("Close session")[0].assertIsDisplayed()
        rule.onNodeWithText("Close Fix the parser?").assertIsDisplayed()
        rule.onAllNodesWithText("Close session").fetchSemanticsNodes().let { assertEquals("the menu gave way to the question", 1, it.size) }
        rule.onNodeWithText("Close session").performClick()
        rule.runOnIdle { assertEquals(1, closes) }
        rule.onNodeWithText("Close Fix the parser?").assertDoesNotExist()
        assertEquals(0, accountReads)
    }

    @Test
    fun whileItClosesTheHeaderSpinsAndOffersNothingTwice() {
        show(base().copy(session = base().session!!.copy(busy = SessionBusy.Closing)))
        rule.onNodeWithContentDescription("More").assertDoesNotExist()
        rule.onNodeWithContentDescription("Closing the session").assertIsDisplayed()
    }

    @Test
    fun aSwitchOnAnIdleSessionGoesAtOnceAndTheCurrentAccountIsNoChoice() {
        show()
        rule.onNodeWithContentDescription("More").performClick()
        rule.onNodeWithText("Switch account").performClick()
        rule.runOnIdle { assertEquals("the sheet asked for the accounts once", 1, accountReads) }
        rule.onNodeWithText("Current").assertIsDisplayed()
        rule.onNodeWithText("Work").assertHasNoClickAction()
        rule.onNodeWithText("Work").performClick()
        rule.runOnIdle { assertTrue("the current account is not a choice", switches.isEmpty()) }
        rule.onNodeWithText("Play").performClick()
        rule.runOnIdle { assertEquals(listOf("acct-play" to false), switches) }
        rule.onNodeWithText("Switch to Play?").assertDoesNotExist()
    }

    @Test
    fun aSwitchThatWouldStopATurnAsksFirstAndADismissalSwitchesNothing() {
        show(base().copy(working = true, status = SessionStatus.Working, session = base().session!!.copy(working = true)))
        rule.onNodeWithContentDescription("More").performClick()
        rule.onNodeWithText("Switch account").performClick()
        rule.onNodeWithText("Play").performClick()
        rule.onNodeWithText("Switch to Play?").assertIsDisplayed()
        rule.onNodeWithText("The running turn stops and the conversation continues on Play.").assertIsDisplayed()
        Espresso.pressBack()
        rule.onNodeWithText("Switch to Play?").assertDoesNotExist()
        rule.runOnIdle { assertTrue(switches.isEmpty()) }

        rule.onNodeWithContentDescription("More").performClick()
        rule.onNodeWithText("Switch account").performClick()
        rule.onNodeWithText("Play").performClick()
        rule.onNodeWithText("Switch account").performClick()
        rule.runOnIdle { assertEquals(listOf("acct-play" to false), switches) }
    }

    @Test
    fun anUnknownCurrentAccountIsSaidAndNoneIsMarked() {
        show(base().copy(accounts = AccountSwitchView("claude", listOf(AccountChoice("acct-work", "Work"), AccountChoice("acct-play", "Play")))))
        rule.onNodeWithContentDescription("More").performClick()
        rule.onNodeWithText("Switch account").performClick()
        rule.onNodeWithText("The phone does not know which account this session runs on now.").assertIsDisplayed()
        rule.onNodeWithText("Current").assertDoesNotExist()
    }

    @Test
    fun aSessionWithoutAccountsOffersOnlyTheClose() {
        show(base().copy(provider = "pi", session = base().session!!.copy(switchable = false)))
        rule.onNodeWithContentDescription("More").performClick()
        rule.onNodeWithText("Close session").assertIsDisplayed()
        rule.onNodeWithText("Switch account").assertDoesNotExist()
    }

    @Test
    fun anEndedChatOffersResumeBesideANewChat() {
        show(base().copy(ended = true, exitCode = 0, canResume = true, workspaceName = "clave", status = SessionStatus.Finished))
        rule.onNodeWithText("This session has ended (exit 0)", useUnmergedTree = true).assertIsDisplayed()
        rule.onNodeWithText("Resume").performClick()
        rule.runOnIdle { assertEquals(1, resumes) }
        rule.onNodeWithText("New chat in clave").assertIsDisplayed()

        // A terminal is the Mac's to resume: no Resume.
        rule.runOnIdle { shown = shown.copy(canResume = false) }
        rule.onNodeWithText("Resume").assertDoesNotExist()
        rule.onNodeWithText("New chat in clave").assertIsDisplayed()
    }

    @Test
    fun theLimitNoticeLeadsToTheSwitchThatSendsTheRefusedMessageAgain() {
        show(base().copy(limit = LimitNoticeView("Work hit its limit", "Fable limit · Back in 2 h 05")))
        rule.onNodeWithText("Work hit its limit").assertIsDisplayed()
        rule.onNodeWithText("Fable limit · Back in 2 h 05").assertIsDisplayed()
        rule.onNodeWithText("Continue on another account").performClick()
        rule.runOnIdle { assertEquals(1, accountReads) }
        rule.onNodeWithText("Play").performClick()
        rule.runOnIdle { assertEquals(listOf("acct-play" to true), switches) }

        rule.runOnIdle { shown = shown.copy(limit = LimitNoticeView("Work hit its limit", canSwitch = false)) }
        rule.onNodeWithText("Continue on another account").assertDoesNotExist()
    }

    @Test
    fun aLimitSwitchThatAsksFirstStillSendsTheRefusedMessageAgain() {
        show(
            base().copy(
                working = true,
                status = SessionStatus.Working,
                session = base().session!!.copy(working = true),
                limit = LimitNoticeView("Work hit its limit", "Back in 2 h 05"),
            ),
        )
        rule.onNodeWithText("Continue on another account").performClick()
        rule.onNodeWithText("Play").performClick()
        rule.onNodeWithText("Switch to Play?").assertIsDisplayed()
        rule.onNodeWithText("Switch account").performClick()
        rule.runOnIdle { assertEquals(listOf("acct-play" to true), switches) }
    }

    private fun rows(n: Int) = (1..n).map { WaitingRowView("w$it", "Message $it", "Message $it\nwith its second line") }

    @Test
    fun theWaitingStackCountsTakesBackAndOpensARowWhole() {
        show(base().copy(waiting = WaitingStackView("2 messages waiting · Sent when this turn ends", rows(2))))
        rule.onNodeWithText("2 messages waiting · Sent when this turn ends").assertIsDisplayed()
        rule.onNodeWithText("Message 2").performClick()
        rule.onNodeWithText("Message 2\nwith its second line").assertIsDisplayed()
        rule.onAllNodesWithText("Withdraw")[1].performClick()
        rule.runOnIdle { assertEquals(listOf("w2"), takenBack) }
        rule.onAllNodesWithText("Withdraw")[0].performClick()
        rule.runOnIdle { assertEquals(listOf("w2", "w1"), takenBack) }
    }

    @Test
    fun pastFourRowsTheStackScrollsInsideAndStaysUnderAThird() {
        show(base().copy(waiting = WaitingStackView("7 messages waiting · Sent when this turn ends", rows(7))))
        val list = rule.onNodeWithTag(WAITING_LIST)
        val height = list.getBoundsInRoot().let { it.bottom - it.top }
        assertTrue("four rows at most are shown at once: $height", height <= 44.dp * 4 + 1.dp)
        rule.onNodeWithText("Message 1").assertIsDisplayed()
        rule.onNodeWithText("Message 7").assertIsNotDisplayed()
        list.performScrollToNode(hasText("Message 7"))
        rule.onNodeWithText("Message 7").assertIsDisplayed()
        rule.onNodeWithText("7 messages waiting · Sent when this turn ends").assertIsDisplayed()
    }

    private fun listed(id: String, title: String, state: AgentState = AgentState.Idle, transport: Transport = Transport.Events) = Session(
        id = id, provider = "claude", transport = transport, cwd = "/Users/ada/code/clave", windowKey = "main",
        state = state, createdAt = Samples.now, adapterId = "claude", title = title,
    )

    @Test
    fun aLongPressOnASessionRowOpensTheSameActionsAndConfirmClosesOnce() {
        val closed = mutableListOf<String>()
        val terminal = listed("t1", "Build watcher", transport = Transport.Pty)
        rule.setContent {
            ClaveTheme(ThemeName.Dark) {
                SessionsScreen(
                    Samples.sessions().copy(
                        sections = listOf(
                            SessionSectionView(
                                null, "Other sessions", null, false,
                                listOf(SessionRow(listed("s1", "Fix the parser"), SessionStatus.Idle), SessionRow(terminal, SessionStatus.Idle)),
                            ),
                        ),
                    ),
                    onOpen = {}, onPickWorkspace = {}, onToggleGroup = { _, _ -> }, onRefresh = {}, onBack = {},
                    sessionActions = SessionActionsHost(machineName = "Studio", onClose = { closed += it.id }),
                )
            }
        }
        rule.onNodeWithText("Build watcher").performTouchInput { longClick() }
        rule.onNodeWithText("Close session").performClick()
        rule.onNodeWithText("Close Build watcher?").assertIsDisplayed()
        Espresso.pressBack()
        rule.runOnIdle { assertTrue(closed.isEmpty()) }
        rule.onNodeWithText("Build watcher").performTouchInput { longClick() }
        rule.onNodeWithText("Close session").performClick()
        rule.onNodeWithText("Close session").performClick()
        rule.runOnIdle { assertEquals("a terminal can be closed too, once", listOf("t1"), closed) }
    }

    @Test
    fun aRowWhoseSessionIsClosingSpinsInPlaceOfItsState() {
        rule.setContent {
            ClaveTheme(ThemeName.Dark) {
                SessionsScreen(
                    Samples.sessions().copy(
                        sections = listOf(SessionSectionView(null, "Other sessions", null, false, listOf(SessionRow(listed("s1", "Fix the parser"), SessionStatus.Idle)))),
                    ),
                    onOpen = {}, onPickWorkspace = {}, onToggleGroup = { _, _ -> }, onRefresh = {}, onBack = {},
                    sessionActions = SessionActionsHost(machineName = "Studio", busy = mapOf("s1" to SessionBusy.Closing)),
                )
            }
        }
        rule.onNodeWithText("Idle").assertDoesNotExist()
    }

    @Test
    fun aLongPressOnHomeOpensTheActionsToo() {
        val closed = mutableListOf<String>()
        rule.setContent {
            ClaveTheme(ThemeName.Dark) {
                HomeScreen(
                    Samples.home(), onTextChange = {}, onSend = {}, onPickWorkspace = {}, onPickProfile = {}, onMoreOptions = {},
                    onOpenSession = {}, onAllSessions = {}, onRequests = {}, onLimits = {}, onSettings = {}, onSwitchMachine = {}, onRefresh = {},
                    sessionActions = SessionActionsHost(machineName = "Studio", onClose = { closed += it.id }),
                )
            }
        }
        val first = Samples.home().recent!!.first().session
        rule.onNodeWithText(sessionTitle(first)).performTouchInput { longClick() }
        rule.onNodeWithTag(SESSION_ACTIONS).assertIsDisplayed()
        rule.onNodeWithText("Close session").performClick()
        rule.onNodeWithText("Close session").performClick()
        rule.runOnIdle { assertEquals(listOf(first.id), closed) }
    }
}
