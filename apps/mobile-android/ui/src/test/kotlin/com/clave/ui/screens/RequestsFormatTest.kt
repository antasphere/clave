package com.clave.ui.screens

import com.clave.core.contract.AgentQuestion
import com.clave.core.contract.IdLabel
import com.clave.core.contract.PendingRequest
import com.clave.core.contract.RequestKind
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class RequestsFormatTest {
    private fun request(id: String, sessionId: String, kind: RequestKind = RequestKind.Permission, options: List<IdLabel>? = null) =
        PendingRequest(id = id, sessionId = sessionId, kind = kind, description = "Run tests", createdAt = 0, options = options)

    @Test
    fun `a session is named by its title then its workspace`() {
        assertEquals("Fix the parser · clave", requestSessionLine(RequestSessionView("Fix the parser", "clave")))
        assertEquals("Fix the parser", requestSessionLine(RequestSessionView("Fix the parser", null)))
        assertEquals("A session of this machine", requestSessionLine(null))
    }

    @Test
    fun `requests are gathered under their session in the order first met`() {
        val grouped = requestsBySession(listOf(request("a", "s2"), request("b", "s1"), request("c", "s2")))
        assertEquals(listOf("s2" to listOf("a", "c"), "s1" to listOf("b")), grouped.map { (id, list) -> id to list.map { it.id } })
    }

    @Test
    fun `the way out is named for what the server does with it`() {
        val deny = listOf(IdLabel("allow", "Allow"), IdLabel("deny", "Deny"))
        // The provider's denial is already a button.
        assertNull(dismissLabel(request("a", "s", options = deny)))
        // No denial to give: the turn is interrupted.
        assertEquals("Stop the turn", dismissLabel(request("a", "s", options = listOf(IdLabel("allow", "Allow")))))
        assertEquals("Skip", dismissLabel(request("a", "s", RequestKind.Secret)))
        assertEquals("Skip", dismissLabel(request("a", "s", RequestKind.Clarification)))
        val asked = request("a", "s", options = deny).copy(questions = listOf(AgentQuestion(question = "Which?", options = emptyList())))
        assertEquals("Skip", dismissLabel(asked))
    }
}
