package com.clave.ui.screens

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.test.click
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.dp
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.clave.core.contract.SessionEvent
import com.clave.ui.components.SEARCH_BAR
import com.clave.ui.components.SEARCH_COUNT
import com.clave.ui.theme.ClaveTheme
import com.clave.ui.theme.SessionStatus
import com.clave.ui.theme.ThemeName
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Reading the work in depth on the screens (PRDCT-6332): the search's count, its walk and Back
 * closing it before the chat; "Search earlier messages" reading the past once per page until a
 * match; the status card drawn instead of its block; a subagent's row and card opening its
 * screen, which answers nothing; the file screen's text, Markdown and its source, a binary file
 * and a refused one with Copy path.
 */
@RunWith(AndroidJUnit4::class)
class ReadInDepthUxTest {
    @get:Rule
    val rule = createComposeRule()

    private var shown by mutableStateOf(ReadSamples.chat(ReadSamples.parserChat))
    private var backs = 0
    private var loads = 0
    private val opened = mutableListOf<String>()

    private fun show(state: ChatScreenState, onLoadOlder: () -> Unit = { loads++ }) {
        shown = state
        rule.setContent {
            ClaveTheme(ThemeName.Dark) {
                ChatScreen(
                    state = shown,
                    onBack = { backs++ }, onRequests = {}, onLoadOlder = onLoadOlder, onTextChange = {},
                    onSend = {}, onStop = {}, onPickPhotos = {}, onTakePhoto = {}, onPickDocuments = {},
                    onRemoveAttachment = {}, onAnswer = { _, _, _ -> }, onToggle = {},
                    onResend = {}, onDiscard = {}, onLink = {},
                    actions = ChatActions(onOpenSubagent = { opened += it }),
                )
            }
        }
    }

    private fun openSearch(query: String) {
        rule.onNodeWithContentDescription("More").performClick()
        rule.onNodeWithText("Search").performClick()
        rule.onNodeWithContentDescription("Search this session").performTextInput(query)
        settle()
    }

    /** The query settles on the clock (200 ms); a page waits on it too. */
    private fun settle(ms: Long = 500) {
        rule.mainClock.advanceTimeBy(ms)
        rule.waitForIdle()
    }

    private fun count() = rule.onNodeWithTag(SEARCH_COUNT, useUnmergedTree = true)

    @Test
    fun searchCountsFromTheNewestWalksBothWaysAndBackClosesItFirst() {
        show(ReadSamples.chat(ReadSamples.parserChat))
        openSearch("parser")
        // Two in the question, two in the first answer, one in the error, three on the status card; never in the tool row.
        count().assertTextEquals("1 of 8")
        rule.onNodeWithContentDescription("Older match").performClick()
        count().assertTextEquals("2 of 8")
        rule.onNodeWithContentDescription("Newer match").performClick()
        count().assertTextEquals("1 of 8")
        // Newer from the newest goes round to the oldest, as on the desktop.
        rule.onNodeWithContentDescription("Newer match").performClick()
        count().assertTextEquals("8 of 8")
        // Older from the oldest, with nothing older to read: the start, and round to the newest.
        rule.onNodeWithContentDescription("Older match").performClick()
        count().assertTextEquals("1 of 8 · start")

        Espresso.closeSoftKeyboard()
        Espresso.pressBack()
        rule.onNodeWithTag(SEARCH_BAR).assertDoesNotExist()
        rule.onNodeWithText("Fix the parser").assertIsDisplayed()
        assertEquals("Back closed the search, not the chat", 0, backs)
        // The chat's own Back is back in the header.
        rule.onNodeWithContentDescription("Back").performClick()
        rule.runOnIdle { assertEquals(1, backs) }
    }

