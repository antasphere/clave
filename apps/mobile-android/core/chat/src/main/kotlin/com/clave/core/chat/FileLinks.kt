/**
 * A file the agent names in a link (PRDCT-6332): which link targets are files of the machine,
 * the line a target points at, and the folder and path the server's `GET /files/read` takes
 * for it.
 *
 * The server bounds every read by its `root`: an absolute folder, and a `path` inside it once
 * links are followed (`packages/server/src/files/service.ts`, `locate`); anything outside is
 * refused with "File is outside the requested directory.". The phone reads a relative path
 * from the session's working folder (the session's `cwd` on the wire) and an absolute one from
 * that folder when it is inside it, else from the file's own folder, as the desktop's shell
 * peek reads an output file (`plugins/chat-view/src/ShellPeek.tsx`). The phone adds no bound of
 * its own: what a paired phone may read is the server's to decide.
 */
package com.clave.core.chat

/** A link's target read as a file: its path as written (decoded) and the line it names, if any. */
data class PathTarget(val path: String, val line: Int? = null)

/** What the server reads for a [PathTarget]: [root] the folder, [path] the file in it, [shown] the
 *  path as the screen names it (from the working folder when it is inside it). */
data class FileLink(val root: String, val path: String, val shown: String, val line: Int? = null) {
    /** The file's name, its last segment. */
    val name: String get() = shown.substringAfterLast('/').ifEmpty { shown }
}

private val SCHEME = Regex("^([a-zA-Z][a-zA-Z0-9+.-]*):(.*)$", RegexOption.DOT_MATCHES_ALL)
private val LINE_SUFFIX = Regex("^(.+?):(\\d+)(?::\\d+)?$")
private val LINE_ANCHOR = Regex("^L(\\d+)(?:C\\d+)?(?:-L?\\d+(?:C\\d+)?)?$")
private val DIGITS = Regex("^\\d+(?::\\d+)?$")

/**
 * A link's target read as a file of the machine, or null when it is not one: a web or mail
 * address, another scheme (`tel:`, `intent:`), an anchor in the page, a path from a home folder
 * the phone cannot know (`~/…`). A `file://` URL is its path. The line it names comes from a
 * `:42` (or `:42:7`) suffix, as agents write `src/Parser.kt:42`, or a `#L42` anchor; any other
 * anchor is dropped.
 */
fun pathTarget(target: String): PathTarget? {
    var text = target.trim()
    if (text.isEmpty() || text.startsWith("#") || text.startsWith("?") || text.startsWith("//") || text.startsWith("~")) return null
    val scheme = SCHEME.find(text)
    if (scheme != null) {
        val name = scheme.groupValues[1]
        val rest = scheme.groupValues[2]
        when {
            name.equals("file", ignoreCase = true) -> {
                // file:///Users/… or file://localhost/Users/…: the path alone.
                val path = rest.removePrefix("//").let { if (it.startsWith("localhost/")) it.removePrefix("localhost") else it }
                if (!path.startsWith("/")) return null
                text = path
            }
            // "Parser.kt:42" reads like a scheme to a URL parser; a name with a dot and a line
            // number after its colon is a file. Any other scheme is not.
            name.contains('.') && DIGITS.matches(rest) -> Unit
            else -> return null
        }
    }
    var line: Int? = null
    val hash = text.indexOf('#')
    if (hash >= 0) {
        line = LINE_ANCHOR.find(text.substring(hash + 1))?.groupValues?.get(1)?.toIntOrNull()
        text = text.substring(0, hash)
    }
    LINE_SUFFIX.find(text)?.let { match ->
        line = match.groupValues[2].toIntOrNull()
        text = match.groupValues[1]
    }
    val path = percentDecoded(text).trim()
    if (path.isEmpty() || path.contains('\u0000')) return null
    return PathTarget(path, line?.takeIf { it > 0 })
}

