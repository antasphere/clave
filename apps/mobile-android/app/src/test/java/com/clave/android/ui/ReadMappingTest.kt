package com.clave.android.ui

import com.clave.core.chat.Action
import com.clave.core.chat.Conversation
import com.clave.core.chat.Entry
import com.clave.core.chat.FILE_LINES
import com.clave.core.chat.FileLink
import com.clave.core.chat.emptyConversation
import com.clave.core.chat.reduceConversation
import com.clave.core.contract.AgentState
import com.clave.core.contract.BackgroundTask
import com.clave.core.contract.BackgroundTaskKind
import com.clave.core.contract.FileText
import com.clave.core.contract.SessionEvent
import com.clave.core.transport.ServerError
import com.clave.ui.screens.FileContent
import com.clave.ui.theme.SessionStatus
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The read-in-depth screens' mapping (PRDCT-6332): a subagent's screen, a work card's way to it, a file's read. */
class ReadMappingTest {
    private fun run(vararg events: SessionEvent): Conversation =
        events.fold(emptyConversation) { c, e -> reduceConversation(c, Action.Event(e, at = 1)) }

    private val launch = SessionEvent.ToolCall("call-a", "Agent", Json.parseToJsonElement("""{"description":"Read the parser"}"""))
    private val work = arrayOf(
        launch,
        SessionEvent.UserMessage(text = "Read the parser and report", parent = "call-a"),
        SessionEvent.ToolCall("t1", "Read", Json.parseToJsonElement("""{"file_path":"src/Parser.kt"}"""), parent = "call-a"),
        SessionEvent.ToolResult("t1", Json.parseToJsonElement("\"fun parse()\""), parent = "call-a"),
        SessionEvent.AssistantText("It stops one token short.", true, parent = "call-a"),
    )

    @Test
    fun aRunningSubagentIsNamedByItsCallAndShowsItsOwnTranscript() {
        val state = subagentState(run(*work), "call-a", "Studio", now = 10)
        assertEquals("Read the parser", state.title)
        assertEquals(SessionStatus.Working, state.status)
        assertEquals("Working", state.statusWords)
        assertEquals(1, state.steps)
        assertEquals(listOf("User", "ToolGroup", "Assistant"), state.blocks.map { it::class.simpleName })
        assertEquals(state.blocks.size, state.keys.size)
    }

    @Test
    fun aSubagentIsFinishedOnceItsCallAnswersAndFailedWhenItFailed() {
        val done = run(*work, SessionEvent.ToolResult("call-a", Json.parseToJsonElement("\"report\"")))
        assertEquals(SessionStatus.Finished, subagentState(done, "call-a", null, 0).status)
        val failed = run(*work, SessionEvent.ToolResult("call-a", Json.parseToJsonElement("\"boom\""), error = true))
        assertEquals("Failed", subagentState(failed, "call-a", null, 0).statusWords)
        // A conversation that ended runs nothing, whatever its last word on the call.
        val ended = reduceConversation(run(*work), Action.Exit(0))
        assertEquals(SessionStatus.Finished, subagentState(ended, "call-a", null, 0).status)
    }

    @Test
    fun aBackgroundAgentIsNamedByItsCardAndRunsWhileItIsUp() {
        val task = BackgroundTask("task-1", BackgroundTaskKind.Agent, "Audit the tests", toolUseId = "call-a", startedAt = 1)
        val c = run(*work, SessionEvent.ToolResult("call-a", null), SessionEvent.BackgroundTasks(listOf(task)))
        val state = subagentState(c, "call-a", null, 0)
        assertEquals("Audit the tests", state.title)
        assertEquals(SessionStatus.Working, state.status)
        assertEquals("call-a", workCards(c).single().logId)
    }

    @Test
    fun aSubagentNothingIsHeldOfIsNamedAndEmpty() {
        val state = subagentState(emptyConversation, "call-z", null, 0)
        assertEquals("Subagent", state.title)
        assertTrue(state.blocks.isEmpty())
    }

    @Test
    fun aShellCardOpensNoConversation() {
        val shell = BackgroundTask("sh-1", BackgroundTaskKind.Shell, "npm test", command = "npm test", startedAt = 1)
        assertEquals(null, workCards(run(SessionEvent.BackgroundTasks(listOf(shell)))).single().logId)
    }

    private val link = FileLink("/Users/ada/code/clave", "docs/plan.md", "docs/plan.md")

    @Test
    fun aTextFileIsCutToWhatAPhoneLaysOut() {
        val long = (1..FILE_LINES + 5).joinToString("\n") { "line $it" }
        val content = fileContentOf(link, Result.success(FileText(long, truncated = false, size = long.length.toLong(), binary = false)))
        content as FileContent.Text
        assertTrue(content.markdown)
        assertEquals(FILE_LINES, content.excerpt.lines)
        assertTrue(content.excerpt.cut)
        val small = fileContentOf(FileLink("/r", "a.kt", "a.kt"), Result.success(FileText("val a = 1\n", false, 10, false))) as FileContent.Text
        assertEquals(false, small.markdown)
        assertEquals(false, small.excerpt.cut)
    }

    @Test
    fun aBinaryFileOrARefusedReadSaysSo() {
        assertEquals(FileContent.Binary, fileContentOf(link, Result.success(FileText("", false, 3, binary = true))))
        val refused = ServerError(ServerError.Kind.Refused, "File is outside the requested directory.", 422)
        assertEquals(FileContent.Failed("File is outside the requested directory."), fileContentOf(link, Result.failure(refused)))
    }

    @Test
    fun theTranscriptOfTheChatHoldsNoneOfTheSubagentsWork() {
        val c = run(*work)
        assertEquals(listOf("Tool"), c.entries.map { it::class.simpleName })
        assertTrue((c.entries.single() as Entry.Tool).id == "call-a")
        assertEquals(AgentState.Idle, c.state)
    }
}