    @Test
    fun searchSaysNoMatchAndCloseLeavesNothingMarked() {
        show(ReadSamples.chat(ReadSamples.parserChat))
        openSearch("lexer")
        count().assertTextEquals("No matches")
        rule.onNodeWithContentDescription("Newer match").assertIsNotEnabled()
        rule.onNodeWithContentDescription("Close search").performClick()
        rule.onNodeWithTag(SEARCH_BAR).assertDoesNotExist()
        // The block of the status card never shows as text, searched or not.
        rule.onAllNodesWithText("clave-status", substring = true).assertCountEquals(0)
    }

    @Test
    fun searchEarlierReadsThePastOncePerPageUntilAMatch() {
        // Long enough that its oldest row is off screen: the transcript does not read its past by itself.
        val filler = (1..12).flatMap {
            listOf(SessionEvent.UserMessage(text = "Step $it: check the build."), SessionEvent.AssistantText("Step $it passed.", final = true))
        }.toTypedArray()
        val recent = ReadSamples.chat(ReadSamples.conversation(*filler, *ReadSamples.parserEvents), hasOlder = true)
        val older = ReadSamples.conversation(
            SessionEvent.UserMessage(text = "Before the parser: the lexer splits the input."),
            *filler,
            *ReadSamples.parserEvents,
        )
        show(recent, onLoadOlder = {
            loads++
            shown = shown.copy(loadingOlder = true)
        })
        openSearch("lexer")
        count().assertTextEquals("No matches")
        val before = rule.runOnIdle { loads }
        assertEquals("nothing read before the search asks", 0, before)
        rule.onNodeWithText("Search earlier messages").performClick()
        settle(100)
        rule.runOnIdle { assertEquals(before + 1, loads) }
        rule.onNodeWithText("Searching earlier messages…").assertIsDisplayed()
        // The page lands: the match is found and the reading stops, the past read once.
        val (blocks, keys) = ReadSamples.blocksOf(older)
        shown = recent.copy(blocks = blocks, blockKeys = keys, hasOlder = false, loadingOlder = false)
        settle(1_000)
        count().assertTextEquals("1 of 1")
        rule.onNodeWithText("Search earlier messages").assertDoesNotExist()
        rule.runOnIdle { assertEquals(before + 1, loads) }
    }

    @Test
    fun aPageThatBringsNothingStopsTheReading() {
        show(ReadSamples.chat(ReadSamples.parserChat, hasOlder = true), onLoadOlder = {
            loads++
            shown = shown.copy(loadingOlder = true)
        })
        openSearch("lexer")
        rule.onNodeWithText("Search earlier messages").performClick()
        settle(100)
        rule.onNodeWithText("Searching earlier messages…").assertIsDisplayed()
        // The read failed: the same transcript, still with older pages. The search stops reading
        // and says so; the transcript's own reading of its past, when its oldest row shows, is apart.
        shown = shown.copy(loadingOlder = false)
        settle(6_000)
        rule.onNodeWithText("Search earlier messages").assertIsDisplayed()
        count().assertTextEquals("No matches")
    }

    @Test
    fun anAnswerEndingOnAStatusShowsTheCardInsteadOfTheBlock() {
        show(ReadSamples.chat(ReadSamples.parserChat))
        rule.onNodeWithText("To decide").assertIsDisplayed()
        rule.onNodeWithText("Next").assertIsDisplayed()
        rule.onNodeWithText("Review the change and merge it").assertIsDisplayed()
        rule.onNodeWithText("Fixing the parser").assertIsDisplayed()
        rule.onAllNodesWithText("doing:", substring = true).assertCountEquals(0)
        rule.onAllNodesWithText("Nothing needed from you").assertCountEquals(0)
        shown = ReadSamples.chat(ReadSamples.quietChat)
        rule.onNodeWithText("Nothing needed from you").assertIsDisplayed()
        rule.onNodeWithText("All merged and deployed.").assertIsDisplayed()
    }

