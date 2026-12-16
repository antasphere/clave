package com.clave.android

import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.os.Bundle
import android.os.ParcelFileDescriptor
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.clave.android.ui.NO_APP_FOR_LINK
import com.clave.android.ui.openLink
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The intent a tapped link becomes, on the device. An app's filter matches a scheme as it is
 * written, so a link typed "HTTPS://…" must be handed over as "https://…": as written it
 * resolves to no app and the person reads "No app on this phone opens that link."
 */
@RunWith(AndroidJUnit4::class)
class LinkIntentTest {
    private val context: Context = InstrumentationRegistry.getInstrumentation().targetContext

    /** Keeps the intents instead of starting them, so no browser opens over the tests. */
    private class Recording(base: Context) : ContextWrapper(base) {
        val started = mutableListOf<Intent>()

        override fun startActivity(intent: Intent) {
            started += intent
        }

        override fun startActivity(intent: Intent, options: Bundle?) {
            started += intent
        }
    }

    /**
     * Whether the system resolves a VIEW of [link] to an app, asked through the shell: the app
     * itself may not see the browser (package visibility), though it may start it.
     */
    private fun resolves(link: String): Boolean {
        val command = "cmd package resolve-activity --brief -a android.intent.action.VIEW -d $link"
        val out = InstrumentationRegistry.getInstrumentation().uiAutomation.executeShellCommand(command)
        val answer = ParcelFileDescriptor.AutoCloseInputStream(out).bufferedReader().use { it.readText() }
        return answer.isNotBlank() && "No activity found" !in answer
    }

    @Test
    fun aLinkTypedInCapitalsIsHandedOverUnderALowerCaseScheme() {
        val recording = Recording(context)
        val notices = mutableListOf<String>()
        openLink(recording, "HTTPS://Clave.app/Changelog", notices::add)
        val intent = recording.started.single()
        assertEquals(Intent.ACTION_VIEW, intent.action)
        assertEquals("https", intent.data?.scheme)
        assertEquals("https://Clave.app/Changelog", intent.dataString)
        assertTrue("nothing to say: the link opens", NO_APP_FOR_LINK !in notices)
    }

    @Test
    fun whereAWebPageOpensALinkTypedInCapitalsOpensToo() {
        // Only where a browser is installed: the lowest image this app runs on may have none.
        assumeTrue("a browser opens https://clave.app here", resolves("https://clave.app"))
        // The platform's rule this rests on: the link under its scheme as typed resolves to nothing.
        assertTrue("as typed, nothing resolves it", !resolves("HTTPS://clave.app"))
        val recording = Recording(context)
        openLink(recording, "HTTPS://clave.app", {})
        val handed = recording.started.single().dataString
        assertNotNull(handed)
        assertTrue("an app resolves the link as it was handed over: $handed", resolves(handed!!))
    }
}
