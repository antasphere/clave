package com.clave.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SplashHoldTest {
    @Test
    fun aSplashHandedOverFirstStaysUntilTheStackIsLaid() {
        val hold = SplashHold()
        var removals = 0
        hold.handedOver { removals++ }
        assertEquals("held while the stack is not laid", 0, removals)
        assertFalse(hold.laid)
        hold.launchLaid()
        assertEquals(1, removals)
        assertTrue(hold.laid)
        // The upper bound firing after the app's own word, or twice: nothing more to remove.
        hold.launchLaid()
        assertEquals(1, removals)
        assertEquals(1, hold.removed)
    }

    @Test
    fun aSplashHandedOverOnceTheStackIsLaidGoesAtOnce() {
        val hold = SplashHold()
        hold.launchLaid()
        var removals = 0
        hold.handedOver { removals++ }
        assertEquals(1, removals)
        assertEquals(1, hold.removed)
    }

    @Test
    fun withNoSplashHandedOverTheLaunchIsStillSaidLaid() {
        val hold = SplashHold()
        hold.launchLaid()
        assertTrue(hold.laid)
        assertEquals(0, hold.removed)
    }

    @Test
    fun theUpperBoundIsPastTheLaunchsOwnWaits() {
        // The login's wait (5 s) and the stack's (3 s) together stay under it.
        assertTrue(SPLASH_MAX_MS > 8_000)
    }
}
