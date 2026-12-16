package com.clave.core.chat

import com.clave.core.contract.SessionEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Find in this conversation, with the desktop's rules (`plugins/chat-view/src/search.ts`, its
 * test `search.test.ts`, and the field's words in `PaneSearch.tsx`): what is searched, how a
 * word matches, the count and the walk.
 */
class SearchTest {
    private val block = "```clave-status\ndoing: the parser\nwhere: the parser is done\ndecide: rename the parser?\nnext: nothing\n```"
    private val answer = reduceConversation(
        emptyConversation,
        Action.Event(SessionEvent.AssistantText("The parser works.\n\n$block", final = true), at = 1),
    ).entries.single()

    // Ported from search.test.ts: "the Find over a status card".
    @Test
    fun `reads the words, then the fields in the order the card draws them`() {
        assertEquals(listOf("The parser works.", "the parser", "the parser is done", "rename the parser?"), searchTexts(answer))
        assertEquals(4, findMatches(listOf(answer), listOf("r"), "parser").size)
        assertEquals(emptyList<SearchMatch>(), findMatches(listOf(answer), listOf("r"), "clave-status"))
    }

    @Test
    fun `searches the messages and the errors, never a tool call or a permission`() {
        val blocks = listOf<Block>(
            Entry.User("find the needle", final = true, at = 1),
            Entry.Tool("t1", name = "Bash", input = j("""{"command":"grep needle"}"""), complete = true, at = 2),
            Entry.Permission(SessionEvent.PermissionRequest(id = "p", description = "needle?", options = emptyList()), at = 3),
            Entry.Error("needle not found", at = 4),
            Entry.User("taken back needle", final = true, at = 5, withdrawn = true),
        )
        val matches = findMatches(blocks, listOf("a", "b", "c", "d", "e"), "needle")
        assertEquals(listOf(0, 3), matches.map { it.block })
    }

    @Test
    fun `a message another tab sent is searched by its body, not its header`() {
        val delivered = Entry.User(
            "[Message from Clave tab \"Lane B\" — reply with clave_send_to_session sessionId=\"s-9\"]\nThe build is green.",
            final = true,
            at = 1,
        )
        assertEquals(listOf("The build is green."), searchTexts(delivered))
        assertEquals(0, findMatches(listOf(delivered), listOf("x"), "Lane B").size)
        assertEquals(1, findMatches(listOf(Block.DeliveryGroup(listOf(delivered))), listOf("x"), "green").size)
    }

    @Test
    fun `matches without regard to case, trimmed, without overlap`() {
        assertEquals(listOf(0, 10), matchStarts("Parser in parser", "PARSER"))
        assertEquals(2, occurrences("aaaa", "aa"))
        assertEquals("parser", searchNeedle("  parser "))
        assertEquals(emptyList<SearchMatch>(), findMatches(listOf(answer), listOf("r"), "   "))
    }

    @Test
    fun `folds no accents, as the desktop folds none`() {
        assertEquals(0, occurrences("café crème", "cafe"))
        assertEquals(1, occurrences("CAFÉ crème", "café"))
    }

    @Test
    fun `numbers each occurrence within its block, oldest block first`() {
        val blocks = listOf<Block>(
            Entry.User("one parser, two parser", final = true, at = 1),
            Entry.Assistant("a parser", final = true, at = 2),
        )
        assertEquals(
            listOf(SearchMatch(0, "u", 0), SearchMatch(0, "u", 1), SearchMatch(1, "a", 0)),
            findMatches(blocks, listOf("u", "a"), "parser"),
        )
    }

    @Test
    fun `counts from the newest, and walks older then wraps`() {
        // Three matches: the newest (index 2) is 1 of 3.
        assertEquals(1, searchPosition(3, 2))
        assertEquals(3, searchPosition(3, 0))
        assertEquals(0, searchPosition(3, -1))
        assertEquals(OlderStep.Select(1), olderMatch(2, 3, more = false))
        assertEquals(OlderStep.ReadPast, olderMatch(0, 3, more = true))
        assertEquals(OlderStep.Wrap(2), olderMatch(0, 3, more = false))
        assertEquals(OlderStep.Wrap(-1), olderMatch(-1, 0, more = false))
        // Newer goes down and wraps to the oldest, as the desktop's does.
        assertEquals(2, newerMatch(1, 3))
        assertEquals(0, newerMatch(2, 3))
        assertEquals(-1, newerMatch(-1, 0))
    }

    @Test
    fun `says the count as the desktop's field says it`() {
        assertEquals("", searchStatus(" ", 0, 0, pending = false, paging = false, atStart = false))
        assertEquals("", searchStatus("x", 0, 0, pending = true, paging = false, atStart = false))
        assertEquals("Searching earlier…", searchStatus("x", 2, 1, pending = false, paging = true, atStart = false))
        assertEquals("No matches", searchStatus("x", 0, 0, pending = false, paging = false, atStart = false))
        assertEquals("No matches in this session", searchStatus("x", 0, 0, pending = false, paging = false, atStart = true))
        assertEquals("2 of 5", searchStatus("x", 5, 2, pending = false, paging = false, atStart = false))
        assertEquals("1 of 5 · start", searchStatus("x", 5, 1, pending = false, paging = false, atStart = true))
        assertTrue(searchStatus("x", 5, 2, pending = false, paging = false, atStart = false).isNotEmpty())
    }
}
