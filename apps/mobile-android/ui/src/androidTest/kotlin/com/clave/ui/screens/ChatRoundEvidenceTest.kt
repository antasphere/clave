package com.clave.ui.screens

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.clave.core.chat.Conversation
import com.clave.core.chat.Entry
import com.clave.core.chat.transcriptOf
import com.clave.core.contract.IdLabel
import com.clave.core.contract.PendingRequest
import com.clave.core.contract.RequestKind
import com.clave.core.contract.RiskLevel
import com.clave.ui.chat.ChatChoice
import com.clave.ui.chat.ChatControlsView
import com.clave.ui.chat.PromptView
import com.clave.ui.theme.ClaveTheme
import com.clave.ui.theme.Reachability
import com.clave.ui.theme.SessionStatus
import com.clave.ui.theme.ThemeName
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The chat through a send and the requests as a notification opens them, in the dark and the
 * light theme, one screenshot per moment for the reviewer: `round-<theme>-<scene>.png`.
 */
@RunWith(AndroidJUnit4::class)
class ChatRoundEvidenceTest {
    @get:Rule
    val rule = createComposeRule()

    private val now = 1_800_000_000_000L
    private val minute = 60_000L
    private val scope = "Yes, and don't ask again for npm test commands in /Users/ada/code/clave"

    private val controls = ChatControlsView(
        provider = "claude",
        model = "Opus 5.5",
        models = listOf(ChatChoice("claude-opus-5-5", "Opus 5.5", selected = true)),
        effort = "High",
        efforts = listOf(ChatChoice("high", "High", selected = true)),
        mode = "Ask",
        modes = listOf(ChatChoice("default", "Ask", selected = true), ChatChoice("plan", "Plan")),
        contextLabel = "312k/1M",
        contextRatio = 0.31f,
    )

    private val exchange = listOf(
        Entry.User("The parser drops the last token. Fix it and run the tests.", final = true, at = now - 9 * minute),
        Entry.Assistant("I will read the parser first.", final = true, at = now - 8 * minute),
        Entry.Tool(id = "t1", name = "Read", complete = true, at = now - 8 * minute),
        Entry.Assistant("The loop stops one short: `until tokens.size - 1`.", final = true, at = now - 7 * minute),
        Entry.Tool(id = "t2", name = "Edit", complete = true, at = now - 7 * minute),
        Entry.Tool(id = "t3", name = "mcp__linear__list_issues", complete = true, at = now - 7 * minute),
        Entry.Assistant("Fixed. The last token is read now, and all 42 tests pass.", final = true, at = now - 6 * minute),
    )

    private fun chat(entries: List<Entry>) = transcriptOf(Conversation(entries = entries)).let { transcript ->
        ChatScreenState(
            title = "Fix the parser",
            machineName = "Studio",
            provider = "claude",
            blocks = transcript.blocks,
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
            now = now,
            controls = controls,
            blockKeys = transcript.keys,
        )
    }

    private val asked = exchange + Entry.User("Now bump the version and tag the release.", final = true, at = now - 14_000)

