package com.clave.ui.screens

import androidx.compose.ui.graphics.Color
import com.clave.core.contract.AgentState
import com.clave.core.contract.Session
import com.clave.core.contract.Transport
import com.clave.ui.theme.SessionStatus
import com.clave.ui.theme.groupColorOf
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ShellFormatTest {
    private val now = 1_800_000_000_000L
    private val min = 60_000L
    private val hour = 60 * min
    private val day = 24 * hour

    @Test
    fun resetsInSaysMinutesHoursAndDays() {
        assertNull(resetsIn(null, now))
        assertEquals("resets soon", resetsIn(now - 1, now))
        assertEquals("resets in 1 min", resetsIn(now + 10_000, now))
        assertEquals("resets in 12 min", resetsIn(now + 12 * min, now))
        assertEquals("resets in 2 h", resetsIn(now + 2 * hour, now))
        assertEquals("resets in 2 h 05", resetsIn(now + 2 * hour + 5 * min, now))
        assertEquals("resets in 3 d 4 h", resetsIn(now + 3 * day + 4 * hour, now))
        assertEquals("resets in 1 d", resetsIn(now + day, now))
        assertEquals("resets on the day", resetsIn(now + 9 * day, now) { "on the day" })
    }

    @Test
    fun backInSaysWhenAnAccountThatHitItsLimitComesBack() {
        assertNull(backIn(null, now))
        assertEquals("Back soon", backIn(now - 1, now))
        assertEquals("Back in 2 h 05", backIn(now + 2 * hour + 5 * min, now))
        assertEquals("Back in 3 d 4 h", backIn(now + 3 * day + 4 * hour, now))
        assertEquals("Back on the day", backIn(now + 9 * day, now) { "on the day" })
    }

    @Test
    fun theQuestionsBeforeACloseAndASwitchNameWhatFollows() {
        assertEquals("Close Fix the build?", closeTitle("Fix the build"))
        assertEquals("The agent stops on Studio Mac and its tab closes there too.", closeConsequence("Studio Mac"))
        assertEquals("The agent stops on the machine and its tab closes there too.", closeConsequence(null))
        assertEquals("Switch to Play?", switchTitle("Play"))
        assertEquals("The running turn stops and the conversation continues on Play.", switchConsequence("Play"))
        assertEquals("Exhausted · resets in 1 h", accountLine(AccountChoice("a", "Work", left = "0% left", exhausted = true, resets = "resets in 1 h")))
        assertEquals("58% left", accountLine(AccountChoice("a", "Play", left = "58% left")))
        assertNull(accountLine(AccountChoice("a", "New")))
    }

    @Test
    fun updatedAgoSaysHowOldARead() {
        assertNull(updatedAgo(null, now))
        assertEquals("updated just now", updatedAgo(now - 30_000, now))
        assertEquals("updated 4 min ago", updatedAgo(now - 4 * min, now))
        assertEquals("updated 3 h ago", updatedAgo(now - 3 * hour, now))
        assertEquals("updated at noon", updatedAgo(now - 2 * day, now) { "noon" })
    }

    @Test
    fun percentagesAreRoundedAndBounded() {
        assertEquals("58% left", percentLeft(42.4))
        assertEquals("100% left", percentLeft(-3.0))
        assertEquals("0% left", percentLeft(101.0))
    }

    @Test
    fun aLimitChipSaysExhaustedOrWhatIsLeft() {
        val chip = LimitChip("claude", "Work", 97.0, now + 12 * min, exhausted = true)
        assertEquals("Exhausted · resets in 12 min", limitLine(chip, now))
        assertEquals("58% left", limitLine(chip.copy(usedPercentage = 42.0, resetsAt = null, exhausted = false), now))
        assertEquals("No usage read yet", limitLine(chip.copy(usedPercentage = null), now))
        assertEquals("Token refused", limitLine(chip.copy(usedPercentage = null, note = "Token refused"), now))
    }

    private fun session(transport: Transport) = Session(
        id = "s", provider = "claude", transport = transport, cwd = "/a/clave", windowKey = "w",
        state = AgentState.Idle, createdAt = 1, adapterId = "a", title = "T",
    )

    @Test
    fun timeAgoSaysMinutesHoursDaysThenTheDate() {
        assertNull(timeAgo(null, now))
        assertNull(timeAgo(0, now))
        assertEquals("just now", timeAgo(now - 20_000, now))
        assertEquals("5 min ago", timeAgo(now - 5 * min, now))
        assertEquals("2 h ago", timeAgo(now - 2 * hour - 30 * min, now))
        assertEquals("3 d ago", timeAgo(now - 3 * day, now))
        assertEquals("the day", timeAgo(now - 9 * day, now) { "the day" })
        assertEquals("Last seen 5 min ago.", lastSeenLine(now - 5 * min, now))
        assertNull(lastSeenLine(null, now))
    }

    @Test
    fun aMachineThatDoesNotAnswerIsNamedWithWhenItWasLastHeard() {
        assertEquals("Studio is not answering. Last seen 5 min ago.", notAnswering("Studio", now - 5 * min, now))
        assertEquals("The machine is not answering.", notAnswering(null, null, now))
        assertEquals("Connecting to Studio…", connectingTo("Studio"))
    }

    @Test
    fun aRecentRowSaysWhereItIsAndWhenItWasLastActive() {
        assertEquals("clave · Auth · 5 min ago", recentSubtitle(RecentRow(session(Transport.Events), SessionStatus.Idle, "clave", "Auth", now - 5 * min), now))
        assertEquals("claude", recentSubtitle(RecentRow(session(Transport.Events), SessionStatus.Idle, null, null), now))
        // A terminal says first that it stays on the Mac.
        assertEquals("On the Mac only · clave", recentSubtitle(RecentRow(session(Transport.Pty), SessionStatus.Idle, "clave", null), now))
        assertEquals("1 request waiting", requestsWaiting(1))
        assertEquals("3 requests waiting", requestsWaiting(3))
    }

    @Test
    fun theRequestsNoListedSessionAccountsForAreSaidAsMore() {
        assertEquals("2 requests waiting", otherRequestsWaiting(2, listed = false))
        assertEquals("1 more request waiting", otherRequestsWaiting(1, listed = true))
        assertEquals("2 more requests waiting", otherRequestsWaiting(2, listed = true))
    }

    @Test
    fun aSessionThatNeedsThePersonSaysWhatItWaitsFor() {
        val waiting = NeedsYouRow(session(Transport.Events), SessionStatus.Waiting)
        assertEquals("Run ./gradlew test", needsYouLine(waiting.copy(line = "Run ./gradlew test")))
        assertEquals("Waiting for you", needsYouLine(waiting))
        assertEquals("Stopped on an error", needsYouLine(waiting.copy(status = SessionStatus.Error, line = " ")))
    }

    @Test
    fun aSessionRowNamesItsWorkspaceOnlyInTheAllViewAndNeverRepeatsIt() {
        val row = SessionRow(session(Transport.Events), SessionStatus.Idle, workspaceName = "notes", at = now - 5 * min)
        // All workspaces: the workspace, then the folder, since its name says something else.
        assertEquals("claude · notes · clave · 5 min ago", sessionSubtitle(row, filteredTo = null, now = now))
        // Filtered to "notes": the header and the chip already say it.
        assertEquals("claude · clave · 5 min ago", sessionSubtitle(row, filteredTo = "notes", now = now))
        // The folder is the workspace's own: once is enough, whatever the case.
        assertEquals("claude · 5 min ago", sessionSubtitle(row, filteredTo = "Clave", now = now))
        assertEquals("claude · clave · 5 min ago", sessionSubtitle(row.copy(workspaceName = "clave"), filteredTo = null, now = now))
        // Without a clock the row says no time.
        assertEquals("claude · clave", sessionSubtitle(row, filteredTo = "notes", now = 0))
    }

    @Test
    fun aWaitingSessionRowSaysWhatItWaitsForFirstAndATerminalWhereItIsUsed() {
        val row = SessionRow(session(Transport.Events), SessionStatus.Waiting, at = now - min, waitingFor = "Run ./gradlew test")
        assertEquals("Run ./gradlew test\nclaude · clave · 1 min ago", sessionSubtitle(row, filteredTo = null, now = now))
        val terminal = SessionRow(session(Transport.Pty), SessionStatus.Idle, workspaceName = "notes")
        assertEquals("Terminal · notes · clave · On the Mac only", sessionSubtitle(terminal, filteredTo = null, now = now))
        assertEquals("Terminal · On the Mac only", sessionSubtitle(terminal, filteredTo = "clave", now = now))
    }

    private fun titled(id: String, title: String, status: SessionStatus, waitingFor: String? = null) = SessionRow(
        Session(id = id, provider = "claude", transport = Transport.Events, cwd = "/a/clave", windowKey = "w", state = AgentState.Idle, createdAt = 1, adapterId = "a", title = title),
        status,
        waitingFor = waitingFor,
    )

    private val sections = listOf(
        SessionSectionView("g1", "Parser", "blue", collapsed = true, rows = listOf(titled("s1", "Fix the parser", SessionStatus.Working), titled("s2", "Review the parser", SessionStatus.Waiting))),
        SessionSectionView(null, "Other sessions", null, collapsed = false, rows = listOf(titled("s3", "Notes", SessionStatus.Idle), titled("s4", "Migrate", SessionStatus.Error), titled("s5", "Release", SessionStatus.Working, waitingFor = "Run tests"))),
    )

    private fun ids(list: List<SessionSectionView>) = list.map { s -> s.rows.map { it.session.id } }

    @Test
    fun theFilterKeepsTheSessionsThatNeedThePersonOrTheOnesAtWork() {
        assertEquals(sections, visibleSections(sections, SessionFilter.All, ""))
        // Waiting, stopped on an error, or with a request of its own pending whatever its state.
        assertEquals(listOf(listOf("s2"), listOf("s4", "s5")), ids(visibleSections(sections, SessionFilter.NeedsYou, "")))
        assertEquals(listOf(listOf("s1"), listOf("s5")), ids(visibleSections(sections, SessionFilter.Working, "")))
        // What was asked for is never behind a fold.
        assertEquals(listOf(false, false), visibleSections(sections, SessionFilter.NeedsYou, "").map { it.collapsed })
        assertEquals(listOf(true, false), visibleSections(sections, SessionFilter.All, "").map { it.collapsed })
    }

    @Test
    fun theListNeverHoldsAGroupOrASessionTwice() {
        val twice = listOf(
            SessionSectionView("g1", "Parser", "blue", collapsed = false, rows = listOf(titled("s1", "One", SessionStatus.Idle), titled("s1", "One", SessionStatus.Idle))),
            SessionSectionView(null, "Other sessions", null, collapsed = false, rows = listOf(titled("s2", "Two", SessionStatus.Idle))),
            // The same group id again, with a session listed already and a new one.
            SessionSectionView("g1", "Parser", "blue", collapsed = false, rows = listOf(titled("s2", "Two", SessionStatus.Idle), titled("s3", "Three", SessionStatus.Idle))),
            SessionSectionView("g2", "Empty once deduplicated", null, collapsed = false, rows = listOf(titled("s3", "Three", SessionStatus.Idle))),
        )
        val clean = withoutDuplicates(twice)
        assertEquals(listOf("g1", null), clean.map { it.groupId })
        assertEquals(listOf(listOf("s1", "s3"), listOf("s2")), ids(clean))
        // Every key the list draws with is used once.
        val keys = clean.map(::sectionKeyOf) + clean.flatMap { s -> s.rows.map { "session:${it.session.id}" } }
        assertEquals(keys.distinct(), keys)
        // A group whose id spells the old key of the ungrouped section is still its own.
        assertEquals("group:other", sectionKeyOf(SessionSectionView("other", "Other", null, false, emptyList())))
        assertEquals("ungrouped", sectionKeyOf(SessionSectionView(null, "Other sessions", null, false, emptyList())))
        assertEquals(sections, withoutDuplicates(sections))
    }

    @Test
    fun theSearchMatchesEveryWordOfTheTitleWhateverTheCase() {
        assertEquals(listOf(listOf("s1", "s2")), ids(visibleSections(sections, SessionFilter.All, "PARSER")))
        assertEquals(listOf(listOf("s2")), ids(visibleSections(sections, SessionFilter.All, " parser  review ")))
        assertEquals(listOf(listOf("s1")), ids(visibleSections(sections, SessionFilter.Working, "parser")))
        assertEquals(emptyList<List<String>>(), ids(visibleSections(sections, SessionFilter.All, "nothing like it")))
        assertEquals("No session titled \"nothing\"", nothingMatches(SessionFilter.All, " nothing "))
        assertEquals("No session needs you", nothingMatches(SessionFilter.NeedsYou, ""))
        assertEquals("No session is working", nothingMatches(SessionFilter.Working, ""))
    }

    @Test
    fun groupColoursResolveTheDesktopNamesAndHex() {
        assertEquals(Color(0xFF5E6AD2), groupColorOf("blue"))
        assertEquals(Color(0xFF112233), groupColorOf("#112233"))
        assertNull(groupColorOf("mauve"))
        assertNull(groupColorOf("#12"))
        assertNull(groupColorOf(null))
    }
}
