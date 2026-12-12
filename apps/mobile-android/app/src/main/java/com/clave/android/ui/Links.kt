package com.clave.android.ui

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri

/*
 * What a tap on a link of a conversation does. An agent writes any text as a link's target:
 * a web page, a mail address, but also a file of the Mac ("src/Parser.kt"), an `intent:` or
 * a `tel:`. The phone opens what a person expects a link to open and nothing else.
 */

/** What a link's target is to the phone. */
sealed interface LinkTarget {
    /** A web page or a mail address: handed to the system, which opens the browser or the mail app.
     *  Its scheme is in lower case: the apps' filters match a scheme as written, so "HTTPS://" opens nothing. */
    data class Open(val url: String) : LinkTarget

    /** Anything else (a path of the Mac, another scheme): nothing on the phone opens it, so it is copied, to be used where it means something. */
    data class Copy(val text: String) : LinkTarget
}

/** The schemes a tap may open: the web's two and mail. Never `intent:`, `file:`, `content:`, `tel:` or an app's own. */
private val OPENED_SCHEMES = setOf("http", "https", "mailto")

/**
 * Sorts a link's target: one of the [OPENED_SCHEMES], whatever its case, is opened (a web
 * address must name a host) under its scheme in lower case; everything else, a relative path
 * first of all, is copied as written.
 */
fun linkTarget(url: String): LinkTarget {
    val trimmed = url.trim()
    val scheme = trimmed.substringBefore(':', missingDelimiterValue = "").lowercase()
    if (scheme !in OPENED_SCHEMES) return LinkTarget.Copy(trimmed)
    val rest = trimmed.substringAfter(':')
    val host = rest.removePrefix("//").substringBefore('/').substringBefore('?').substringBefore('#')
    val opens = if (scheme == "mailto") rest.isNotBlank() else rest.startsWith("//") && host.isNotBlank()
    return if (opens) LinkTarget.Open("$scheme:$rest") else LinkTarget.Copy(trimmed)
}

/** The intent that opens [target]: its scheme normalised, as the platform asks of a link that was typed. */
internal fun viewIntent(target: LinkTarget.Open): Intent = Intent(Intent.ACTION_VIEW, Uri.parse(target.url).normalizeScheme())

const val LINK_COPIED: String = "Not a web link: copied, to use on the Mac."
const val NO_APP_FOR_LINK: String = "No app on this phone opens that link."

/**
 * A tap on a link: a web page or a mail address opens in its app; any other target is copied
 * and [notice] says so, rather than failing ten seconds on a link nothing here can open.
 */
fun openLink(context: Context, url: String, notice: (String) -> Unit) {
    when (val target = linkTarget(url)) {
        is LinkTarget.Open -> try {
            context.startActivity(viewIntent(target))
        } catch (_: ActivityNotFoundException) {
            notice(NO_APP_FOR_LINK)
        }
        is LinkTarget.Copy -> {
            val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
            clipboard?.setPrimaryClip(ClipData.newPlainText("Link", target.text))
            notice(LINK_COPIED)
        }
    }
}
