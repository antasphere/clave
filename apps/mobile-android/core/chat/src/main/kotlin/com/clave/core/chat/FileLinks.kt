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
data class FileLink(val root: String, val path: String, val shown: String, val line: Int? = null, val inside: Boolean = false) {
    /** The file's name, its last segment. */
    val name: String get() = shown.substringAfterLast('/').ifEmpty { shown }

    /** The file's whole path on the machine. */
    val absolute: String get() = if (path.startsWith("/")) path else "${root.trimEnd('/')}/$path"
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
 * What the server reads for [target]: a relative path from [folder] (the session's working
 * folder, or the folder of the file the link was in), null when that folder is not known; and
 * whether the file is [FileLink.inside] the session's working folder [cwd].
 *
 * Why inside matters (Valentin's decision of 14 December 2026): a link is words an agent wrote,
 * and an agent can be led by what it read to name any file of the machine (a key, a token, a
 * mail). A file of the session's own folder is the work, so it opens on a tap; any other file
 * first asks the person, with its whole path, before a byte is read. The decision is taken on
 * the normalised absolute path (`.` and `..` resolved), never on the string as written:
 * `docs/../../x` is outside, `/a/project` is not inside `/a/proj`.
 *
 * Inside, the file is read from the working folder; outside, from its own folder, as the
 * desktop's shell peek reads an output file, so a file the person agreed to open is not
 * refused for lying above the folder.
 */
fun resolveFile(target: PathTarget, folder: String?, cwd: String? = folder): FileLink? {
    val absolute = if (target.path.startsWith("/")) {
        normalizePath(target.path)
    } else {
        val base = folder?.trim()?.takeIf { it.startsWith("/") } ?: return null
        normalizePath("$base/${target.path}")
    }
    if (absolute == "/") return null
    val session = cwd?.trim()?.takeIf { it.startsWith("/") }?.let(::normalizePath)
    // Strictly under the folder, by whole segments: the folder itself is not a file in it.
    val prefix = if (session == "/") "/" else "$session/"
    if (session != null && absolute.startsWith(prefix) && absolute.length > prefix.length) {
        val inside = absolute.removePrefix(prefix)
        return FileLink(session, inside, inside, target.line, inside = true)
    }
    val parent = absolute.substringBeforeLast('/').ifEmpty { "/" }
    return FileLink(parent, absolute, absolute, target.line, inside = false)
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
