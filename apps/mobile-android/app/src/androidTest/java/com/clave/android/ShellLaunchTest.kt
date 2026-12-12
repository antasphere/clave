package com.clave.android

import android.app.Activity
import android.app.Application
import android.os.Bundle
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import androidx.compose.ui.platform.ViewRootForTest
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.clave.android.fake.FakeMachineServer
import com.clave.android.ui.LAUNCH_COVER
import com.clave.core.state.LAST_MACHINE_KEY
import java.util.concurrent.CopyOnWriteArrayList
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.rules.RuleChain
import org.junit.runner.RunWith

/** A line only Machines draws. */
private const val MACHINES_LINE = "Your Macs and Clave servers"

/** What a recorded frame holds in place of the launch's cover, when it is drawn. */
private const val COVERED = "<launch cover>"

/**
 * Every text the activity's window holds each time it is drawn, from its creation, and
 * whether the launch's cover is over them. Read off the Compose roots on the main thread,
 * inside the draw itself, so what is recorded is what the frame held.
 */
private class DrawnFrames : ExternalResource(), Application.ActivityLifecycleCallbacks {
    val frames = CopyOnWriteArrayList<Set<String>>()

    private val application get() = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as Application

    override fun before() = application.registerActivityLifecycleCallbacks(this)

    override fun after() = application.unregisterActivityLifecycleCallbacks(this)

    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {
        val decor = activity.window.decorView
        decor.viewTreeObserver.addOnDrawListener { frames += textsOf(decor) }
    }

    private fun textsOf(view: View): Set<String> {
        val texts = LinkedHashSet<String>()
        fun walk(node: SemanticsNode) {
            node.config.getOrNull(SemanticsProperties.Text)?.forEach { texts += it.text }
            if (node.config.getOrNull(SemanticsProperties.TestTag) == LAUNCH_COVER) texts += COVERED
            node.children.forEach(::walk)
        }
        fun visit(v: View) {
            if (v is ViewRootForTest) walk(v.semanticsOwner.unmergedRootSemanticsNode)
            if (v is ViewGroup) for (i in 0 until v.childCount) visit(v.getChildAt(i))
        }
        visit(view)
        return texts
    }

    override fun onActivityStarted(activity: Activity) = Unit
    override fun onActivityResumed(activity: Activity) = Unit
    override fun onActivityPaused(activity: Activity) = Unit
    override fun onActivityStopped(activity: Activity) = Unit
    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit
    override fun onActivityDestroyed(activity: Activity) = Unit
}

/**
 * A cold launch on a phone that has a machine to open on: the first frame the window shows
 * is that machine's Home. Machines, which the navigation graph starts on, is only ever laid
 * under the launch's cover (and the system's splash), never shown on the way.
 */
@RunWith(AndroidJUnit4::class)
class ShellLaunchTest {
    private val server = FakeMachineServer(TOKEN)
    private val nonce = Integer.toHexString((System.nanoTime() and 0xffffff).toInt())
    private val drawn = DrawnFrames()
    private val rule = createAndroidComposeRule<MainActivity>()

    private val start = ShellStart { owner ->
        val machine = owner.store.addDeveloperMachine(server.url, TOKEN, "$SHELL_STAND_IN$nonce")
        owner.kv.set(LAST_MACHINE_KEY, machine.id)
    }

    @get:Rule
    val chain: RuleChain = RuleChain.outerRule(start).around(drawn).around(rule)

    @Test
    fun theFirstFrameOfAColdLaunchIsTheLastMachinesHome() {
        try {
            rule.waitUntil(SHELL_WAIT_MS) {
                rule.onAllNodesWithContentDescription("Workspace: Scratch").fetchSemanticsNodes().isNotEmpty()
            }
            val frames = drawn.frames.toList()
            assertTrue("the window drew", frames.isNotEmpty())
            val shown = frames.filter { COVERED !in it }
            assertTrue("the first frame shown is Home (its Recent section): ${shown.firstOrNull()}", "Recent" in shown.first())
            assertFalse("no frame ever showed Machines: ${shown.firstOrNull { MACHINES_LINE in it }}", shown.any { MACHINES_LINE in it })
        } finally {
            server.close()
        }
    }

    /**
     * The splash lets go once the stack is laid. Compose's tests read the screens' semantics
     * under a splash that never lifts, so this reads the hold itself: the app said the stack
     * is laid, well before the hold's own upper bound would have, and no splash view is left
     * over the window.
     */
    @Test
    fun theSplashLetsGoOnceTheStackIsLaid() {
        try {
            rule.waitUntil(SHELL_WAIT_MS) {
                rule.onAllNodesWithContentDescription("Workspace: Scratch").fetchSemanticsNodes().isNotEmpty()
            }
            assertTrue("the test's wait is shorter than the hold's upper bound", LAID_WITHIN_MS < SPLASH_MAX_MS)
            val asked = SystemClock.elapsedRealtime()
            while (!rule.runOnUiThread<Boolean> { rule.activity.splash.laid }) {
                assertTrue(
                    "Home is on screen and the app never said its launch stack is laid: the splash would stay until its upper bound",
                    SystemClock.elapsedRealtime() - asked < LAID_WITHIN_MS,
                )
                SystemClock.sleep(50)
            }
            val left = rule.runOnUiThread<List<String>> { splashViewsIn(rule.activity.window.decorView) }
            assertTrue("no splash view is left over the window: $left", left.isEmpty())
        } finally {
            server.close()
        }
    }

    /** The class names of the splash views in a window's hierarchy: the system's, by its name, so the test reads the same on every Android. */
    private fun splashViewsIn(view: View): List<String> {
        val here = listOfNotNull(view.javaClass.name.takeIf { it.contains("SplashScreenView") })
        return if (view is ViewGroup) here + (0 until view.childCount).flatMap { splashViewsIn(view.getChildAt(it)) } else here
    }

    private companion object {
        const val TOKEN = "test-token"

        /** The app says the stack is laid as Home appears; the hold's own bound is 10 s. */
        const val LAID_WITHIN_MS = 3_000L
    }
}
