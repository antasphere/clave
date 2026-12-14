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
            FileLink("/Users/ada/code/clave", "src/Parser.kt", "src/Parser.kt", 42, inside = true),
            resolveFile(PathTarget("src/Parser.kt", 42), "/Users/ada/code/clave/"),
        )
        assertEquals(
            FileLink("/Users/ada/code/clave", "README.md", "README.md", inside = true),
            resolveFile(PathTarget("./docs/../README.md"), "/Users/ada/code/clave"),
        )
        // No folder known yet: a relative path cannot be read.
        assertNull(resolveFile(PathTarget("src/Parser.kt"), null))
        assertNull(resolveFile(PathTarget("src/Parser.kt"), "relative/folder"))
    }

    // Which files open on a tap and which ask first (Valentin's decision, 14 December 2026):
    // inside the session's working folder opens; anything else, decided on the normalised path,
    // asks before it is read, and is then read from its own folder.

    @Test
    fun `a path inside the working folder opens, one outside it asks first`() {
        val cwd = "/a/proj"
        assertTrue(resolveFile(PathTarget("src/A.kt"), cwd)!!.inside)
        assertTrue(resolveFile(PathTarget("/a/proj/src/A.kt"), cwd)!!.inside)
        val outside = resolveFile(PathTarget("/etc/hosts", 3), cwd)!!
        assertEquals(FileLink("/etc", "/etc/hosts", "/etc/hosts", 3, inside = false), outside)
        assertEquals("/etc/hosts", outside.absolute)
        // No working folder known: an absolute path is outside every folder the phone knows.
        assertFalse(resolveFile(PathTarget("/a/proj/src/A.kt"), null)!!.inside)
    }

    @Test
    fun `a relative path that climbs out with dots is outside, read from where it lands`() {
        val escaped = resolveFile(PathTarget("../secrets.txt"), "/a/proj")!!
        assertEquals(FileLink("/a", "/a/secrets.txt", "/a/secrets.txt", inside = false), escaped)
        assertEquals("/a/secrets.txt", escaped.absolute)
        // Dots that come back in stay inside: decided on the normalised path, never the raw one.
        assertTrue(resolveFile(PathTarget("docs/../../proj/README.md"), "/a/proj")!!.inside)
        assertEquals("README.md", resolveFile(PathTarget("docs/../../proj/README.md"), "/a/proj")!!.path)
        assertFalse(resolveFile(PathTarget("/a/proj/../other/x.md"), "/a/proj")!!.inside)
    }

    @Test
    fun `a sibling folder whose name starts with the working folder's is outside`() {
        val sibling = resolveFile(PathTarget("/a/project/x.md"), "/a/proj")!!
        assertFalse(sibling.inside)
        assertEquals("/a/project", sibling.root)
        assertFalse(resolveFile(PathTarget("../project/x.md"), "/a/proj")!!.inside)
        // The folder itself is not a file inside it.
        assertFalse(resolveFile(PathTarget("/a/proj"), "/a/proj")!!.inside)
    }

    @Test
    fun `a file URL is inside or outside by its path`() {
        assertTrue(resolveFile(pathTarget("file:///a/proj/docs/plan.md")!!, "/a/proj")!!.inside)
        assertFalse(resolveFile(pathTarget("file:///a/project/plan.md")!!, "/a/proj")!!.inside)
        assertFalse(resolveFile(pathTarget("file:///etc/passwd")!!, "/a/proj")!!.inside)
    }

    @Test
    fun `a link inside a file reads from that file's folder and is judged against the session's`() {
        // docs/plan.md links ../src/B.kt: read from docs/, inside the session's folder.
        val sibling = resolveFile(PathTarget("../src/B.kt"), folder = "/a/proj/docs", cwd = "/a/proj")!!
        assertEquals(FileLink("/a/proj", "src/B.kt", "src/B.kt", inside = true), sibling)
        // ../../x climbs out of the session's folder, though only one level above the file's.
        assertFalse(resolveFile(PathTarget("../../x.md"), folder = "/a/proj/docs", cwd = "/a/proj")!!.inside)
        assertFalse(resolveFile(PathTarget("x.md"), folder = "/a/proj/docs", cwd = "/b")!!.inside)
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