    @Test
    fun aSubagentsRowAndCardOpenItsOwnConversation() {
        show(
            ReadSamples.chat(ReadSamples.agentChat).copy(working = true, status = SessionStatus.Working, work = listOf(ReadSamples.agentCard)),
        )
        // Its row in the transcript.
        rule.onAllNodesWithText("Ran agent Audit the parser tests", substring = true).assertCountEquals(1)
        rule.onAllNodesWithText("Read every parser test", substring = true).assertCountEquals(0)
        rule.onNodeWithContentDescription("Show its work").performClick()
        rule.runOnIdle { assertEquals(listOf("call-a"), opened) }
        // Its card above the composer, once opened.
        rule.onNodeWithText("Audit the parser tests").performClick()
        rule.onNodeWithText("Show its work").performClick()
        rule.runOnIdle { assertEquals(listOf("call-a", "call-a"), opened) }
    }

    @Test
    fun theEyeOnASubagentsRowIsAFullTouchTargetToItsEdges() {
        show(ReadSamples.chat(ReadSamples.agentChat).copy(working = true, status = SessionStatus.Working))
        val eye = rule.onNodeWithContentDescription("Show its work")
        eye.assertWidthIsAtLeast(48.dp).assertHeightIsAtLeast(48.dp)
        // A tap near the box's top edge, outside the small glyph and the row's own line, still opens it.
        eye.performTouchInput { click(Offset(centerX, 3f)) }
        rule.runOnIdle { assertEquals(listOf("call-a"), opened) }
        eye.performTouchInput { click(Offset(centerX, height - 3f)) }
        rule.runOnIdle { assertEquals(listOf("call-a", "call-a"), opened) }
    }

    @Test
    fun theSubagentScreenShowsItsWorkAndAnswersNothing() {
        var screen by mutableStateOf(ReadSamples.subagent())
        var backsHere = 0
        rule.setContent { ClaveTheme(ThemeName.Light) { SubagentScreen(screen, onBack = { backsHere++ }, onLink = {}) } }
        rule.onNodeWithText("Audit the parser tests").assertIsDisplayed()
        rule.onNodeWithText("Working · 2 steps · Studio").assertIsDisplayed()
        rule.onNodeWithText("Read every parser test and list the cases missing.").assertIsDisplayed()
        rule.onNodeWithText("Read 1 file · Ran 1 command").performClick()
        rule.onNodeWithText("Ran ./gradlew :core:test --tests ParserTest", substring = true).assertIsDisplayed()
        // Nothing here writes: no composer, no field.
        rule.onAllNodesWithText("Write a message…").assertCountEquals(0)
        // Live: what the agent says next appears.
        val more = ReadSamples.conversation(*ReadSamples.agentEvents, SessionEvent.AssistantText("A third case: unicode.", true, parent = "call-a"))
        screen = ReadSamples.subagent(more)
        rule.onNodeWithText("A third case: unicode.").assertIsDisplayed()
        screen = ReadSamples.subagent(ReadSamples.conversation())
        rule.onNodeWithText(SUBAGENT_EMPTY).assertIsDisplayed()
        rule.onNodeWithContentDescription("Back").performClick()
        rule.runOnIdle { assertEquals(1, backsHere) }
    }

    @Test
    fun aMarkdownFileFetchesNoRemoteImageAndOffersItsAddressAsALink() {
        val opened = mutableListOf<String>()
        val file = ReadSamples.file(
            ReadSamples.text("# The plan\n\n![The plan's diagram](https://example.com/plan.png)\n\nInline ![a badge](https://example.com/badge.svg) too.", markdown = true),
            name = "plan.md",
            path = "docs/plan.md",
        )
        rule.setContent { ClaveTheme(ThemeName.Dark) { FileScreen(file, onBack = {}, onCopyPath = {}, onLink = { opened += it }) } }
        // No image is drawn, nor its loading place: nothing is fetched until the person asks.
        rule.onAllNodesWithContentDescription("The plan's diagram").assertCountEquals(0)
        rule.onAllNodesWithContentDescription("a badge").assertCountEquals(0)
        rule.onNodeWithText("The plan's diagram", substring = true).assertIsDisplayed()
        rule.onNodeWithText("https://example.com/plan.png", substring = true).assertIsDisplayed()
        rule.onNodeWithText("https://example.com/plan.png", substring = true).performClick()
        rule.runOnIdle { assertEquals(listOf("https://example.com/plan.png"), opened) }
    }

