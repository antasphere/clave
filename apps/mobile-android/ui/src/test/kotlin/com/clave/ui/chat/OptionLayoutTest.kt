package com.clave.ui.chat

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class OptionLayoutTest {
    @Test
    fun `two short options share a row`() {
        assertTrue(optionsShareARow(listOf("Deny", "Allow")))
        assertTrue(optionsShareARow(listOf("Allow")))
    }

    @Test
    fun `three options, or one that says a scope, stack`() {
        assertFalse(optionsShareARow(listOf("No", "Yes", "Yes, always")))
        assertFalse(optionsShareARow(listOf("No", "Yes, and don't ask again for npm test")))
    }
}
