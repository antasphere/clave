package com.clave.core.chat

import com.clave.core.contract.AgentState
import com.clave.core.contract.SessionEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The status card (PRDCT-5166), ported from the desktop's `src/shared/status-card.test.ts` and
 * the "which card is current" case of `plugins/chat-view/src/status-card.test.ts`: the same
 * texts, the same expectations. Then what the phone's reducer does with it.
 */
class StatusCardTest {
    private fun block(vararg lines: String): String = (listOf("```clave-status") + lines + "```").joinToString("\n")

    private fun card(text: String): StatusCard? = readStatusCard(text).second

    @Test
    fun `takes the block off the end of a message and reads its four fields`() {
        val text = listOf(
            "Yes, rename it.",
            "",
            block(
                "doing: renaming the default branch",
                "where: Nothing changed yet. The rename is three commands.",
                "decide: Does any tool still name main? I would check the pipeline first.",
                "next: Tell me the host of the repository.",
            ),
        ).joinToString("\n")
        assertEquals(
            "Yes, rename it." to StatusCard(
                doing = "renaming the default branch",
                where = "Nothing changed yet. The rename is three commands.",
                decide = listOf("Does any tool still name main? I would check the pipeline first."),
                next = "Tell me the host of the repository.",
            ),
            readStatusCard(text),
        )
    }

    @Test
    fun `reads what three real models wrote`() {
        val answers = listOf(
            listOf(
                "Yes, if nothing outside your control depends on `main`. The rename takes a few commands.",
                "",
                "```clave-status",
                "doing: deciding whether to rename main to trunk",
                "where: Answered from general git guidance. Nothing changed. This directory is not a git repo, so no remote or config was checked.",
                "decide: Does anyone else, or any tool, reference `main` for this repo? Recommendation: rename only if the answer is no, because that is the one thing that breaks.",
                "next: Tell me the git host and whether others clone the repo, and I'll check the references before renaming.",
                "```",
            ),
            listOf(
                "My recommendation: stick with `main` unless you follow trunk-based development workflows. Which repo is this for?",
                "",
                "```clave-status",
                "doing: advising on branch rename to trunk",
                "where: Gave pros/cons and recommendation; no repo changes made",
                "decide: Rename to trunk or keep main — recommend main unless your team standardizes on trunk-based development",
                "next: Tell me which repo and I can perform the rename",
                "```",
            ),
            listOf(
                "Only if your team or tooling already expects `trunk`; otherwise I'd keep `main`.",
                "",
                "```clave-status",
                "doing: Advising on renaming the default branch to trunk",
                "where: No repo is present in this empty, non-git directory, so this is general guidance. Recommendation is to keep main absent a concrete reason.",
                "decide: Does your team or any tooling already standardise on trunk? I'd keep main otherwise, because the rename breaks references for little gain.",
                "next: nothing",
                "```",
            ),
        )
        for (lines in answers) {
            val (body, card) = readStatusCard(lines.joinToString("\n"))
            assertNotNull(card)
            assertFalse(body.contains("clave-status"))
            assertTrue(body.endsWith("`") || body.endsWith("?") || body.endsWith("."))
            assertEquals(1, card!!.decide.size)
            assertTrue(statusNeedsYou(card))
            assertFalse(card.doing.isNullOrEmpty())
            assertFalse(card.where.isNullOrEmpty())
        }
    }

    @Test
    fun `reads the single word as nothing owed, in any case, in quotes, with a full stop`() {
        for (next in listOf("nothing", "Nothing.", "\"nothing\"", "NOTHING", "none", "n/a", "-", "—", "N/A")) {
            assertNull(next, card(block("doing: x", "next: $next"))?.next)
        }
        assertEquals("Approve the plan", card(block("doing: x", "next: Approve the plan"))?.next)
    }

