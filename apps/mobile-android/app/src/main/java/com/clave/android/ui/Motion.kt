package com.clave.android.ui

import androidx.activity.BackEventCompat
import androidx.compose.animation.AnimatedContentTransitionScope
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.LinearOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.navigation.NavBackStackEntry
import com.clave.ui.theme.Metrics

/*
 * How one screen gives way to another. A push slides the new screen in from the trailing edge
 * over the one beneath, which shifts a quarter of the width the other way and dims; a pop is
 * the same film run backwards. The system's back gesture scrubs the pop with the finger, so
 * its shapes are linear and carry no early fade: half a swipe shows half of each screen, never
 * two screens ghosted over one another. A root screen replacing another (a machine opened, a
 * machine switched to) is no push: the old one fades out, then the new one in.
 */

private typealias NavScope = AnimatedContentTransitionScope<NavBackStackEntry>

/** The part of the width the screen beneath travels while the one above crosses all of it. */
private const val BENEATH_DIVISOR = 4

private fun <T> pushSpec(): FiniteAnimationSpec<T> = tween(Metrics.navMillis, easing = FastOutSlowInEasing)

/** A pop from the header's Back starts at once and settles: there is no finger to follow. */
private fun <T> popSpec(): FiniteAnimationSpec<T> = tween(Metrics.navMillis, easing = LinearOutSlowInEasing)

/** A pop under the back gesture: linear, so the screen is where the finger is. */
private fun <T> scrubSpec(): FiniteAnimationSpec<T> = tween(Metrics.navMillis, easing = LinearEasing)

/** A machine's Home is always opened as the root of its stack, never pushed over a screen. */
private fun NavScope.rootSwap(): Boolean = targetState.destination.route == Routes.HOME

/** +1 when the screen above leaves toward the trailing edge, -1 for a back swipe from that edge. */
private fun awayFrom(swipeEdge: Int): Int = if (swipeEdge == BackEventCompat.EDGE_RIGHT) -1 else 1

/**
 * The four transitions of the navigation graph and the two the back gesture scrubs.
 * [animate] is false while a launch lays its stack, so the first frame is the screen the
 * launch opens on, with nothing sliding under the splash.
 */
internal class Motion(private val animate: () -> Boolean) {
    val enter: NavScope.() -> EnterTransition = {
        when {
            !animate() -> EnterTransition.None
            rootSwap() -> fadeIn(tween(Metrics.rootSwapInMillis, delayMillis = Metrics.rootSwapOutMillis, easing = LinearOutSlowInEasing))
            else -> slideInHorizontally(pushSpec()) { it } + fadeIn(tween(Metrics.navFadeMillis, easing = LinearEasing))
        }
    }

    val exit: NavScope.() -> ExitTransition = {
        when {
            !animate() -> ExitTransition.None
            rootSwap() -> fadeOut(tween(Metrics.rootSwapOutMillis, easing = LinearEasing))
            else -> slideOutHorizontally(pushSpec()) { -it / BENEATH_DIVISOR } + fadeOut(pushSpec(), targetAlpha = Metrics.navDimAlpha)
        }
    }

    val popEnter: NavScope.() -> EnterTransition = {
        if (!animate()) EnterTransition.None
        else slideInHorizontally(popSpec()) { -it / BENEATH_DIVISOR } + fadeIn(popSpec(), initialAlpha = Metrics.navDimAlpha)
    }

    val popExit: NavScope.() -> ExitTransition = {
        if (!animate()) ExitTransition.None else slideOutHorizontally(popSpec()) { it }
    }

    val predictivePopEnter: NavScope.(Int) -> EnterTransition = { edge ->
        slideInHorizontally(scrubSpec()) { -awayFrom(edge) * it / BENEATH_DIVISOR } + fadeIn(scrubSpec(), initialAlpha = Metrics.navDimAlpha)
    }

    val predictivePopExit: NavScope.(Int) -> ExitTransition = { edge ->
        slideOutHorizontally(scrubSpec()) { awayFrom(edge) * it }
    }
}
