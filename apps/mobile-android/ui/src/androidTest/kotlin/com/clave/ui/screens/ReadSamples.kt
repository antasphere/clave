package com.clave.ui.screens

import com.clave.core.chat.Action
import com.clave.core.chat.Block
import com.clave.core.chat.Conversation
import com.clave.core.chat.FileExcerpt
import com.clave.core.chat.emptyConversation
import com.clave.core.chat.reduceConversation
import com.clave.core.chat.transcriptOf
import com.clave.core.contract.SessionEvent
import com.clave.ui.chat.ChatChoice
import com.clave.ui.chat.ChatControlsView
import com.clave.ui.chat.WorkCardView
import com.clave.ui.theme.Reachability
import com.clave.ui.theme.SessionStatus
import com.clave.core.contract.ServerFrame
import com.clave.core.contract.SessionStream
import com.clave.core.contract.parseServerFrame
import org.json.JSONObject

/** The conversations and files the read-in-depth tests (PRDCT-6332) draw, built by the core's own reducer. */
internal object ReadSamples {
    val now = Samples.now
    private const val MINUTE = 60_000L

    /** One event as the server writes it, read by the contract's own decoder. */
    fun ev(json: String): SessionEvent {
        val frame = parseServerFrame("""{"_tag":"stream","sessionId":"s1","stream":{"kind":"event","event":$json}}""")
        return ((frame as ServerFrame.Stream).stream as SessionStream.Event).event
    }

    private fun q(text: String): String = JSONObject.quote(text)

    fun conversation(vararg events: SessionEvent): Conversation =
        events.foldIndexed(emptyConversation) { i, c, e -> reduceConversation(c, Action.Event(e, at = now - (events.size - i) * MINUTE)) }

    const val STATUS = "```clave-status\ndoing: fixing the parser\nwhere: The parser no longer drops the last token; the tests pass.\n" +
        "decide: Rename `Parser` to `Reader`? I would keep it: three tools import it.\nnext: Review the change and merge it\n```"

    /** A chat about a parser: words to find in the person's message, two answers, an error and a status card. */
    val parserEvents: Array<SessionEvent> = arrayOf(
        SessionEvent.UserMessage(text = "The parser drops the last token. Fix the parser and run the tests."),
        SessionEvent.AssistantText("I found it: the **parser** loop stops one short. Fixing `Parser.kt` now.", final = true),
        ev("""{"type":"tool_call","id":"t1","name":"Read","input":{"file_path":"src/Parser.kt"}}"""),
        ev("""{"type":"tool_result","id":"t1","output":"fun parse()"}"""),
        ev("""{"type":"error","message":"The first test run timed out; the parser tests ran again.","fatal":false}"""),
        SessionEvent.AssistantText("Done. See [the plan](docs/plan.md) for what is left.\n\n$STATUS", final = true),
    )
    val parserChat: Conversation = conversation(*parserEvents)

    /** An answer that owes nothing: its card says so. */
    val quietChat: Conversation = conversation(
        SessionEvent.UserMessage(text = "Is the CI green?"),
        SessionEvent.AssistantText("Yes, all six jobs passed.\n\n```clave-status\nwhere: All merged and deployed.\nnext: nothing\n```", final = true),
    )

    /** A subagent at work beside the conversation: its brief, a read, a command running, its words so far. */
    val agentEvents: Array<SessionEvent> = arrayOf(
        SessionEvent.UserMessage(text = "Audit the parser's tests."),
        ev("""{"type":"tool_call","id":"call-a","name":"Agent","input":{"description":"Audit the parser tests","prompt":"Read every parser test and list the cases missing."}}"""),
        SessionEvent.UserMessage(text = "Read every parser test and list the cases missing.", parent = "call-a"),
        ev("""{"type":"tool_call","id":"a1","name":"Read","input":{"file_path":"src/test/ParserTest.kt"},"parent":"call-a"}"""),
        ev("""{"type":"tool_result","id":"a1","output":"class ParserTest","parent":"call-a"}"""),
        ev("""{"type":"tool_call","id":"a2","name":"Bash","input":{"command":${q("./gradlew :core:test --tests ParserTest")}},"parent":"call-a"}"""),
        SessionEvent.AssistantText("Two cases are missing: an **empty input** and a trailing `;`.", final = true, parent = "call-a"),
    )
    val agentChat: Conversation = conversation(*agentEvents)

    fun blocksOf(conversation: Conversation): Pair<List<Block>, List<String>> = transcriptOf(conversation).let { it.blocks to it.keys }

    fun chat(conversation: Conversation, hasOlder: Boolean = false): ChatScreenState {
        val (blocks, keys) = blocksOf(conversation)
        return ChatScreenState(
            title = "Fix the parser",
            machineName = "Studio",
            provider = "claude",
            blocks = blocks,
            blockKeys = keys,
            status = SessionStatus.Idle,
            reachability = Reachability.Reachable,
            loaded = true,
            hasOlder = hasOlder,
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
            controls = ChatControlsView(
                provider = "claude",
                model = "Opus 5.5",
                models = listOf(ChatChoice("claude-opus-5-5", "Opus 5.5", selected = true)),
                contextLabel = "212k/1M",
                contextRatio = 0.21f,
            ),
            session = SessionTarget("s1", "Fix the parser", "Studio", switchable = true, working = false),
            subagentLogs = conversation.subagents.keys,
        )
    }

    val agentCard = WorkCardView("task-1", "Audit the parser tests", shell = false, startedAt = now - 3 * MINUTE, detail = "On Sonnet 5", logId = "call-a")

    fun subagent(conversation: Conversation = agentChat, status: SessionStatus = SessionStatus.Working): SubagentScreenState {
        val log = conversation.subagents["call-a"]
        val transcript = log?.let(::transcriptOf)
        return SubagentScreenState(
            title = "Audit the parser tests",
            status = status,
            statusWords = if (status == SessionStatus.Working) "Working" else "Finished",
            machineName = "Studio",
            blocks = transcript?.blocks.orEmpty(),
            keys = transcript?.keys.orEmpty(),
            steps = 2,
            now = now,
        )
    }

    val kotlinFile = (1..60).joinToString("\n") { n ->
        when (n) {
            1 -> "package com.clave.parser"
            3 -> "/** Reads tokens until the input ends. */"
            42 -> "    while (at < tokens.size) { // the bound that stopped one short: it was tokens.size - 1, a very long line that scrolls sideways"
            else -> if (n % 7 == 0) "" else "    val step$n = read(tokens, $n)"
        }
    }

    const val PLAN = "# The plan\n\nWhat is left after the parser fix:\n\n- Rename `Parser` once the tools agree\n- Add the **empty input** case\n\n| Step | Owner |\n| --- | --- |\n| Review | Ada |\n| Merge | Lane B |\n"

    fun file(content: FileContent, name: String = "Parser.kt", path: String = "src/Parser.kt", line: Int? = null) =
        FileScreenState(name, path, "Studio", content, line)

    fun text(text: String, markdown: Boolean = false, cut: Boolean = false, lines: Int = text.count { it == '\n' } + 1) =
        FileContent.Text(FileExcerpt(text, lines, cut), markdown)
}