    @Test
    fun `reads decide nothing as no decision`() {
        val read = card(
            block(
                "doing: Opening three test tabs in this folder",
                "where: All three tabs opened and are running.",
                "decide: nothing",
                "next: nothing",
            ),
        )!!
        assertEquals(emptyList<String>(), read.decide)
        assertNull(read.next)
        assertFalse(statusNeedsYou(read))
        for (none in listOf("none", "Nothing.", "N/A", "-")) {
            assertEquals(none, emptyList<String>(), card(block("doing: x", "decide: $none"))?.decide)
        }
        // A question that opens on the word is still a question.
        assertEquals(listOf("Nothing else, or the rename too?"), card(block("doing: x", "decide: Nothing else, or the rename too?"))?.decide)
        assertEquals(
            "Nothing more, unless you want the rename?",
            card(block("doing: x", "next: Nothing more, unless you want the rename?"))?.next,
        )
    }

    @Test
    fun `keeps a line that opens on the word and goes on to ask something`() {
        for (next in listOf(
            "None of the migrations ran on prod: run them by hand from the console",
            "Nothing works until you restart the app: restart it now",
            "Nothing else in this folder is safe to delete, so confirm the list first",
            "None of this is urgent; read the report when you can",
        )) {
            val read = card(block("doing: x", "next: $next"))!!
            assertEquals(next, read.next)
            assertTrue(next, statusNeedsYou(read))
        }
        val decision = "None of the three options is free: pick A (cheaper) or B (faster). I recommend A."
        assertEquals(listOf(decision), card(block("doing: x", "decide: $decision"))?.decide)
        for (next in listOf("None of it works", "Nothing works, restart it", "None yet, review it", "Nothing until you merge", "Nothing: merge it")) {
            assertEquals(next, card(block("doing: x", "next: $next"))?.next)
        }
    }

    @Test
    fun `shows a finished turn phrased at length in its own words`() {
        for (next in listOf(
            "nothing — the PR is merged and deployed",
            "Nothing needed from you now",
            "No action needed from you",
            "None; all done",
            "nothing for now",
        )) {
            assertEquals(next, card(block("doing: x", "next: $next"))?.next)
        }
    }

    @Test
    fun `says a card asks something only for a decision or a next step`() {
        val quiet = card(block("doing: x", "where: done", "next: nothing"))!!
        assertFalse(statusNeedsYou(quiet))
        assertTrue(statusNeedsYou(quiet.copy(next = "Merge it")))
        assertTrue(statusNeedsYou(quiet.copy(decide = listOf("Which one?"))))
    }

    @Test
    fun `keeps each decision, in order, up to the cap`() {
        val lines = (0 until STATUS_DECIDE_MAX + 2).map { "decide: question $it" }.toTypedArray()
        assertEquals((0 until STATUS_DECIDE_MAX).map { "question $it" }, card(block("doing: x", *lines))?.decide)
    }

    @Test
    fun `joins a wrapped line to the field before it`() {
        val read = card(block("doing: x", "where: half is done", "and half is left", "decide: A or B?", "I would take A."))!!
        assertEquals("half is done and half is left", read.where)
        assertEquals(listOf("A or B? I would take A."), read.decide)
    }

    @Test
    fun `reads a key behind a bullet or bold marks, in any case`() {
        assertEquals(
            StatusCard(doing = "x", where = "y", decide = listOf("z?"), next = "go"),
            card(block("- Doing: x", "* **where**: y", "**Decide:** z?", "NEXT: go")),
        )
    }

    @Test
    fun `clips a field that runs long`() {
        val where = card(block("where: ${"a".repeat(STATUS_FIELD_MAX + 50)}"))!!.where!!
        assertEquals(STATUS_FIELD_MAX, where.length)
        assertTrue(where.endsWith("…"))
    }

    @Test
    fun `reads a message written with Windows line ends`() {
        val text = "Done.\r\n\r\n${block("doing: x", "next: nothing").replace("\n", "\r\n")}\r\n"
        assertEquals("Done." to StatusCard(doing = "x"), readStatusCard(text))
    }

    @Test
    fun `accepts a longer fence and tildes`() {
        assertEquals("x", card("Hi\n\n````clave-status\ndoing: x\n````")?.doing)
        assertEquals("x", card("Hi\n\n~~~clave-status\ndoing: x\n~~~")?.doing)
    }

