package com.clave.core.chat

import com.clave.core.ports.MemoryKeyValueStore
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DraftsTest {
    @Test
    fun `survive a new instance over the same store, per machine and session`() = runTest {
        val store = MemoryKeyValueStore()
        val drafts = Drafts(store)
        drafts.set("m1", "s1", "half a thought")
        drafts.set("m1", "s2", "another")
        val again = Drafts(store)
        assertEquals("half a thought", again.get("m1", "s1"))
        assertEquals("another", again.get("m1", "s2"))
        assertEquals("", again.get("m2", "s1"))
    }

    @Test
    fun `an empty text removes the draft from the store`() = runTest {
        val store = MemoryKeyValueStore()
        val drafts = Drafts(store)
        drafts.set("m1", "s1", "x")
        assertTrue(store.map.containsKey(draftKey("m1", "s1")))
        drafts.clear("m1", "s1")
        assertFalse(store.map.containsKey(draftKey("m1", "s1")))
        assertEquals("", drafts.get("m1", "s1"))
    }


    @Test
    fun `a message that did not arrive is given back ahead of what the draft holds, once`() {
        assertEquals("sent", draftGivenBack("sent", ""))
        assertEquals("sent", draftGivenBack("sent", "  "))
        assertEquals("sent\n\ntyped since", draftGivenBack("sent", "typed since"))
        // A message of files alone carried no words: the draft is what was typed.
        assertEquals("typed since", draftGivenBack("", "typed since"))
        // Already there (a cleanup run again, a field that still held it): left as it is.
        assertEquals("sent", draftGivenBack("sent", "sent"))
        assertEquals("sent\n\ntyped since", draftGivenBack("sent", "sent\n\ntyped since"))
        // A draft that only begins with the same letters is the person's own.
        assertEquals("sent\n\nsentence", draftGivenBack("sent", "sentence"))
    }
}
