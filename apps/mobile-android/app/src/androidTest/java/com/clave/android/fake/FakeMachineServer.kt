package com.clave.android.fake

import java.io.Closeable
import java.net.InetAddress
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.json.JSONObject

/**
 * A stand-in for one Clave machine's server, inside the test process on the device's
 * loopback: one workspace, one echo chat with a two-message past, one permission request
 * waiting until it is answered, and the push socket that streams a written message back
 * with the agent's answer. Every answer has the shape the contract's decoders read
 * (core/contract's samples), so the app on top of it runs its real code from the first
 * request to the last.
 *
 * The rules it keeps: every HTTP route checks the bearer and answers 401 to any other, the
 * socket checks the token of its `hello` and closes 4001 on any other; every request is
 * recorded with its method, path, query, body and Authorization header for the test to
 * read; a path it does not know is recorded apart and refused with a 404, so the test can
 * name it.
 *
 * Switches a test turns on, each off by default so a test that does not touch them sees the
 * stand-in above unchanged: [setSessionState] streams the agent's state, an interrupt write
 * stops the turn, [failWrites] makes every write a 500 whose outcome the status route cannot
 * tell, [pushDown] refuses the push upgrade with a 503 and [dropPush] closes the open sockets
 * as a restarting server does.
 *
 * A session's life (PRDCT-6331): `POST /sessions/stop` ends the chat's process (the subscribed
 * sockets hear its exit) and takes it out of the list; [endSession] ends it as a server restart
 * does, kept in the list as ended; `POST /sessions/restart` brings it back under its id (a
 * Resume refused while it runs, as the server refuses it) and publishes `session.restarted`;
 * [queue] puts messages in the waiting list, told live as the server tells it, and a
 * `withdraw_message` write takes one out and hands it back; [publish] sends any server event.
 *
 * Reading in depth (PRDCT-6332): [say] streams an answer of the agent (a link to a file, a
 * status card); `GET /files/read` answers the text [serveFile] put under a path, read from the
 * chat's working folder, or refuses as the server does: a path outside the folder it is read
 * from, or [refuseFiles] set, is a 422 `FileOperationFailed`.
 */
