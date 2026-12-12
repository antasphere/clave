package com.clave.ui.theme

import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.junit.Assert.assertTrue
import org.junit.Test

/** The numbers of the design system that carry a rule of their own, so a retune cannot break it unseen. */
class MetricsTest {
    @Test
    fun aControlIsATargetAThumbCanHit() {
        assertTrue("a control's touch box is 48 across", Metrics.touchTarget >= 48.dp)
        assertTrue("the composer's Send is 40 across", Metrics.sendButton >= 40.dp)
        assertTrue("a row is 44 tall at least", Metrics.rowMinHeight >= 44.dp)
    }

    @Test
    fun noTextOfTheScaleIsSetUnderTwelve() {
        for (size in listOf(Metrics.textXs, Metrics.textSm, Metrics.textBase, Metrics.textLg, Metrics.textControl, Metrics.textMeta, Metrics.textBadge, Metrics.controlText, Metrics.controlSmText, Metrics.fieldText)) {
            assertTrue("$size is 12sp or more", size.value >= 12.sp.value)
        }
    }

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
