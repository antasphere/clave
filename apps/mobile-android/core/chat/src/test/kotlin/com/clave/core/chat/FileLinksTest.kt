package com.clave.core.chat

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A file the agent names: which targets are files, their line, and what the server reads for them. */
class FileLinksTest {
    @Test
    fun `reads a relative or an absolute path, with the line it names`() {
        assertEquals(PathTarget("src/Parser.kt"), pathTarget("src/Parser.kt"))
        assertEquals(PathTarget("src/Parser.kt", 42), pathTarget("src/Parser.kt:42"))
        assertEquals(PathTarget("src/Parser.kt", 42), pathTarget("src/Parser.kt:42:7"))
        assertEquals(PathTarget("Parser.kt", 42), pathTarget("Parser.kt:42"))
        assertEquals(PathTarget("/Users/ada/code/a.md"), pathTarget(" /Users/ada/code/a.md "))
        assertEquals(PathTarget("docs/guide.md", 12), pathTarget("docs/guide.md#L12"))
        assertEquals(PathTarget("docs/guide.md", 12), pathTarget("docs/guide.md#L12-L20"))
        // Any other anchor is a heading of the page: the file, from its start.
        assertEquals(PathTarget("docs/guide.md"), pathTarget("docs/guide.md#install"))
        assertEquals(PathTarget("./README.md"), pathTarget("./README.md"))
        assertEquals(PathTarget("my notes.md"), pathTarget("my%20notes.md"))
        assertEquals(PathTarget("/Users/ada/é.md"), pathTarget("file:///Users/ada/%C3%A9.md"))
        assertEquals(PathTarget("/Users/ada/a.md"), pathTarget("file://localhost/Users/ada/a.md"))
        // A line zero is no line.
        assertEquals(PathTarget("a.kt"), pathTarget("a.kt:0"))
    }

    @Test
    fun `a web or mail address, another scheme, an anchor or a home path is not a file`() {
        for (target in listOf(
            "https://example.com/a.md", "mailto:ada@example.com", "tel:123", "intent://x#Intent;end",
            "content://media/1", "javascript:alert(1)", "#section", "", "  ", "~/notes.md", "//host/a.md",
            "file://other-host/a.md", "Makefile:all",
        )) {
            assertNull(target, pathTarget(target))
        }
    }

    @Test
    fun `reads a relative path from the session's working folder`() {
        assertEquals(
            FileLink("/Users/ada/code/clave", "src/Parser.kt", "src/Parser.kt", 42),
            resolveFile(PathTarget("src/Parser.kt", 42), "/Users/ada/code/clave/"),
        )
        assertEquals(
            FileLink("/Users/ada/code/clave", "README.md", "README.md"),
            resolveFile(PathTarget("./docs/../README.md"), "/Users/ada/code/clave"),
        )
        // Above the folder is the server's to refuse: kept, not quietly dropped.
        assertEquals("../secrets.txt", resolveFile(PathTarget("../secrets.txt"), "/Users/ada/code/clave")?.path)
        // No folder known yet: a relative path cannot be read.
        assertNull(resolveFile(PathTarget("src/Parser.kt"), null))
        assertNull(resolveFile(PathTarget("src/Parser.kt"), "relative/folder"))
    }

    @Test
    fun `reads an absolute path from the working folder when inside it, else from its own folder`() {
        assertEquals(
            FileLink("/Users/ada/code/clave", "docs/a.md", "docs/a.md"),
            resolveFile(PathTarget("/Users/ada/code/clave/docs/a.md"), "/Users/ada/code/clave"),
        )
        assertEquals(
            FileLink("/Users/ada/notes", "/Users/ada/notes/plan.md", "/Users/ada/notes/plan.md", 3),
            resolveFile(PathTarget("/Users/ada/notes/plan.md", 3), "/Users/ada/code/clave"),
        )
        // A sibling folder that merely starts like the working folder is not inside it.
        assertEquals("/Users/ada/code/clave-2", resolveFile(PathTarget("/Users/ada/code/clave-2/a.md"), "/Users/ada/code/clave")?.root)
        assertEquals(FileLink("/", "/etc", "/etc"), resolveFile(PathTarget("/etc"), null))
        assertEquals("plan.md", resolveFile(PathTarget("/Users/ada/notes/plan.md"), null)?.name)
    }

    @Test
    fun `normalises a path's dots and doubled slashes`() {
        assertEquals("/a/c", normalizePath("/a//b/../c/."))
        assertEquals("/", normalizePath("/.."))
        assertEquals("../../x", normalizePath("../a/../../x"))
    }

    @Test
    fun `knows a Markdown file by its extension`() {
        assertTrue(isMarkdownPath("docs/Guide.MD"))
        assertTrue(isMarkdownPath("a.markdown"))
        assertFalse(isMarkdownPath("src/Parser.kt"))
        assertFalse(isMarkdownPath("md"))
    }

    @Test
    fun `shows the first lines of a long file and says it is cut`() {
        val content = (1..10).joinToString("\n") { "line $it" } + "\n"
        assertEquals(FileExcerpt((1..10).joinToString("\n") { "line $it" }, 10, cut = false), fileExcerpt(content))
        val short = fileExcerpt(content, maxLines = 3)
        assertEquals("line 1\nline 2\nline 3", short.text)
        assertEquals(3, short.lines)
        assertTrue(short.cut)
        assertTrue(fileExcerpt(content, serverCut = true).cut)
        val narrow = fileExcerpt("abcdef\nghij", maxChars = 8)
        assertEquals("abcdef", narrow.text)
        assertTrue(narrow.cut)
        assertTrue(fileExcerpt("x".repeat(20), maxChars = 8).let { it.text.length == 8 && it.cut })
    }
}
