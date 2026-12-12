package com.clave.android

import androidx.test.platform.app.InstrumentationRegistry
import com.clave.core.state.LAST_MACHINE_KEY
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.rules.ExternalResource

/** The prefix of every machine the shell's tests add, the flow test's, so either cleans the other's leftovers. */
internal const val SHELL_STAND_IN = "Stand-in "

/** How long a step of a shell test waits for the app to show what it should. */
internal const val SHELL_WAIT_MS = 15_000L

/**
 * Before the activity starts: the current owner forgets the machine a cold launch would open
 * on and every stand-in an interrupted run left behind, then [arrange] prepares what this
 * test's launch finds (a machine to open on, say), on the same owner the app will read.
 */
internal class ShellStart(private val arrange: suspend (OwnerSession) -> Unit = {}) : ExternalResource() {
    override fun before() = runBlocking {
        val app = services(InstrumentationRegistry.getInstrumentation().targetContext)
        val owner = withTimeout(SHELL_WAIT_MS) { app.restoredOwner() }
        owner.kv.remove(LAST_MACHINE_KEY)
        owner.store.loadMachines()
        for (machine in owner.store.state.value.machines) {
            if (machine.id.startsWith("dev:") && machine.name.startsWith(SHELL_STAND_IN)) owner.store.removeDeveloperMachine(machine.id)
        }
        arrange(owner)
    }

    /** After the test: no stand-in stays for the next run, and no last machine to open on. */
    override fun after() = runBlocking {
        val app = services(InstrumentationRegistry.getInstrumentation().targetContext)
        val owner = withTimeout(SHELL_WAIT_MS) { app.restoredOwner() }
        owner.kv.remove(LAST_MACHINE_KEY)
        for (machine in owner.store.state.value.machines) {
            if (machine.id.startsWith("dev:") && machine.name.startsWith(SHELL_STAND_IN)) owner.store.removeDeveloperMachine(machine.id)
        }
    }
}
