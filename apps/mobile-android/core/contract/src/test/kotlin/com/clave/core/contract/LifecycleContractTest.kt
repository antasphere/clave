package com.clave.core.contract

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

/**
 * The wire of the session's lifecycle from the phone (PRDCT-6331), in the contract's own
 * shapes: the waiting list on the session's stream (`waiting_messages`, sessions.ts), the limit
 * report and its close among the server events (`session.limit_reported`,
 * `session.limit_cleared`, `session.restarted`, events.ts), and what the phone writes: the
 * take-back of a waiting message (`withdraw_message`) and the restart (`RestartSession`).
 */
class LifecycleContractTest {
    private fun json(text: String): JsonElement = Json.parseToJsonElement(text)

    @Test fun theWaitingListDecodesWithWhenItGoesAndWhatCameBack() {
        val event = Decode.sessionEvent(
            json(
                """{"type":"waiting_messages","takes":"step",
                  "messages":[{"id":"w1","text":"Also the tests"},{"id":"w2","text":"And this","clientMessageId":"m-0123456789abcdef01234567",
                    "attachments":[{"id":"f1","label":"File #1","path":"/tmp/a.txt","name":"a.txt","mimeType":"text/plain","size":3,"delivery":"reference"}]}],
                  "returned":{"why":"withdrawn","messages":[{"id":"w0","text":"Never mind"}]}}""",
            ),
        )
        val waiting = event as SessionEvent.WaitingMessages
        assertEquals(WaitingTakes.Step, waiting.takes)
        assertEquals(listOf("w1", "w2"), waiting.messages.map { it.id })
        assertEquals("m-0123456789abcdef01234567", waiting.messages[1].clientMessageId)
        assertEquals("a.txt", (waiting.messages[1].attachments!!.single() as FileAttachment).name)
        assertEquals(ReturnedMessages(ReturnedWhy.Withdrawn, listOf(WaitingMessage("w0", "Never mind"))), waiting.returned)

        val plain = Decode.sessionEvent(json("""{"type":"waiting_messages","messages":[],"takes":"turn"}""")) as SessionEvent.WaitingMessages
        assertEquals(SessionEvent.WaitingMessages(emptyList(), WaitingTakes.Turn, null), plain)
        for (why in ReturnedWhy.entries) {
            val back = Decode.sessionEvent(json("""{"type":"waiting_messages","messages":[],"takes":"turn","returned":{"why":"${why.wire}","messages":[]}}"""))
            assertEquals(why, (back as SessionEvent.WaitingMessages).returned?.why)
        }
    }

    @Test fun aWaitingListOfAShapeThisPhoneCannotReadIsCarriedByItsType() {
        // A take this phone does not know: the frame still counts, its list is read by nobody.
        val stream = Decode.sessionStream(
            json("""{"kind":"event","event":{"type":"waiting_messages","messages":[],"takes":"someday"},"position":{"generation":"g","sequence":4}}"""),
        ) as SessionStream.Event
        assertEquals(SessionEvent.Unknown("waiting_messages"), stream.event)
    }

    @Test fun theLimitReportAndItsCloseDecodeEveryScope() {
        fun reported(scope: String, resets: String = "") =
            Decode.serverEvent(json("""{"_tag":"session.limit_reported","id":"s1","scope":$scope$resets}""")) as ServerEvent.SessionLimitReported
        assertEquals(ServerEvent.SessionLimitReported("s1", LimitScope.Shared, 1_900_000_000_000), reported("\"shared\"", ""","resetsAt":1900000000000"""))
        assertEquals(LimitScope.Credits, reported("\"credits\"").scope)
        assertEquals(LimitScope.Unknown, reported("\"unknown\"").scope)
        assertEquals(LimitScope.Family("Fable"), reported("""{"family":"Fable"}""").scope)
        assertEquals(null, reported("\"shared\"").resetsAt)
        assertEquals(ServerEvent.SessionLimitCleared("s1"), Decode.serverEvent(json("""{"_tag":"session.limit_cleared","id":"s1"}""")))
        try {
            Decode.serverEvent(json("""{"_tag":"session.limit_reported","id":"s1","scope":"weekly"}"""))
            fail("a scope outside the contract's is refused")
        } catch (e: DecodeError) {
            assertEquals("event.scope", e.path)
        }
    }

    @Test fun aRestartEventCarriesItsAccountAndTheCallersId() {
        val event = Decode.serverEvent(
            json("""{"_tag":"session.restarted","id":"s1","requestId":"r-1","resumed":true,"account":{"claudeProfileId":"acct-play","claudeProfileLabel":"Play"}}"""),
        )
        assertEquals(ServerEvent.SessionRestarted("s1", "r-1", true, AccountOverride(claudeProfileId = "acct-play", claudeProfileLabel = "Play")), event)
        val resume = Decode.serverEvent(json("""{"_tag":"session.restarted","id":"s1","resumed":false,"account":{}}""")) as ServerEvent.SessionRestarted
        assertTrue(resume.account.isEmpty)
        assertEquals(null, resume.requestId)
    }

    @Test fun theRestartAnswerIsTheSessionInfoAndWhetherTheConversationCameAlong() {
        val answer = Decode.restartedSession(
            json("""{"id":"s1","cwd":"/tmp","folderName":"tmp","alive":true,"claudeSessionId":"c-1","piSessionId":null,"resumed":false,"requestId":"r-1"}"""),
        )
        assertEquals("s1", answer.info.id)
        assertEquals(false, answer.resumed)
        assertEquals("r-1", answer.requestId)
    }

    @Test fun theTakeBackIsOneWriteInputByTheWaitingMessagesId() {
        assertEquals(
            json("""{"id":"s1","input":{"type":"withdraw_message","id":"w2"}}"""),
            Encode.writeSession("s1", WithdrawMessage("w2")),
        )
    }

    @Test fun theRestartPayloadNamesTheAccountAndLeavesOutWhatIsNotSaid() {
        assertEquals(
            json("""{"id":"s1","account":{}}"""),
            Encode.restartSession(RestartSessionInput("s1")),
        )
        assertEquals(
            json("""{"id":"s1","account":{},"requestId":"r-1","onlyIfStopped":true}"""),
            Encode.restartSession(RestartSessionInput("s1", requestId = "r-1", onlyIfStopped = true)),
        )
        assertEquals(
            json("""{"id":"s1","account":{"codexAccountId":"cx-2","codexAccountLabel":"Team"},"resendRejected":true}"""),
            Encode.restartSession(RestartSessionInput("s1", AccountOverride(codexAccountId = "cx-2", codexAccountLabel = "Team"), resendRejected = true)),
        )
        assertEquals(
            json("""{"id":"s1","account":{"claudeProfileId":"acct-play","claudeProfileLabel":"Play"},"resendRejected":false,"onlyIfStopped":false}"""),
            Encode.restartSession(
                RestartSessionInput("s1", AccountOverride(claudeProfileId = "acct-play", claudeProfileLabel = "Play"), resendRejected = false, onlyIfStopped = false),
            ),
        )
    }
}
