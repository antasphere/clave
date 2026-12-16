package com.clave.android.ui

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import com.clave.core.chat.FileLink
import com.clave.core.chat.PathTarget
import com.clave.core.chat.pathTarget
import com.clave.core.chat.resolveFile

/*
 * What a tap on a link of a conversation does. An agent writes any text as a link's target:
 * a web page, a mail address, but also a file of the Mac ("src/Parser.kt"), an `intent:` or
 * a `tel:`. The phone opens what a person expects a link to open and nothing else: a web page or
 * a mail address in their apps, a file of the machine on the phone's own read-only file screen
 * (read through the machine's server, never a file of the phone), anything else copied.
 */

/** What a link's target is to the phone. */
sealed interface LinkTarget {
    /** A web page or a mail address: handed to the system, which opens the browser or the mail app.
     *  Its scheme is in lower case: the apps' filters match a scheme as written, so "HTTPS://" opens nothing. */
    data class Open(val url: String) : LinkTarget

    /** A file of the machine (PRDCT-6332): an absolute path, a path from the session's working
     *  folder, a `file://` URL; with the line a `:42` or `#L42` names. Read from the machine,
     *  never handed to the system. */
    data class File(val target: PathTarget) : LinkTarget

    /** Anything else (another scheme, an anchor): nothing on the phone opens it, so it is copied, to be used where it means something. */
    data class Copy(val text: String) : LinkTarget
}

/** The schemes a tap may open: the web's two and mail. Never `intent:`, `file:`, `content:`, `tel:` or an app's own. */
private val OPENED_SCHEMES = setOf("http", "https", "mailto")

/**
 * Sorts a link's target: one of the [OPENED_SCHEMES], whatever its case, is opened (a web
 * address must name a host) under its scheme in lower case; a path is a file of the machine
 * ([pathTarget]); everything else is copied as written.
 */
fun linkTarget(url: String): LinkTarget {
    val trimmed = url.trim()
    val scheme = trimmed.substringBefore(':', missingDelimiterValue = "").lowercase()
    if (scheme !in OPENED_SCHEMES) return pathTarget(trimmed)?.let { LinkTarget.File(it) } ?: LinkTarget.Copy(trimmed)
    val rest = trimmed.substringAfter(':')
    val host = rest.removePrefix("//").substringBefore('/').substringBefore('?').substringBefore('#')
    val opens = if (scheme == "mailto") rest.isNotBlank() else rest.startsWith("//") && host.isNotBlank()
    return if (opens) LinkTarget.Open("$scheme:$rest") else LinkTarget.Copy(trimmed)
}

/** The intent that opens [target]: its scheme normalised, as the platform asks of a link that was typed. */
internal fun viewIntent(target: LinkTarget.Open): Intent = Intent(Intent.ACTION_VIEW, Uri.parse(target.url).normalizeScheme())

const val LINK_COPIED: String = "Not a web link: copied, to use on the Mac."
const val PATH_COPIED: String = "Path copied, to use on the Mac."
const val NO_APP_FOR_LINK: String = "No app on this phone opens that link."

/**
 * A tap on a link: a web page or a mail address opens in its app; a file of the machine goes to
 * [openFile], read from [folder] when its path is relative (the session's working folder, or the
 * folder of the file a link was in) and judged inside or outside the session's working folder
 * [cwd] ([resolveFile]: outside asks first); any other target, and a relative path with no
 * folder known, is copied and [notice] says so, rather than failing ten seconds on a link
 * nothing here can open.
 */
fun openLink(
    context: Context,
    url: String,
    notice: (String) -> Unit,
    folder: String? = null,
    openFile: ((FileLink) -> Unit)? = null,
    cwd: String? = folder,
) {
    when (val target = linkTarget(url)) {
        is LinkTarget.Open -> try {
            context.startActivity(viewIntent(target))
        } catch (_: ActivityNotFoundException) {
            notice(NO_APP_FOR_LINK)
        }
        is LinkTarget.File -> {
            val file = resolveFile(target.target, folder, cwd)
            if (file != null && openFile != null) openFile(file) else copyText(context, url.trim(), "Link", notice, LINK_COPIED)
        }
        is LinkTarget.Copy -> copyText(context, target.text, "Link", notice, LINK_COPIED)
    }
}

/** Puts [text] on the clipboard under [label] and says [said]. */
fun copyText(context: Context, text: String, label: String, notice: (String) -> Unit, said: String) {
    val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
    clipboard?.setPrimaryClip(ClipData.newPlainText(label, text))
    notice(said)
}
