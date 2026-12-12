package com.clave.ui.components

import androidx.compose.foundation.Indication
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.clave.ui.theme.ClaveTheme
import com.clave.ui.theme.Metrics
import com.clave.ui.theme.PressWash
import com.clave.ui.theme.ThemeName
import com.clave.ui.theme.claveColorsFor
import kotlin.math.abs
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** The one press feedback: whatever takes a tap under the theme answers with the wash of the primary ink, corner to corner. */
@RunWith(AndroidJUnit4::class)
class PressWashTest {
    @get:Rule
    val rule = createComposeRule()

    private fun near(a: Int, b: Int): Boolean =
        listOf(16, 8, 0).all { shift -> abs(((a shr shift) and 0xff) - ((b shr shift) and 0xff)) <= 3 }

    @Test
    fun aPlainTappableSurfaceTakesTheThemesWashWhilePressed() {
        var indication: Indication? = null
        val colors = claveColorsFor(ThemeName.Light)
        rule.setContent {
            ClaveTheme(ThemeName.Light) {
                indication = LocalIndication.current
                Box(Modifier.size(120.dp).background(colors.theme.surface0).clickable { }.testTag("surface"))
            }
        }
        rule.runOnIdle { assertSame(PressWash, indication) }
        val ground = colors.theme.surface0.toArgb()
        val washed = colors.theme.textPrimary.copy(alpha = Metrics.pressWashAlpha).compositeOver(colors.theme.surface0).toArgb()
        fun corner(): Int = rule.onNodeWithTag("surface").captureToImage().asAndroidBitmap().let { it.getPixel(4, 4) }

        assertTrue("at rest the surface is its own ground", near(ground, corner()))
        rule.mainClock.autoAdvance = false
        rule.onNodeWithTag("surface").performTouchInput { down(center) }
        rule.mainClock.advanceTimeBy(400)
        // The far corner too, at once: a fill, where a ripple would still be spreading from the finger.
        assertTrue("pressed, the whole surface takes the wash: ${Integer.toHexString(corner())} for ${Integer.toHexString(washed)}", near(washed, corner()))
        rule.onNodeWithTag("surface").performTouchInput { up() }
        rule.mainClock.advanceTimeBy(400)
        rule.mainClock.autoAdvance = true
        assertTrue("released, the ground is back", near(ground, corner()))
    }
}