    @Test
    fun `leaves the text as written when the block is not the ending`() {
        for (text in listOf(
            "${block("doing: x")}\n\nOne more thing.",
            "${block("doing: x")}\n\n```sh\nls\n```",
            "Hi\n\n```clave-status\ndoing: x",
            "Hi\n\n```clave-status\nall good\n```",
            "The format:\n\n````\n${block("doing: x", "next: nothing")}\n````",
            "The fence is tagged clave-status.",
            "Hi\n\n    ```clave-status\n    doing: x\n    ```",
        )) {
            assertEquals(text, text to null, readStatusCard(text))
        }
    }

    @Test
    fun `reads a block that only says nothing as a card that owes nothing`() {
        val none = StatusCard()
        assertEquals("All done." to none, readStatusCard("All done.\n\n```clave-status\nnext: nothing\n```"))
        assertEquals("Hi" to none, readStatusCard("Hi\n\n```clave-status\ndoing:\nnext:\n```"))
        assertFalse(statusNeedsYou(none))
        assertEquals(listOf("Next: nothing"), statusCardLines(none))
    }

    @Test
    fun `closes the block at a bare fence, never at a tagged one`() {
        val (body, read) = readStatusCard("Hi\n\n```clave-status\ndoing: x\n```js\n```")
        assertEquals("Hi", body)
        assertEquals("x ```js", read?.doing)
    }

    @Test
    fun `holds its limits at the figures the guide gives`() {
        assertEquals(5, STATUS_DECIDE_MAX)
        assertEquals(600, STATUS_FIELD_MAX)
    }

    @Test
    fun `takes the last block when an earlier one was written mid-message`() {
        val text = "${block("doing: first")}\n\nThen more work.\n\n${block("doing: second")}"
        val (body, read) = readStatusCard(text)
        assertEquals("second", read?.doing)
        assertEquals("${block("doing: first")}\n\nThen more work.", body)
    }

    @Test
    fun `reads a message that is the block alone`() {
        assertEquals("" to StatusCard(doing = "x"), readStatusCard(block("doing: x", "next: nothing")))
    }

    // holdStatusTail

    private val message = listOf(
        "Here is the fix.", "", "```ts", "const a = 1", "```", "", "It passes.", "",
        block("doing: fixing the test", "where: done", "next: nothing"),
    ).joinToString("\n")

    @Test
    fun `never loses a character, whatever the stream has delivered`() {
        for (n in 0..message.length) {
            val part = message.substring(0, n)
            val (body, held) = holdStatusTail(part)
            assertEquals("at $n", part, body + held)
        }
    }

    @Test
    fun `never shows any of the block, from its first fence character on`() {
        val start = message.indexOf("```clave-status")
        for (n in start + 3..message.length) {
            assertEquals("at $n", message.substring(0, start), holdStatusTail(message.substring(0, n)).first)
        }
    }

    @Test
    fun `shows an ordinary code block as it is written`() {
        val code = "Look:\n\n```ts\nconst a = 1\n```\n\nDone."
        fun shown(n: Int) = holdStatusTail(code.substring(0, n)).first
        assertEquals("Look:\n\n", shown(code.indexOf("```ts") + 3))
        assertEquals("Look:\n\n```t", shown(code.indexOf("```ts") + 4))
        val close = code.lastIndexOf("```") + 3
        assertEquals(code.substring(0, close), shown(close))
        assertEquals(code, shown(code.length))
    }

    @Test
    fun `holds every fence the reader takes for the block, from its first run`() {
        for (opening in listOf("````clave-st", "``` clave-st", "~~~clave-st", "~~~", "````", "   ```cla")) {
            assertEquals(opening, "Hi\n" to opening, holdStatusTail("Hi\n$opening"))
        }
        // Four spaces are an indented line, never a fence.
        assertEquals("Hi\n    ```cla" to "", holdStatusTail("Hi\n    ```cla"))
    }

    @Test
    fun `lets go of a block once words follow it`() {
        val text = "${block("doing: x")}\n\nAnd then"
        assertEquals(text to "", holdStatusTail(text))
    }

