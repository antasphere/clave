package com.clave.android

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.clave.android.fake.FakeMachineServer
import com.clave.android.ui.PATH_COPIED
import com.clave.core.state.LAST_MACHINE_KEY
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.RuleChain
import org.junit.runner.RunWith

/**
 * A file the agent names (PRDCT-6332), in the composed app against the stand-in machine: a link
 * to a file of the chat's working folder opens the file screen on one `GET /files/read`, read
 * from that folder, at the line the link names; a read the machine refuses says the machine's
 * sentence and offers the path to copy, as an unopenable link always did.
 */
@RunWith(AndroidJUnit4::class)
class ReadInDepthFlowTest {
    private val server = FakeMachineServer(TOKEN)
    private val nonce = Integer.toHexString((System.nanoTime() and 0xffffff).toInt())
    private val machineName = "$SHELL_STAND_IN$nonce"
    private lateinit var machineId: String
    private val rule = createAndroidComposeRule<MainActivity>()

    private val start = ShellStart { owner ->
        machineId = owner.store.addDeveloperMachine(server.url, TOKEN, machineName).id
        owner.kv.set(LAST_MACHINE_KEY, machineId)
    }

    @get:Rule
    val chain: RuleChain = RuleChain.outerRule(start).around(rule)

    @After
    fun cleanUp() = server.close()

    private fun shown(text: String, substring: Boolean = false): Boolean =
        rule.onAllNodesWithText(text, substring = substring, useUnmergedTree = true).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty()

    private fun waitForText(text: String, substring: Boolean = false) = rule.waitUntil("the text \"$text\"", SHELL_WAIT_MS) { shown(text, substring) }

    private fun reads() = server.requests.filter { "${it.method} ${it.path}" == "GET /files/read" }

    private fun openChatFromHome() {
        waitForText("Echo chat")
        rule.onAllNodesWithText("Echo chat")[0].performClick()
        waitForText("Hello back.")
        rule.waitUntil("the chat subscribed", SHELL_WAIT_MS) { server.subscribers > 0 }
    }

    /** Opens the link named [words] in the paragraph holding them, as TalkBack's action and a tap both do. */
    private fun openLink(words: String) {
        waitForText(words, substring = true)
        val paragraph = rule.onAllNodesWithText(words, substring = true, useUnmergedTree = true).fetchSemanticsNodes().first {
            it.config.getOrNull(SemanticsActions.CustomActions).orEmpty().any { action -> action.label == "Open $words" }
        }
        val action = paragraph.config[SemanticsActions.CustomActions].first { it.label == "Open $words" }
        rule.runOnIdle { action.action() }
    }

    @Test
    fun aFileLinkOpensTheFileScreenOnOneReadFromTheChatsFolder() {
        server.serveFile("docs/plan.md", "# The plan\n\nShip the parser fix.\n")
        openChatFromHome()
        server.say("See [the plan](docs/plan.md:3) first.")
        openLink("the plan")

        waitForText("plan.md")
        // A line named: the source, at its line.
        waitForText("Ship the parser fix.", substring = true)
        rule.waitForIdle()
        assertEquals("one read", 1, reads().size)
        val query = java.net.URLDecoder.decode(reads().single().query.orEmpty(), "UTF-8")
        assertTrue("read from the chat's working folder: $query", query.contains("root=/tmp/scratch"))
        assertTrue("the path as the link named it: $query", query.contains("path=docs/plan.md"))
        // Drawn, then its source, without reading again.
        rule.onNodeWithText("Rendered").performClick()
        waitForText("The plan")
        rule.onNodeWithText("Source").performClick()
        waitForText("# The plan", substring = true)
        rule.waitForIdle()
        assertEquals("still one read", 1, reads().size)
    }

    @Test
    fun aFileOutsideTheChatsFolderIsReadOnlyOnceThePersonSaysOpen() {
        server.serveFile("/etc/hosts", "127.0.0.1 localhost\n")
        openChatFromHome()
        server.say("The machine's names are in [the hosts file](/etc/hosts).")
        openLink("the hosts file")

        waitForText("Open this file from", substring = true)
        waitForText("/etc/hosts")
        rule.waitForIdle()
        assertEquals("nothing read before the person decides", 0, reads().size)
        rule.onNodeWithText("Cancel").performClick()
        rule.waitUntil("the question gone", SHELL_WAIT_MS) { !shown("Open this file from", substring = true) }
        rule.waitForIdle()
        assertEquals("Cancel reads nothing", 0, reads().size)

        openLink("the hosts file")
        waitForText("Open this file from", substring = true)
        rule.onNodeWithText("Open").performClick()
        waitForText("127.0.0.1 localhost", substring = true)
        rule.waitForIdle()
        assertEquals("Open reads once", 1, reads().size)
        val query = java.net.URLDecoder.decode(reads().single().query.orEmpty(), "UTF-8")
        assertTrue("read from its own folder: $query", query.contains("root=/etc") && query.contains("path=/etc/hosts"))
    }

    @Test
    fun aLinkInsideAFileIsJudgedAgainstTheSessionsFolderNotTheFiles() {
        server.serveFile("docs/plan.md", "# The plan\n\nSee [the parser](../src/Parser.kt) first.\n")
        server.serveFile("src/Parser.kt", "fun parse() = Unit\n")
        openChatFromHome()
        server.say("Read [the plan](docs/plan.md).")
        openLink("the plan")
        waitForText("plan.md")
        // From docs/, ../src/Parser.kt climbs out of the file's folder but stays in the session's: it opens.
        openLink("the parser")
        waitForText("fun parse() = Unit", substring = true)
        rule.waitForIdle()
        assertTrue("no question for a file of the session's folder", !shown("Open this file from", substring = true))
        assertEquals(2, reads().size)
    }

    @Test
    fun aRefusedReadSaysTheMachinesSentenceAndOffersThePath() {
        server.refuseFiles = "File is outside the requested directory."
        openChatFromHome()
        server.say("The key is in [the secrets](../secrets.txt).")
        openLink("the secrets")

        // Above the chat's folder once resolved: asked first, with the whole path.
        waitForText("/tmp/secrets.txt")
        assertEquals(0, reads().size)
        rule.onNodeWithText("Open").performClick()
        waitForText("File is outside the requested directory.")
        rule.onNodeWithText("Copy path").performClick()
        waitForText(PATH_COPIED)
        assertEquals(1, reads().size)
        assertTrue(java.net.URLDecoder.decode(reads().single().query.orEmpty(), "UTF-8").contains("path=/tmp/secrets.txt"))
    }

    private companion object {
        const val TOKEN = "test-token"
    }
}
