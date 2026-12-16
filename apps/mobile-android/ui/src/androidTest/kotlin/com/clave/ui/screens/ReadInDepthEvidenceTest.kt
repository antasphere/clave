package com.clave.ui.screens

import android.graphics.Bitmap
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.test.espresso.Espresso
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.clave.ui.theme.ClaveTheme
import com.clave.ui.theme.SessionStatus
import com.clave.ui.theme.ThemeName
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Reading the work in depth (PRDCT-6332), photographed whole for the reviewer, dark and light:
 * the search in a chat (its count, the marks, the current match, "Search earlier messages", no
 * match), the status card current and answered, the subagent's work card and its own screen
 * (at work, and with nothing yet), and the file screen (code at a line, Markdown drawn and its
 * source, a file cut to the phone's ceiling, a binary file, a refused path).
 */
@RunWith(AndroidJUnit4::class)
class ReadInDepthEvidenceTest {
    @get:Rule
    val rule = createComposeRule()

    private fun shot(name: String) {
        // The search's query settles on the clock, and a match scrolls into view on it: the test clock runs them.
        rule.mainClock.advanceTimeBy(1_000)
        rule.waitForIdle()
        // A sheet's own window, and a scroll to a match, settle a few frames after the composition does.
        Thread.sleep(600)
        val bitmap: Bitmap = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
        writeEvidence(name, bitmap)
    }

    private var chat by mutableStateOf(ReadSamples.chat(ReadSamples.parserChat))

    private fun chatScenes(theme: ThemeName) {
        val t = theme.id
        rule.setContent {
            ClaveTheme(theme) {
                ChatScreen(
                    state = chat,
                    onBack = {}, onRequests = {}, onLoadOlder = {}, onTextChange = {},
                    onSend = {}, onStop = {}, onPickPhotos = {}, onTakePhoto = {}, onPickDocuments = {},
                    onRemoveAttachment = {}, onAnswer = { _, _, _ -> }, onToggle = {},
                    onResend = {}, onDiscard = {}, onLink = {},
                    actions = ChatActions(onOpenSubagent = {}),
                )
            }
        }
        shot("read-$t-status-card")
        rule.onNodeWithContentDescription("More").performClick()
        shot("read-$t-more-search")
        rule.onNodeWithText("Search").performClick()
        rule.onNodeWithContentDescription("Search this session").performTextInput("parser")
        shot("read-$t-search-newest")
        rule.onNodeWithContentDescription("Older match").performClick()
        rule.onNodeWithContentDescription("Older match").performClick()
        rule.onNodeWithContentDescription("Older match").performClick()
        shot("read-$t-search-older")
        Espresso.closeSoftKeyboard()
        Espresso.pressBack()
        chat = ReadSamples.chat(ReadSamples.parserChat, hasOlder = true)
        rule.onNodeWithContentDescription("More").performClick()
        rule.onNodeWithText("Search").performClick()
        rule.onNodeWithContentDescription("Search this session").performTextInput("lexer")
        Espresso.closeSoftKeyboard()
        shot("read-$t-search-earlier")
        Espresso.pressBack()

        chat = ReadSamples.chat(ReadSamples.quietChat)
        shot("read-$t-status-card-quiet")

        chat = ReadSamples.chat(ReadSamples.agentChat).copy(working = true, status = SessionStatus.Working, work = listOf(ReadSamples.agentCard))
        rule.onNodeWithText("Audit the parser tests").performClick()
        shot("read-$t-work-card-open")
    }

    private var subagent by mutableStateOf(ReadSamples.subagent())

    private fun subagentScenes(theme: ThemeName) {
        val t = theme.id
        rule.setContent { ClaveTheme(theme) { SubagentScreen(subagent, onBack = {}, onLink = {}) } }
        shot("read-$t-subagent-working")
        rule.onNodeWithText("Read 1 file · Ran 1 command").performClick()
        shot("read-$t-subagent-tool-open")
        subagent = ReadSamples.subagent(ReadSamples.conversation(), status = SessionStatus.Working)
        shot("read-$t-subagent-empty")
    }

    private var file by mutableStateOf(ReadSamples.file(ReadSamples.text(ReadSamples.kotlinFile), line = 42))

    private fun fileScenes(theme: ThemeName) {
        val t = theme.id
        rule.setContent { ClaveTheme(theme) { FileScreen(file, onBack = {}, onCopyPath = {}, onLink = {}) } }
        shot("read-$t-file-at-line")
        file = ReadSamples.file(ReadSamples.text(ReadSamples.PLAN, markdown = true), name = "plan.md", path = "docs/plan.md")
        shot("read-$t-file-markdown")
        rule.onNodeWithText("Source").performClick()
        shot("read-$t-file-markdown-source")
        file = ReadSamples.file(
            ReadSamples.text("# The plan\n\n![The plan's diagram](https://example.com/plan.png)\n\nWhat is left after the parser fix.", markdown = true),
            name = "plan.md",
            path = "docs/plan.md",
        )
        rule.onNodeWithText("Rendered").performClick()
        shot("read-$t-file-markdown-image")
        file = ReadSamples.file(ReadSamples.text(ReadSamples.kotlinFile, cut = true, lines = 60))
        shot("read-$t-file-cut")
        file = ReadSamples.file(FileContent.Binary, name = "logo.png", path = "assets/logo.png")
        shot("read-$t-file-binary")
        file = ReadSamples.file(FileContent.Failed("File is outside the requested directory."), name = "secrets.txt", path = "../secrets.txt")
        shot("read-$t-file-refused")
        file = ReadSamples.file(FileContent.Loading)
        shot("read-$t-file-loading")
    }

    private fun askScenes(theme: ThemeName) {
        rule.setContent {
            ClaveTheme(theme) {
                FileScreen(ReadSamples.file(ReadSamples.text(ReadSamples.PLAN, markdown = true), name = "plan.md", path = "docs/plan.md"), onBack = {}, onCopyPath = {}, onLink = {})
                OpenFileSheet("/Users/ada/.config/some-tool/a-rather-long-folder-name/credentials-of-the-machine.json", "Studio", onOpen = {}, onDismiss = {})
            }
        }
        shot("read-${theme.id}-file-ask-outside")
    }

    @Test fun askInDark() = askScenes(ThemeName.Dark)

    @Test fun askInLight() = askScenes(ThemeName.Light)

    @Test fun chatInDark() = chatScenes(ThemeName.Dark)

    @Test fun chatInLight() = chatScenes(ThemeName.Light)

    @Test fun subagentInDark() = subagentScenes(ThemeName.Dark)

    @Test fun subagentInLight() = subagentScenes(ThemeName.Light)

    @Test fun fileInDark() = fileScenes(ThemeName.Dark)

    @Test fun fileInLight() = fileScenes(ThemeName.Light)
}