    @Test
    fun aFileOutsideTheWorkingFolderAsksFirstAndOnlyOpenReadsIt() {
        val path = "/Users/ada/.config/some-tool/a-rather-long-folder-name/credentials-of-the-machine.json"
        var asking by mutableStateOf(true)
        var opens = 0
        rule.setContent {
            ClaveTheme(ThemeName.Dark) {
                if (asking) OpenFileSheet(path, "Studio", onOpen = { opens++ }, onDismiss = { asking = false })
            }
        }
        rule.onNodeWithText("Open this file from Studio?").assertIsDisplayed()
        // The whole path, never cut: it is what the person decides on.
        rule.onNodeWithText(path).assertIsDisplayed()
        rule.onNodeWithText("Cancel").performClick()
        rule.onNodeWithText("Open this file from Studio?").assertDoesNotExist()
        rule.runOnIdle { assertEquals(0, opens) }

        asking = true
        rule.onNodeWithText("Open this file from Studio?").assertIsDisplayed()
        Espresso.pressBack()
        rule.onNodeWithText("Open this file from Studio?").assertDoesNotExist()
        rule.runOnIdle { assertEquals(0, opens) }

        asking = true
        rule.onNodeWithText("Open").performClick()
        rule.onNodeWithText("Open this file from Studio?").assertDoesNotExist()
        rule.runOnIdle { assertEquals(1, opens) }
    }

    @Test
    fun theFileScreenShowsTextMarkdownAndItsSourceAndWhatItCannotShow() {
        var file by mutableStateOf(ReadSamples.file(ReadSamples.text("val a = 1\nval b = 2"), line = 2))
        var copies = 0
        rule.setContent { ClaveTheme(ThemeName.Dark) { FileScreen(file, onBack = {}, onCopyPath = { copies++ }, onLink = {}) } }
        rule.onNodeWithText("Parser.kt").assertIsDisplayed()
        rule.onNodeWithText("src/Parser.kt · Studio").assertIsDisplayed()
        rule.onNodeWithText("val a = 1\nval b = 2").assertIsDisplayed()
        rule.onAllNodesWithText("Showing the first", substring = true).assertCountEquals(0)

        file = ReadSamples.file(ReadSamples.text(ReadSamples.PLAN, markdown = true), name = "plan.md", path = "docs/plan.md")
        rule.onNodeWithText("The plan").assertIsDisplayed()
        rule.onAllNodesWithText("# The plan", substring = true).assertCountEquals(0)
        rule.onNodeWithText("Source").performClick()
        rule.onNodeWithText("# The plan", substring = true).assertIsDisplayed()
        rule.onNodeWithText("Rendered").performClick()
        rule.onNodeWithText("The plan").assertIsDisplayed()

        file = ReadSamples.file(ReadSamples.text(ReadSamples.kotlinFile, cut = true, lines = 60))
        rule.onNodeWithText("Showing the first 60 lines").assertIsDisplayed()

        file = ReadSamples.file(FileContent.Binary, name = "logo.png", path = "assets/logo.png")
        rule.onNodeWithText(FILE_BINARY).assertIsDisplayed()
        rule.onNodeWithText("Copy path").performClick()
        file = ReadSamples.file(FileContent.Failed("File is outside the requested directory."))
        rule.onNodeWithText("File is outside the requested directory.").assertIsDisplayed()
        rule.onNodeWithText("Copy path").performClick()
        rule.runOnIdle { assertEquals(2, copies) }
    }
}