/** `%20` and its kind decoded as UTF-8; a text that is not well-formed is kept as written. */
private fun percentDecoded(text: String): String {
    if (!text.contains('%')) return text
    val out = StringBuilder()
    val bytes = java.io.ByteArrayOutputStream()
    var i = 0
    while (i < text.length) {
        if (text[i] == '%') {
            if (i + 2 >= text.length) return text
            val hex = text.substring(i + 1, i + 3).toIntOrNull(16) ?: return text
            bytes.write(hex)
            i += 3
        } else {
            // A run of escapes is one UTF-8 sequence: decoded whole before the next plain character.
            if (bytes.size() > 0) out.append(String(bytes.toByteArray(), Charsets.UTF_8)).also { bytes.reset() }
            out.append(text[i])
            i++
        }
    }
    if (bytes.size() > 0) out.append(String(bytes.toByteArray(), Charsets.UTF_8))
    return out.toString()
}

/** [path] with its `.` and empty segments gone and each `..` taking its parent away; a `..` above a
 *  relative path's start is kept, for the server to refuse. */
fun normalizePath(path: String): String {
    val absolute = path.startsWith("/")
    val out = ArrayList<String>()
    for (segment in path.split('/')) {
        when (segment) {
            "", "." -> Unit
            ".." -> if (out.isNotEmpty() && out.last() != "..") out.removeAt(out.lastIndex) else if (!absolute) out.add("..")
            else -> out.add(segment)
        }
    }
    val joined = out.joinToString("/")
    return if (absolute) "/$joined" else joined
}

/**
 * What the server reads for [target], from a session whose working folder is [cwd]: null when
 * the path is relative and the folder is not known yet (the session is not listed).
 */
fun resolveFile(target: PathTarget, cwd: String?): FileLink? {
    val folder = cwd?.trim()?.takeIf { it.startsWith("/") }?.let(::normalizePath)
    if (target.path.startsWith("/")) {
        val absolute = normalizePath(target.path)
        if (folder != null && folder != "/" && absolute.startsWith("$folder/")) {
            val inside = absolute.removePrefix("$folder/")
            return FileLink(folder, inside, inside, target.line)
        }
        val parent = absolute.substringBeforeLast('/').ifEmpty { "/" }
        return FileLink(parent, absolute, absolute, target.line)
    }
    if (folder == null) return null
    val relative = normalizePath(target.path)
    if (relative.isEmpty()) return null
    return FileLink(folder, relative, relative, target.line)
}

private val MARKDOWN = setOf("md", "markdown", "mdx")

/** Whether a file reads as Markdown, by its extension. */
fun isMarkdownPath(path: String): Boolean = path.substringAfterLast('/').substringAfterLast('.', "").lowercase() in MARKDOWN

/** How many lines the file screen lays out at most: a phone lays out every line it is handed. */
const val FILE_LINES: Int = 2_000

/** How many characters the file screen lays out at most. */
const val FILE_CHARS: Int = 200_000

/** What the file screen shows of a text: its first [lines] lines, and whether that is not all of it. */
data class FileExcerpt(val text: String, val lines: Int, val cut: Boolean)

/**
 * The first [maxLines] lines of [content], at most [maxChars] characters, cut at a line's end; [serverCut]
 * says the server already sent only the start of the file (its 1 MiB bound).
 */
fun fileExcerpt(content: String, serverCut: Boolean = false, maxLines: Int = FILE_LINES, maxChars: Int = FILE_CHARS): FileExcerpt {
    val all = content.removeSuffix("\n").split('\n')
    val kept = ArrayList<String>()
    var chars = 0
    var clipped = false
    for (line in all) {
        if (kept.size >= maxLines) break
        if (kept.isNotEmpty() && chars + line.length + 1 > maxChars) break
        // A single line longer than the whole bound (a minified file) is kept to the bound.
        if (line.length > maxChars) clipped = true
        kept.add(if (line.length > maxChars) line.substring(0, maxChars) else line)
        chars += line.length + 1
    }
    val cut = serverCut || clipped || kept.size < all.size
    return FileExcerpt(kept.joinToString("\n"), kept.size, cut)
}