    @Test
    fun `holds nothing of a message that names the tag in prose`() {
        val text = "The fence is tagged clave-status, and here is why"
        assertEquals(text to "", holdStatusTail(text))
    }

    @Test
    fun `writes the card as plain lines, the next step always said`() {
        assertEquals(
            listOf("Doing: x", "Where: y", "To decide: a?", "To decide: b?", "Next: nothing"),
            statusCardLines(StatusCard("x", "y", listOf("a?", "b?"), null)),
        )
        assertEquals(listOf("Next: Merge it"), statusCardLines(StatusCard(next = "Merge it")))
    }

    // Which card is current (status-current.ts).

    @Test
    fun `the current card is the last answer, while the person has not written since`() {
        val status = StatusCard(doing = "x")
        fun user(text: String, withdrawn: Boolean = false) = Entry.User(text, final = true, at = 1, withdrawn = withdrawn)
        fun answer(text: String, withCard: Boolean = false) = Entry.Assistant(text, final = true, at = 1, card = if (withCard) status else null)
        val first = answer("one", withCard = true)
        val last = answer("", withCard = true)
        assertSame(last, currentCard(listOf(user("a"), first, user("b"), last)))
        assertNull(currentCard(listOf(user("a"), first, user("b"))))
        // A message taken back is not a message.
        assertSame(first, currentCard(listOf(user("a"), first, user("b", withdrawn = true))))
        // A later answer without a card makes the earlier one history.
        assertNull(currentCard(listOf(user("a"), first, answer("more"))))
        // An empty frame is not an answer.
        assertSame(first, currentCard(listOf(user("a"), first, answer(""))))
    }

    // What the phone's reducer does with it.

    private fun run(vararg events: SessionEvent): Conversation =
        events.fold(emptyConversation) { state, event -> reduceConversation(state, Action.Event(event, at = 1)) }

    @Test
    fun `a final answer ending on the block carries the card, and its words alone`() {
        val c = run(SessionEvent.AssistantText("The parser works.\n\n${block("doing: the parser", "next: nothing")}", final = true))
        val answer = c.entries.single() as Entry.Assistant
        assertEquals("The parser works.", answer.text)
        assertEquals(StatusCard(doing = "the parser"), answer.card)
    }

    @Test
    fun `while the answer streams, the block is held out of its words`() {
        val c = run(
            SessionEvent.AssistantText("Done.\n\n```clave-st", final = false),
            SessionEvent.AssistantText("atus\ndoing: x\n", final = false),
        )
        val answer = c.entries.single() as Entry.Assistant
        assertEquals("Done.\n\n", answer.text)
        assertNull(answer.card)
        val ended = reduceConversation(c, Action.Event(SessionEvent.AssistantText("```", final = true), at = 2))
        val settled = ended.entries.single() as Entry.Assistant
        assertEquals("Done.", settled.text)
        assertEquals("x", settled.card?.doing)
        assertNull(settled.held)
    }

    @Test
    fun `an answer the stream left holding a tail is read as it stands when the turn ends`() {
        val c = run(SessionEvent.AssistantText("Look:\n```clave-status\ndoing: half", final = false))
        assertEquals("Look:\n", (c.entries.single() as Entry.Assistant).text)
        val idle = reduceConversation(c, Action.Event(SessionEvent.StateChange(AgentState.Idle), at = 2))
        // Never closed: not a card, and every word the agent wrote comes back.
        val answer = idle.entries.single() as Entry.Assistant
        assertEquals("Look:\n```clave-status\ndoing: half", answer.text)
        assertTrue(answer.final)
        assertNull(answer.card)
    }

    @Test
    fun `an answer that is a card alone is still drawn and still answers`() {
        val c = run(
            SessionEvent.UserMessage(text = "status?"),
            SessionEvent.AssistantText(block("next: Merge it"), final = true),
        )
        assertEquals(2, visibleEntries(c.entries).size)
        assertTrue(answeredSince(c.entries))
    }
}