class FakeMachineServer(
    private val token: String,
    /** Set, the stand-in is also an address of the phone's list, the way a server's own road
     *  is: `GET /machines` with [hubToken] lists this one machine, and every route above is
     *  served under `/m/<machineId>` too. */
    private val machineId: String? = null,
    private val hubToken: String? = null,
    private val machineName: String = "Stand-in machine",
) : Closeable {
    /** One HTTP request as the stand-in received it. */
    data class Recorded(
        val method: String,
        val path: String,
        val query: String?,
        val body: String,
        val authorization: String?,
    )

    private val server = MockWebServer()

    /** Every HTTP request, in the order of arrival. */
    val requests = CopyOnWriteArrayList<Recorded>()

    /** Every HTTP path as it arrived, before the `/m/<machineId>` road is taken off. */
    val roads = CopyOnWriteArrayList<String>()

    /** The paths no route of the stand-in knows, as `METHOD /path`. */
    val unknownPaths = CopyOnWriteArrayList<String>()

    /** The token of every `hello` frame the push socket received. */
    val helloTokens = CopyOnWriteArrayList<String>()

    /** The frames of a tag the push socket does not know. */
    val unknownFrames = CopyOnWriteArrayList<String>()

    private val lock = Any()

    /** The session's timeline as event JSON; an item's sequence is its index plus one. */
    private val timeline = mutableListOf(
        """{"type":"user_message","text":"Hello from the test"}""",
        """{"type":"assistant_text","delta":"Hello back.","final":true}""",
    )
    private val written = mutableSetOf<String>()
    private var resolved = false
    private val subscribed = CopyOnWriteArrayList<WebSocket>()

    /** Every push socket open on the stand-in's side, subscribed or not. */
    private val openSockets = CopyOnWriteArrayList<WebSocket>()

    /** The session's state as `GET /sessions` and the subscription report it; written under [lock]. */
    @Volatile private var sessionState = "idle"

    /** The provider `GET /sessions` names the chat by: `claude` gives it accounts to switch between. */
    @Volatile var provider = "echo"

    /** Whether a restart brings the conversation along, as its answer and its event say. */
    @Volatile var restartResumes = true

    /** False once a stop took the chat out of the list. */
    @Volatile private var listed = true

    /** The messages waiting for the agent, as `waiting_messages` tells them; written under [lock]. */
    private val waiting = mutableListOf<Pair<String, String>>()

    /**
     * When true, a message the phone writes waits in the agent's list, as an OpenCode or a Pi agent
     * at work holds it: the list told with its client id, the write answered `pending`, the status
     * route `pending` until the agent takes it ([take]: `accepted`) or it is handed back (`rejected`).
     */
    @Volatile var queueWrites = false

    /** Waiting message id → the client id it was written under; written under [lock]. */
    private val waitingIds = mutableMapOf<String, String>()

    /** The client ids handed back unsent: the status route says `rejected` for them; written under [lock]. */
    private val handedBack = mutableSetOf<String>()

    /** When set, `POST /sessions/stop` answers 422 with this sentence, as a stop the host refused. */
    @Volatile var refuseStop: String? = null

    /** When set, `POST /sessions/stop` and `POST /sessions/restart` wait on it before answering. */
    @Volatile var holdLifecycle: CountDownLatch? = null

    /** The Codex accounts `GET /accounts/codex` lists, as JSON. */
    @Volatile var codexAccounts = "[]"

    /** How many times a socket subscribed to the chat: a resubscription is one more. */
    val subscribes = java.util.concurrent.atomic.AtomicInteger()

    /** The client message ids of the writes [failWrites] refused: their status is `unknown`. */
    private val failed = mutableSetOf<String>()

    /** The client message ids [reject] named: their status is `rejected`. */
    private val rejected = mutableSetOf<String>()

    /** When true, `POST /sessions/write` answers 500 and the status route says `unknown` for that id. */
    @Volatile var failWrites = false

    /** When true, `GET /push` answers 503 instead of upgrading. */
    @Volatile var pushDown = false

    /** How many push upgrades [pushDown] refused: each is one attempt of the phone to connect again. */
    val pushRefusals = java.util.concurrent.atomic.AtomicInteger()

    /** When set, `POST /sessions/write` answers this status (a 403: the device-session boundary) with its sentence. */
    @Volatile var refuseWritesWith: Int? = null

    /**
     * When set, `POST /sessions/write` answers 422 with this declared failure of the write command
     * (`SessionWriteRefused`: the provider refused the message; `SessionWriteUnknown`: the server
     * cannot say whether it arrived), as the contract's WriteSession does.
     */
    @Volatile var declareWriteFailure: String? = null

    /** A status ask the test holds until [releaseStatus]: it answers whatever the id's state is then. */
    private class HeldStatus(val clientMessageId: String) {
        val asked = CountDownLatch(1)
        val released = CountDownLatch(1)
    }

    @Volatile private var heldStatus: HeldStatus? = null

    /** The status route says `accepted` for [clientMessageId] from now on: its first write arrived after all. */
    fun accept(clientMessageId: String) = synchronized(lock) {
        failed -= clientMessageId
        written += clientMessageId
    }

    /** The status route says `rejected` for [clientMessageId] from now on, with [DECLARED_REASON]: the provider refused it after all. */
    fun reject(clientMessageId: String) = synchronized(lock) {
        failed -= clientMessageId
        written -= clientMessageId
        rejected += clientMessageId
    }

    /** The next status ask of [clientMessageId] waits until [releaseStatus]. */
    fun holdStatusOf(clientMessageId: String) {
        heldStatus = HeldStatus(clientMessageId)
    }

    /** Whether the held status ask arrived within [timeoutMs]. */
    fun statusHeld(timeoutMs: Long): Boolean = heldStatus?.asked?.await(timeoutMs, TimeUnit.MILLISECONDS) ?: false

    fun releaseStatus() {
        heldStatus?.released?.countDown()
        heldStatus = null
    }

    /** Nothing waits for the person from now on: the stand-in's one request is settled, as if answered elsewhere. */
    fun settleRequest() = synchronized(lock) { resolved = true }

    /** How many push sockets are subscribed to the echo session right now. */
    val subscribers: Int get() = subscribed.size

    /**
     * The agent's state changes: `state_change` streamed to the subscribed sockets at the next
     * position, and `GET /sessions` reports [state] from now on.
     */
    fun setSessionState(state: String) {
        synchronized(lock) {
            sessionState = state
            stream("""{"type":"state_change","state":${JSONObject.quote(state)}}""")
        }
    }

    /** Sends one server event to every welcomed socket, as the server's bus does. */
    fun publish(event: String) {
        val frame = """{"_tag":"event","id":"e-${eventSeq.incrementAndGet()}","seq":${eventSeq.get()},"at":$AT,"event":$event}"""
        for (socket in openSockets) socket.send(frame)
    }

    private val eventSeq = java.util.concurrent.atomic.AtomicLong()

    /** The chat's process ends as a server restart ends it: its state ended, its exit heard, kept in the list. */
    fun endSession() {
        synchronized(lock) {
            sessionState = "ended"
            stream("""{"type":"state_change","state":"ended"}""")
            exit(0)
        }
    }

    /** Messages written while the agent works: the waiting list told whole, live, never in the timeline. */
    fun queue(vararg messages: Pair<String, String>) = synchronized(lock) {
        waiting += messages
        tellWaiting(null)
    }

    /** The waiting list as JSON, each message with the client id it was written under. Under [lock]. */
    private fun waitingJson(): String = waiting.joinToString(",", "[", "]") { (id, text) ->
        JSONObject().put("id", id).put("text", text).apply { waitingIds[id]?.let { put("clientMessageId", it) } }.toString()
    }

    /** The waiting list as `waiting_messages` says it, with what just left it ([returned]). Under [lock]. */
    private fun tellWaiting(returned: Pair<String, List<Pair<String, String>>>?) {
        fun list(items: List<Pair<String, String>>) =
            items.joinToString(",", "[", "]") { (id, text) ->
                JSONObject().put("id", id).put("text", text).apply { waitingIds[id]?.let { put("clientMessageId", it) } }.toString()
            }
        val back = returned?.let { (why, items) -> ""","returned":{"why":"$why","messages":${list(items)}}""" }.orEmpty()
        live("""{"type":"waiting_messages","messages":${list(waiting)},"takes":"turn"$back}""")
    }

    /**
     * The server restarted and forgot its queue: nothing waits any more, and what waited is a
     * dispatched entry its ledger reads as `unknown` after a restart (writes.ts).
     */
    fun forgetQueue() = synchronized(lock) {
        failed += waitingIds.values
        waitingIds.clear()
        waiting.clear()
    }

    /** As the Mac's own window withdraws a waiting message: a write the phone never made, its hand-back told to whoever listens. */
    fun withdrawAsTheMac(id: String) = synchronized(lock) {
        val taken = waiting.filter { it.first == id }
        waiting -= taken.toSet()
        for ((wid, _) in taken) waitingIds[wid]?.let { handedBack += it }
        tellWaiting("withdrawn" to taken)
    }

    /** The agent takes every waiting message: each one a user message of its own, answered, the list emptied. */
    fun take() = synchronized(lock) {
        val taken = waiting.toList()
        waiting.clear()
        tellWaiting(null)
        for ((id, text) in taken) {
            val message = JSONObject().put("type", "user_message").put("text", text)
            waitingIds.remove(id)?.let { cid ->
                message.put("clientMessageId", cid)
                written += cid
            }
            stream(message.toString())
            stream("""{"type":"assistant_text","delta":"pong","final":true}""")
        }
    }

    /** Sends one event to the subscribed sockets without a position, as live state goes. Under [lock]. */
    private fun live(event: String) {
        val frame = """{"_tag":"stream","sessionId":"$SESSION_ID","stream":{"kind":"event","event":$event}}"""
        for (socket in subscribed) socket.send(frame)
    }

    /** The process's exit to the subscribed sockets, whose subscriptions end with it. Under [lock]. */
    private fun exit(code: Int) {
        val frame = """{"_tag":"exit","sessionId":"$SESSION_ID","code":$code}"""
        for (socket in subscribed) socket.send(frame)
        subscribed.clear()
    }

    /** `POST /sessions/stop`: the process ends, its exit heard, and the chat leaves the list. */
    private fun stop(body: String): MockResponse {
        holdLifecycle?.await(20, TimeUnit.SECONDS)
        refuseStop?.let { return json(422, JSONObject().put("_tag", "SessionStopFailed").put("id", SESSION_ID).put("message", it).toString()) }
        if (JSONObject(body).optString("id") != SESSION_ID) return unknownSession()
        synchronized(lock) {
            sessionState = "ended"
            listed = false
            // What waited is handed back, stopped, as the session's end hands it back.
            val taken = waiting.toList()
            waiting.clear()
            for ((wid, _) in taken) waitingIds[wid]?.let { handedBack += it }
            if (taken.isNotEmpty()) tellWaiting("stopped" to taken)
            exit(0)
        }
        return MockResponse().setResponseCode(204)
    }

    /**
     * `POST /sessions/restart`: the chat back under its id, idle, as its answer and its
     * `session.restarted` say; a Resume of a chat still running refused as the server refuses it.
     */
    private fun restart(body: String): MockResponse {
        holdLifecycle?.await(20, TimeUnit.SECONDS)
        val payload = JSONObject(body)
        if (payload.optString("id") != SESSION_ID || !listed) return unknownSession()
        if (payload.optBoolean("onlyIfStopped") && sessionState != "ended") {
            return json(422, """{"_tag":"SessionStartFailed","message":"This session is running; there is nothing to resume."}""")
        }
        synchronized(lock) {
            exit(0)
            sessionState = "idle"
            // The new process's word, which the timeline of the stand-in keeps as it keeps every state.
            timeline += """{"type":"state_change","state":"idle"}"""
            waiting.clear()
        }
        val requestId = payload.optString("requestId").takeIf { it.isNotEmpty() }
        val account = payload.optJSONObject("account") ?: JSONObject()
        publish(
            JSONObject().put("_tag", "session.restarted").put("id", SESSION_ID).put("resumed", restartResumes).put("account", account)
                .apply { if (requestId != null) put("requestId", requestId) }.toString(),
        )
        val answer = JSONObject().put("id", SESSION_ID).put("cwd", "/tmp/scratch").put("folderName", "scratch").put("alive", true)
            .put("claudeSessionId", JSONObject.NULL).put("piSessionId", JSONObject.NULL).put("resumed", restartResumes)
            .apply { if (requestId != null) put("requestId", requestId) }
        return json(200, answer.toString())
    }

    /** The texts `GET /files/read` answers, by the file's whole path. */
    private val files = java.util.concurrent.ConcurrentHashMap<String, String>()

    /** Puts [content] at [path]: a whole path, or one relative to the chat's working folder (`/tmp/scratch`). */
    fun serveFile(path: String, content: String) {
        files[if (path.startsWith("/")) path else "/tmp/scratch/$path"] = content
    }

    /** When set, every file read is refused with this sentence, as an out-of-bounds path is. */
    @Volatile var refuseFiles: String? = null

    /** The agent says [text], final, at the next position, to the subscribed sockets. */
    fun say(text: String) = synchronized(lock) {
        stream(JSONObject().put("type", "assistant_text").put("delta", text).put("final", true).toString())
    }

    /** `GET /files/read`: the file under the root, as the server bounds it; outside it, refused. */
    private fun readFile(root: String?, path: String?): MockResponse {
        fun refused(message: String) =
            json(422, JSONObject().put("_tag", "FileOperationFailed").put("code", "invalid_path").put("message", message).toString())
        refuseFiles?.let { return refused(it) }
        if (root == null || path == null || !root.startsWith("/")) return refused("Choose an absolute server directory.")
        val whole = if (path.startsWith("/")) path else "${root.trimEnd('/')}/$path"
        if (whole.split('/').contains("..") || !whole.startsWith("${root.trimEnd('/')}/")) return refused("File is outside the requested directory.")
        val content = files[whole] ?: return json(422, """{"_tag":"FileOperationFailed","code":"io","message":"The file operation failed."}""")
        return json(
            200,
            JSONObject().put("content", content).put("truncated", false).put("size", content.length).put("binary", false).toString(),
        )
    }

    /** Closes every open push socket with 1012, as a server restarting does. */
    fun dropPush() {
        for (socket in openSockets) socket.close(1012, "service restart")
    }

    init {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = answer(request)
        }
        server.start(InetAddress.getByName("127.0.0.1"), 0)
    }

    /** The address the app is given, `http://127.0.0.1:<port>`. */
    val url: String = "http://127.0.0.1:${server.port}"

    override fun close() {
        releaseStatus()
        for (socket in subscribed) socket.close(1001, "stand-in stopping")
        server.shutdown()
    }

    private fun answer(request: RecordedRequest): MockResponse {
        val url = request.requestUrl
        val raw = url?.encodedPath ?: request.path.orEmpty().substringBefore('?')
        val prefix = machineId?.let { "/m/$it" }
        val path = if (prefix != null && raw.startsWith("$prefix/")) raw.removePrefix(prefix) else raw
        val method = request.method.orEmpty()
        if (machineId != null && method == "GET" && raw == "/machines") {
            val authorization = request.getHeader("Authorization")
            requests += Recorded(method, raw, url?.encodedQuery, "", authorization)
            if (authorization != "Bearer $hubToken") return json(401, """{"message":"The hub token is not the stand-in's."}""")
            return json(
                200,
                """{"machines":[{"id":${JSONObject.quote(machineId)},"name":${JSONObject.quote(machineName)},"platform":"macos","version":"0.0.0-stand-in","online":true,"lastSeen":null,"direct":[]}]}""",
            )
        }
        if (method == "GET" && path == PUSH_PATH) {
            if (pushDown) {
                pushRefusals.incrementAndGet()
                return json(503, """{"message":"The stand-in's push is down on purpose."}""")
            }
            return MockResponse().withWebSocketUpgrade(PushSocket())
        }
        val body = request.body.readUtf8()
        val authorization = request.getHeader("Authorization")
        requests += Recorded(method, path, url?.encodedQuery, body, authorization)
        roads += raw
        val route = "$method $path"
        if (route !in ROUTES) {
            unknownPaths += route
            return json(404, """{"message":"The stand-in has no route $route."}""")
        }
        if (authorization != "Bearer $token") return json(401, """{"message":"The token is not this server's."}""")
        val id = url?.queryParameter("id")
        return when (route) {
            "GET /launch-profiles" -> json(200, """{"version":1,"customProfiles":[],"globalDefaults":{},"workspaceOverrides":{}}""")
            "GET /workspaces" -> json(200, WORKSPACES)
            "GET /sessions" -> json(200, if (listed) "[${session()}]" else "[]")
            "GET /sessions/by-id" -> if (id == SESSION_ID && listed) json(200, session()) else unknownSession()
            "POST /sessions/stop" -> stop(body)
            "POST /sessions/restart" -> restart(body)
            "GET /sessions/capabilities" -> if (id == SESSION_ID) json(200, """{"images":false}""") else unknownSession()
            "GET /sessions/models" -> if (id == SESSION_ID) json(200, MODELS) else unknownSession()
            "GET /sessions/commands" -> if (id == SESSION_ID) json(200, COMMANDS) else unknownSession()
            "GET /sessions/timeline" -> if (id == SESSION_ID) json(200, page(url?.queryParameter("before")?.toLongOrNull())) else unknownSession()
            "GET /sessions/writes" -> {
                val asked = url?.queryParameter("clientMessageId")
                // Held outside the lock, so every other route goes on answering meanwhile.
                heldStatus?.takeIf { it.clientMessageId == asked }?.let { held ->
                    held.asked.countDown()
                    held.released.await(60, TimeUnit.SECONDS)
                }
                statusOf(asked)
            }
            "POST /sessions/write" -> write(body)
            // A start answers the echo chat itself: the phone then opens it and sends the composer's text in it.
            "POST /sessions/start" -> json(
                200,
                """{"id":"$SESSION_ID","cwd":"/tmp/scratch","folderName":"scratch","alive":true,"claudeSessionId":null,"piSessionId":null}""",
            )
            "GET /sidebar/overview" -> json(200, OVERVIEW)
            "GET /accounts/claude" -> json(200, CLAUDE_ACCOUNTS)
            "GET /accounts/codex" -> json(200, codexAccounts)
            "GET /usage/claude/snapshot" -> json(200, CLAUDE_USAGE)
            "GET /usage/codex/snapshot" -> json(200, "{}")
            "GET /files/read" -> readFile(url?.queryParameter("root"), url?.queryParameter("path"))
            "GET /server/info" -> json(200, """{"version":"0.0.0-stand-in","installRef":null,"upgrade":{"supported":false,"state":"idle"},"name":"stand-in"}""")
            "GET /requests/pending" -> json(200, synchronized(lock) { if (resolved) NO_REQUESTS else ONE_REQUEST })
            "POST /requests/resolve" -> {
                if (JSONObject(body).optString("requestId") == REQUEST_ID) synchronized(lock) { resolved = true }
                json(200, """{"accepted":true}""")
            }
            else -> json(500, """{"message":"Unreachable."}""")
        }
    }

    /** What the status route answers for [asked]: accepted once written, unknown once a failed write's, else absent. */
    private fun statusOf(asked: String?): MockResponse = synchronized(lock) {
        if (asked in handedBack) {
            json(200, """{"status":"rejected","reason":"withdrawn before the agent read it"}""")
        } else if (asked in waitingIds.values) {
            json(200, """{"status":"pending"}""")
        } else if (asked in written) {
            json(200, """{"status":"accepted","at":$AT}""")
        } else if (asked in rejected) {
            json(200, JSONObject().put("status", "rejected").put("reason", DECLARED_REASON).toString())
        } else if (asked in failed) {
            json(200, """{"status":"unknown"}""")
        } else {
            json(200, """{"status":"absent"}""")
        }
    }

    /** The page ending before [before] (the end when absent), with no page before it. */
    private fun page(before: Long?): String = synchronized(lock) {
        val last = timeline.size.toLong()
        val items = timeline.withIndex()
            .filter { (i, _) -> before == null || i + 1 < before }
            .joinToString(",") { (i, event) -> """{"event":$event,"position":${position(i + 1L)},"at":${AT + i}}""" }
        """{"items":[$items],"before":null,"cursor":${position(last)},"truncated":false}"""
    }

    /**
     * A message the phone wrote: accepted, then the session's stream says it back at the next
     * position and answers "pong" at the one after, as an echo agent does.
     */
    /** Scratch (reviewer): a latch every write waits on before answering. */
    @Volatile var holdWrites: java.util.concurrent.CountDownLatch? = null

    private fun write(body: String): MockResponse {
        holdWrites?.await(10, java.util.concurrent.TimeUnit.SECONDS)
        val input = JSONObject(body).optJSONObject("input")
        refuseWritesWith?.let { status -> return json(status, """{"message":"This device may not write to that session."}""") }
        declareWriteFailure?.let { tag ->
            val failure = JSONObject().put("_tag", tag).put("id", SESSION_ID).put("message", DECLARED_REASON)
            input?.optString("clientMessageId")?.takeIf { it.isNotEmpty() }?.let {
                failure.put("clientMessageId", it)
                // A server that cannot say whether the write arrived cannot say it on the status route either.
                if (tag == "SessionWriteUnknown") synchronized(lock) { failed += it }
            }
            return json(422, failure.toString())
        }
        if (failWrites) {
            input?.optString("clientMessageId")?.takeIf { it.isNotEmpty() }?.let { synchronized(lock) { failed += it } }
            return json(500, """{"message":"The stand-in is failing writes on purpose."}""")
        }
        if (input?.optString("type") == "withdraw_message") {
            synchronized(lock) {
                val taken = waiting.filter { it.first == input.optString("id") }
                waiting -= taken.toSet()
                for ((id, _) in taken) waitingIds[id]?.let { handedBack += it }
                tellWaiting("withdrawn" to taken)
            }
            return json(200, """{"status":"accepted","at":$AT}""")
        }
        if (input?.optString("type") == "interrupt") {
            synchronized(lock) {
                sessionState = "idle"
                stream("""{"type":"turn_interrupted"}""")
                stream("""{"type":"state_change","state":"idle"}""")
            }
            return json(200, """{"status":"accepted","at":$AT}""")
        }
        if (queueWrites && input?.optString("type") == "user_message") {
            synchronized(lock) {
                val id = "q-${waiting.size + waitingIds.size + 1}"
                waiting += id to input.optString("text")
                waitingIds[id] = input.optString("clientMessageId")
                // The list told before the answer, as the server tells it.
                tellWaiting(null)
            }
            return json(200, """{"status":"pending"}""")
        }
        if (input?.optString("type") == "user_message") {
            synchronized(lock) {
                written += input.optString("clientMessageId")
                val echoed = JSONObject()
                    .put("type", "user_message")
                    .put("text", input.optString("text"))
                    .put("clientMessageId", input.optString("clientMessageId"))
                    .toString()
                stream(echoed)
                stream("""{"type":"assistant_text","delta":"pong","final":true}""")
            }
        }
        return json(200, """{"status":"accepted","at":$AT}""")
    }

    /** Appends one event to the timeline and sends it to every subscribed socket. Under [lock]. */
    private fun stream(event: String) {
        timeline += event
        val frame = """{"_tag":"stream","sessionId":"$SESSION_ID","stream":{"kind":"event","event":$event,"position":${position(timeline.size.toLong())}}}"""
        for (socket in subscribed) socket.send(frame)
    }

    /** The echo session as the routes and the subscription answer it, in its current state. */
    private fun session(): String = sessionJson(sessionState).replace(""""provider":"echo"""", """"provider":"$provider"""")

    private fun position(sequence: Long) = """{"generation":"$GENERATION","sequence":$sequence}"""

    private fun unknownSession() = json(422, """{"_tag":"SessionNotFound","message":"Unknown session"}""")

    private fun json(status: Int, body: String) =
        MockResponse().setResponseCode(status).setHeader("Content-Type", "application/json").setBody(body)

    /** One push socket: the hello, the subscription and the liveness ping, as the server answers them. */
    private inner class PushSocket : WebSocketListener() {
        @Volatile private var welcomed = false

        override fun onOpen(webSocket: WebSocket, response: Response) {
            openSockets.addIfAbsent(webSocket)
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            val frame = JSONObject(text)
            when (val tag = frame.optString("_tag")) {
                "hello" -> {
                    val sent = frame.optString("token")
                    helloTokens += sent
                    if (sent != token) {
                        webSocket.close(4001, "unauthorized")
                    } else {
                        welcomed = true
                        webSocket.send("""{"_tag":"welcome","serverId":"stand-in","protocol":1,"version":"0.0.0-stand-in"}""")
                    }
                }
                "subscribe" -> {
                    if (!welcomed) return
                    val sessionId = frame.optString("sessionId")
                    if (sessionId == SESSION_ID && listed) {
                        synchronized(lock) {
                            subscribes.incrementAndGet()
                            subscribed.addIfAbsent(webSocket)
                            // What waits now, told before the acknowledgement as the server tells its current frames.
                            webSocket.send(
                                """{"_tag":"stream","sessionId":"$SESSION_ID","stream":{"kind":"event","event":{"type":"waiting_messages","messages":${waitingJson()},"takes":"turn"}}}""",
                            )
                            webSocket.send("""{"_tag":"subscribed","sessionId":"$SESSION_ID","session":${session()}}""")
                        }
                    } else {
                        webSocket.send("""{"_tag":"error","sessionId":${JSONObject.quote(sessionId)},"message":"Unknown session"}""")
                    }
                }
                "unsubscribe" -> {
                    subscribed.remove(webSocket)
                    webSocket.send("""{"_tag":"unsubscribed","sessionId":${JSONObject.quote(frame.optString("sessionId"))}}""")
                }
                "ping" -> webSocket.send("""{"_tag":"pong"}""")
                else -> unknownFrames += tag
            }
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            subscribed.remove(webSocket)
            openSockets.remove(webSocket)
            webSocket.close(1000, null)
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            subscribed.remove(webSocket)
            openSockets.remove(webSocket)
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            subscribed.remove(webSocket)
            openSockets.remove(webSocket)
        }
    }

    companion object {
        const val SESSION_ID = "s-echo"
        const val WORKSPACE_ID = "ws-scratch"
        const val REQUEST_ID = "r-1"

        /** The sentence of a write the stand-in declares failed ([declareWriteFailure]). */
        const val DECLARED_REASON = "The agent would not take that message."
        const val PUSH_PATH = "/push"
        private const val GENERATION = "g1"
        private const val AT = 1_700_000_000_000L

        /** The routes the stand-in answers, as `METHOD /path`; the push upgrade is apart. */
        val ROUTES = setOf(
            "GET /launch-profiles",
            "GET /workspaces",
            "GET /sessions",
            "GET /sessions/by-id",
            "GET /sessions/capabilities",
            // The chat's pickers: the models the session may switch to, the commands under "/".
            "GET /sessions/models",
            "GET /sessions/commands",
            "GET /sessions/timeline",
            "GET /sessions/writes",
            "POST /sessions/write",
            "POST /sessions/start",
            // A session's life: its close and its restart (a Resume, a switch of its account).
            "POST /sessions/stop",
            "POST /sessions/restart",
            "GET /requests/pending",
            "POST /requests/resolve",
            // The shell's reads (docs/mobile-server-reads.md): the desktop's groups, the accounts, their usage, the version.
            "GET /sidebar/overview",
            "GET /accounts/claude",
            "GET /accounts/codex",
            "GET /usage/claude/snapshot",
            "GET /usage/codex/snapshot",
            "GET /server/info",
            // A file a link names, read-only (PRDCT-6332).
            "GET /files/read",
        )

        /** Two models the echo chat may switch to, the first with its efforts, as `GET /sessions/models` answers them. */
        private val MODELS =
            """[{"id":"opus","label":"Opus","hint":"The most capable","resolved":"claude-opus-5-5","efforts":[""" +
                """{"id":"low","label":"Low"},{"id":"medium","label":"Medium"},{"id":"high","label":"High"}],"defaultEffort":"medium"},""" +
                """{"id":"sonnet","label":"Sonnet","hint":"Fast for everyday tasks","resolved":"claude-sonnet-5"}]"""

        /** Two commands the composer offers under "/", as `GET /sessions/commands` answers them. */
        private val COMMANDS =
            """[{"name":"compact","description":"Summarize the conversation so far","insert":"/compact "},""" +
                """{"name":"review","description":"Review the current changes","insert":"/review "}]"""

        /** One desktop group, "Tests", holding the echo chat. */
        private val OVERVIEW =
            """{"windows":[{"windowKey":"server","displayOrder":["g-tests"],"groups":[{"id":"g-tests","name":"Tests",""" +
                """"color":"teal","collapsed":false,"sessionIds":["$SESSION_ID"]}]}]}"""

        private val CLAUDE_ACCOUNTS =
            """[{"id":"acct-work","label":"Work","hasToken":true,"tokenSetAt":$AT,"tokenExpiresAt":null,"tokenInvalid":false},""" +
                """{"id":"acct-play","label":"Play","hasToken":true,"tokenSetAt":$AT,"tokenExpiresAt":null,"tokenInvalid":false}]"""

        private val CLAUDE_USAGE =
            """{"acct-work":{"windows":[{"key":"five_hour","label":"5-hour","kind":"session","scope":null,"usedPercentage":42,""" +
                """"resetsAt":${AT + 7_800_000},"severity":"normal"},{"key":"seven_day","label":"Week, all models","kind":"weekly_all",""" +
                """"scope":null,"usedPercentage":61,"resetsAt":${AT + 259_200_000},"severity":"normal"}],"fetchedAt":$AT}}"""

        private fun sessionJson(state: String) =
            """{"id":"$SESSION_ID","provider":"echo","transport":"events","cwd":"/tmp/scratch","windowKey":"server",""" +
                """"workspaceId":"$WORKSPACE_ID","state":"$state","createdAt":$AT,"adapterId":"dev-echo-adapter","title":"Echo chat"}"""

        private val WORKSPACES =
            """{"version":1,"workspaces":[{"id":"$WORKSPACE_ID","name":"Scratch","rootDir":"/tmp/scratch","profileFile":null,""" +
                """"createdAt":$AT}],"lastActiveWorkspaceId":null,"activeWorkspaceId":null,"pins":[],"pinsMigrated":true,""" +
                """"revision":1,"instance":"stand-in"}"""

        private val ONE_REQUEST =
            """{"revision":1,"pending":[{"id":"$REQUEST_ID","sessionId":"$SESSION_ID","kind":"permission",""" +
                """"description":"Run ./gradlew test","createdAt":$AT,"options":[{"id":"deny","label":"Deny"},""" +
                """{"id":"allow","label":"Allow"}],"toolName":"Bash"}]}"""

        private val NO_REQUESTS = """{"revision":2,"pending":[]}"""
    }
}