    private val scenes: List<Pair<String, () -> ChatScreenState>> = listOf(
        "exchange" to { chat(exchange) },
        "sent" to {
            chat(exchange).copy(
                composer = ChatComposerState("", emptyList(), sending = true, deliveryMark = null),
                pendingTurn = PendingTurnView("Now bump the version and tag the release.", listOf("[Image #1] changelog.png")),
            )
        },
        "working" to { chat(asked).copy(status = SessionStatus.Working, working = true, workingSince = now - 14_000) },
        "streaming" to {
            chat(asked + Entry.Assistant("Bumping it to 4.12.0 now.\n\n- `package.json`\n- `CHANGELOG.md`", final = false, at = now))
                .copy(status = SessionStatus.Working, working = true)
        },
        "upload" to {
            chat(exchange).copy(
                composer = ChatComposerState("Look at this one", listOf("notes.txt"), sending = false, deliveryMark = null, uploading = 1),
                attachmentThumbnails = listOf(null),
            )
        },
        "failed" to {
            chat(exchange).copy(
                composer = ChatComposerState("Now bump the version and tag the release.", emptyList(), sending = false, deliveryMark = null),
                notice = ComposerNoticeView("The machine did not answer in time.", retry = true),
            )
        },
        // The message is on its card with its file; the field holds what was typed since.
        "unknown" to {
            chat(exchange).copy(
                composer = ChatComposerState("And tell me when it is out.", emptyList(), sending = false, deliveryMark = "Delivery has not been confirmed."),
                unknownSend = UnknownSendView("Now bump the version and tag the release.", listOf("[Image #1] changelog.png")),
            )
        },
        "options" to {
            chat(asked).copy(
                status = SessionStatus.Waiting,
                prompt = PromptView(
                    id = "p1",
                    title = "Allow Claude to run a command?",
                    code = "npm test -- --watch=false",
                    language = "bash",
                    level = RiskLevel.Project,
                    levelLabel = "Changes files of the project",
                    sentence = "Runs the project's tests once.",
                    options = listOf("allow" to "Yes", "allow_always" to scope, "deny" to "No, and tell Claude what to do differently"),
                ),
            )
        },
        "connecting" to { chat(exchange).copy(reachability = Reachability.Connecting) },
        "unreachable" to { chat(exchange).copy(reachability = Reachability.Unreachable) },
        "ended" to { chat(exchange).copy(status = SessionStatus.Finished, ended = true, exitCode = 0, workspaceName = "clave") },
    )

    @Test
    fun theChatThroughASend() {
        var theme by mutableStateOf(ThemeName.Dark)
        var scene by mutableStateOf(scenes.first().second())
        rule.setContent {
            ClaveTheme(theme) {
                ChatScreen(
                    state = scene,
                    onBack = {}, onRequests = {}, onLoadOlder = {}, onTextChange = {},
                    onSend = {}, onStop = {}, onPickPhotos = {}, onTakePhoto = {}, onPickDocuments = {},
                    onRemoveAttachment = {}, onAnswer = { _, _, _ -> }, onToggle = {},
                    onResend = {}, onDiscard = {}, onLink = {},
                    actions = ChatActions(onRetryConnection = {}, onNewChat = {}),
                )
            }
        }
        for (each in listOf(ThemeName.Dark, ThemeName.Light)) {
            theme = each
            for ((name, make) in scenes) {
                scene = make()
                rule.waitForIdle()
                writeEvidence("round-${each.id}-$name", rule.onRoot().captureToImage().asAndroidBitmap())
            }
        }
    }

    @Test
    fun theRequestsAsANotificationOpensThem() {
        var theme by mutableStateOf(ThemeName.Dark)
        val edit = PendingRequest(
            id = "r1", sessionId = "s1", kind = RequestKind.Permission, description = "Edit", createdAt = now, toolName = "Edit",
            options = listOf(IdLabel("allow", "Yes"), IdLabel("allow_always", scope), IdLabel("deny", "No, and tell Claude what to do differently")),
        )
        val state = Samples.requests().let { sample ->
            sample.copy(
                pending = listOf(edit) + sample.pending.drop(1).map { if (it.id == "r3") it.copy(sessionId = "s2") else it },
                sessions = mapOf("s1" to RequestSessionView("Fix the parser", "clave"), "s2" to RequestSessionView("Publish 4.12", "clave")),
                prompts = mapOf(
                    "r1" to PromptView(
                        id = "r1",
                        title = "Allow Claude to edit Parser.kt?",
                        target = "/Users/ada/code/clave/core/Parser.kt",
                        code = "- for (i in 0 until tokens.size - 1) {\n+ for (i in 0 until tokens.size) {",
                        language = "diff",
                        level = RiskLevel.Project,
                        levelLabel = "Changes files of the project",
                        sentence = "Changes the loop bound so the last token is read.",
                        options = edit.options!!.map { it.id to it.label },
                    ),
                ),
                highlighted = "r1",
            )
        }
        rule.setContent {
            ClaveTheme(theme) { RequestsScreen(state, onResolve = { _, _ -> }, onRefresh = {}, onBack = {}, onOpenChat = {}) }
        }
        for (each in listOf(ThemeName.Dark, ThemeName.Light)) {
            theme = each
            rule.waitForIdle()
            writeEvidence("round-${each.id}-requests", rule.onRoot().captureToImage().asAndroidBitmap())
        }
    }
}
