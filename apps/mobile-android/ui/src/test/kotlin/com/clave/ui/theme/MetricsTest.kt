package com.clave.ui.theme

import org.junit.Assert.assertTrue
import org.junit.Test

/** The numbers of the design system that carry a rule of their own, so a retune cannot break it unseen. */
class MetricsTest {
    @Test
    fun aScreenChangeTakesAPhonesOwnTime() {
        assertTrue("a push or a pop lasts 250 to 300 ms", Metrics.navMillis in 250..300)
        assertTrue("the arriving screen's fade ends inside its slide", Metrics.navFadeMillis < Metrics.navMillis)
        assertTrue(
            "one root replacing another is no slower than a push",
            Metrics.rootSwapOutMillis + Metrics.rootSwapInMillis <= Metrics.navMillis,
        )
    }
}
