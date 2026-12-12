package com.clave.android

/**
 * The system's splash, kept over the window until the app has laid its launch stack. Android
 * 12 and later hand the splash's view to the app at its first frame ([handedOver], with the
 * way to remove it); the app says when the stack is laid ([launchLaid]). Whichever comes
 * second removes the splash, once. [SPLASH_MAX_MS] after the activity was created the splash
 * goes whatever the app said: the activity calls [launchLaid] itself then, so a launch that
 * never reports is a late first screen, never a splash that stays.
 */
internal class SplashHold {
    /** The app laid its launch stack (or the upper bound passed): the splash may go, or is gone. */
    var laid: Boolean = false
        private set

    /** How many times a splash was taken off the window: one per splash handed over, never two. */
    var removed: Int = 0
        private set

    private var remove: (() -> Unit)? = null

    /** The system handed the splash over; [remove] takes it off the window. */
    fun handedOver(remove: () -> Unit) {
        if (laid) take(remove) else this.remove = remove
    }

    /** The launch stack is laid; a second call changes nothing. */
    fun launchLaid() {
        laid = true
        remove?.let(::take)
        remove = null
    }

    private fun take(remove: () -> Unit) {
        removed++
        remove()
    }
}

/**
 * The longest the splash is held once the activity exists: past the wait the app gives the
 * stored login and the laying of its stack together, so it only ever ends a launch that
 * lost its way.
 */
internal const val SPLASH_MAX_MS: Long = 10_000
