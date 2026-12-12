package com.clave.ui.theme

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.IndicationNodeFactory
import androidx.compose.foundation.interaction.InteractionSource
import androidx.compose.foundation.interaction.PressInteraction
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.drawscope.ContentDrawScope
import androidx.compose.ui.node.CompositionLocalConsumerModifierNode
import androidx.compose.ui.node.DelegatableNode
import androidx.compose.ui.node.DrawModifierNode
import androidx.compose.ui.node.currentValueOf
import kotlinx.coroutines.launch

/**
 * The phone's one press feedback: the pressed surface takes a wash of the primary ink, in
 * and out over the press time, inside whatever shape it was clipped to. No ripple: the
 * design system's own controls answer a press with a fill, and a plain tappable row, banner
 * or sheet choice now answers the same way.
 */
object PressWash : IndicationNodeFactory {
    override fun create(interactionSource: InteractionSource): DelegatableNode = PressWashNode(interactionSource)

    override fun equals(other: Any?): Boolean = other === this

    override fun hashCode(): Int = 0x50726573
}

private class PressWashNode(private val interactions: InteractionSource) :
    Modifier.Node(), DrawModifierNode, CompositionLocalConsumerModifierNode {
    private val wash = Animatable(0f)

    override fun onAttach() {
        coroutineScope.launch {
            val pressed = HashSet<PressInteraction.Press>()
            interactions.interactions.collect { interaction ->
                when (interaction) {
                    is PressInteraction.Press -> pressed += interaction
                    is PressInteraction.Release -> pressed -= interaction.press
                    is PressInteraction.Cancel -> pressed -= interaction.press
                }
                val target = if (pressed.isEmpty()) 0f else 1f
                launch { wash.animateTo(target, tween(Metrics.pressMillis)) }
            }
        }
    }

    override fun ContentDrawScope.draw() {
        drawContent()
        val amount = wash.value
        if (amount > 0f) {
            drawRect(currentValueOf(LocalClaveColors).theme.textPrimary.copy(alpha = amount * Metrics.pressWashAlpha))
        }
    }
}
