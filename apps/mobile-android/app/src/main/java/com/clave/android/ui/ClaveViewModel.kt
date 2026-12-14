package com.clave.android.ui

import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import com.clave.android.AppServices
import com.clave.android.OwnerSession
import com.clave.core.auth.AuthPhase
import com.clave.core.auth.AuthStatus
import com.clave.core.chat.Reachability
import com.clave.core.contract.LaunchProfileView
import com.clave.core.contract.RequestResponse
import com.clave.core.contract.SessionInfo
import com.clave.core.contract.WorkspaceView
import com.clave.core.devices.EnrollmentFailure
import com.clave.core.devices.Machine
import com.clave.core.devices.MachineAddress
import com.clave.core.devices.PairingState
import com.clave.core.notifications.PushCleanupResult
import com.clave.core.notifications.TokenRegistration
import com.clave.core.contract.AccountOverride
import com.clave.core.contract.FileText
import com.clave.core.state.LAST_MACHINE_KEY
import com.clave.core.state.RestartOutcome
import com.clave.core.state.conversationKey
import com.clave.ui.screens.AccountChoice
import com.clave.ui.screens.SessionBusy
import com.clave.core.state.MachineShell
import com.clave.core.state.ShellPrefs
import com.clave.core.state.ShellStore
import com.clave.core.state.decodeShellPrefs
import com.clave.core.state.encodeShellPrefs
import com.clave.core.state.shellComposerKey
import com.clave.core.state.shellPrefsKey
import com.clave.core.state.StoreState
import com.clave.core.transport.messageOf
import com.clave.ui.theme.APPEARANCE_KEY
import com.clave.ui.theme.Appearance
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** The status shown before the sign-in exists: signed out, nothing failed. */
private val NO_SIGN_IN = AuthStatus(
    phase = AuthPhase.SignedOut,
    account = null,
    clientId = null,
    expiresAt = null,
    renewable = false,
    issuer = "",
    lastFailure = null,
)

const val SETTLED_ELSEWHERE: String = "Answered elsewhere first: this request is settled."
const val FORGOTTEN_RETRY: String =
    "Some machines have not confirmed notification removal and may still send updates. Removal will retry when you reopen this account. You can also revoke this phone in Settings → Mobile on those machines."
const val FORGOTTEN_NO_RETRY: String =
    "Some machines have not confirmed notification removal and may still send updates. Revoke this phone in Settings → Mobile on those machines."
const val SIGNED_OUT_RETRY: String =
    "Some machines could not confirm notification removal and may still send updates. Removal will retry when you sign back in to this account. You can also revoke this phone in Settings → Mobile on the Mac."
const val SIGNED_OUT_NO_RETRY: String =
    "Some machines could not confirm notification removal and may still send updates. Try signing in and signing out again, or revoke this phone in Settings → Mobile on the Mac."
const val SIGN_OUT_FAILED: String = "Sign-out could not complete. Try again."
const val MACHINE_UNAVAILABLE: String = "The machine is not available. Return to Machines and refresh."
const val PAIRING_FAILED: String = "Pairing could not complete. Try again."

/** The least a pull shows its refreshing mark: a read that answers at once is still seen to have been made. */
private const val MIN_REFRESH_MS: Long = 500

/**
 * The screens' one door to the services: the sign-in's status, the current owner's store and
 * the state the store does not hold (the machine addresses, the requests being
 * resolved, the launch in progress, the pairing, one transient notice), and every action a
 * screen takes. Every action runs in the ViewModel's scope on the owner current when it was
 * taken; an owner change clears the per-owner state, so nothing of one account is shown under
 * the next. Errors are said in the core's or the server's own words.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class ClaveViewModel(private val services: AppServices) : ViewModel() {
    private val _appearance = MutableStateFlow(Appearance.System)
    val appearance: StateFlow<Appearance> = _appearance.asStateFlow()

    val auth: StateFlow<AuthStatus> = services.hub
        .flatMapLatest { it?.status ?: flowOf(NO_SIGN_IN) }
        .stateIn(viewModelScope, SharingStarted.Eagerly, NO_SIGN_IN)

    val owner: StateFlow<OwnerSession?> = services.owner

    val store: StateFlow<StoreState> = services.owner
        .flatMapLatest { it?.store?.state ?: flowOf(StoreState()) }
        .stateIn(viewModelScope, SharingStarted.Eagerly, StoreState())

    private val _paired = MutableStateFlow<Set<String>>(emptySet())

    /** The machines a credential is kept for on this phone, for this owner. */
    val paired: StateFlow<Set<String>> = _paired.asStateFlow()

    private val _addresses = MutableStateFlow<List<MachineAddress>>(emptyList())

    /** The addresses the phone asks for machines, in the person's order, as the owner keeps them. */
    val addresses: StateFlow<List<MachineAddress>> = _addresses.asStateFlow()

    private val _addressError = MutableStateFlow<String?>(null)

    /** The last address change the owner services refused or could not make, in their words. */
    val addressError: StateFlow<String?> = _addressError.asStateFlow()

    private val _addingAddress = MutableStateFlow(false)

    /** An address is being added. */
    val addingAddress: StateFlow<Boolean> = _addingAddress.asStateFlow()

    private val _signingOut = MutableStateFlow(false)
    val signingOut: StateFlow<Boolean> = _signingOut.asStateFlow()

    private val _notice = MutableStateFlow<String?>(null)

    /** One transient sentence for the person (a sign-out's or a forgetting's warning, a link's reason). */
    val notice: StateFlow<String?> = _notice.asStateFlow()

    private val _busy = MutableStateFlow<Map<String, Set<String>>>(emptyMap())

    /** Per machine, the requests being resolved. */
    val busy: StateFlow<Map<String, Set<String>>> = _busy.asStateFlow()

    private val _requestNotices = MutableStateFlow<Map<String, Map<String, String>>>(emptyMap())

    /** Per machine, a sentence per request after a resolve that did not land. */
    val requestNotices: StateFlow<Map<String, Map<String, String>>> = _requestNotices.asStateFlow()

    private val _starting = MutableStateFlow<Map<String, String>>(emptyMap())

    /** Per machine, the id of the profile being started. */
    val starting: StateFlow<Map<String, String>> = _starting.asStateFlow()

    private val _refusals = MutableStateFlow<Map<String, String>>(emptyMap())

    /** Per machine, the server's sentence when it would not start a session. */
    val refusals: StateFlow<Map<String, String>> = _refusals.asStateFlow()

    private val _sessionOps = MutableStateFlow<Map<String, SessionBusy>>(emptyMap())

    /** By conversation key, the act under way on a session: a close, a resume, a switch of its account. One at a time. */
    val sessionOps: StateFlow<Map<String, SessionBusy>> = _sessionOps.asStateFlow()

    private val _pairing = MutableStateFlow<PairingState?>(null)

    /** The pairing under way or settled; null before it began. */
    val pairing: StateFlow<PairingState?> = _pairing.asStateFlow()

    /** One shell store per owner session, made on first use and let go with the owner. */
    private val shells = ConcurrentHashMap<OwnerSession, ShellStore>()

    private fun shellOf(owner: OwnerSession): ShellStore = shells.getOrPut(owner) {
        ShellStore(
            scope = owner.scope,
            connect = { owner.store.connect(it).client },
            events = owner.store.events,
            reloadSessions = { owner.store.loadSessions(it) },
        )
    }

    /** Per machine, the shell's reads: the desktop's groups, the accounts, their usage, the server's version. */
    val shell: StateFlow<Map<String, MachineShell>> = services.owner
        .flatMapLatest { owner -> owner?.let { shellOf(it).state } ?: flowOf(emptyMap()) }
        .stateIn(viewModelScope, SharingStarted.Eagerly, emptyMap())

    private val _prefs = MutableStateFlow<Map<String, ShellPrefs>>(emptyMap())

    /** Per machine, what the phone remembers of its shell: last used, defaults, folds. */
    val prefs: StateFlow<Map<String, ShellPrefs>> = _prefs.asStateFlow()

    private val _composer = MutableStateFlow<Map<String, ComposerDraft>>(emptyMap())

    /** Per machine, the quick composer's text and the choices made on its chips. */
    val composer: StateFlow<Map<String, ComposerDraft>> = _composer.asStateFlow()

    /** The machines whose stored composer text was read for this owner; a text typed since is never overwritten. */
    private val composerRead = ConcurrentHashMap.newKeySet<String>()

    /** One write of the composer's text at a time, each writing what the composer holds then. */
    private val composerWrites = Mutex()

    private val _refreshing = MutableStateFlow<Set<String>>(emptySet())

    /** The machines a pull is reading again: from the pull until its reads have answered or failed. */
    val refreshing: StateFlow<Set<String>> = _refreshing.asStateFlow()

    private val _lastReachable = MutableStateFlow<Map<String, Long>>(emptyMap())

    /** Per machine, when this phone last had it on the line: what "last seen" says of one that stopped answering. */
    val lastReachable: StateFlow<Map<String, Long>> = _lastReachable.asStateFlow()

    private val urls = Channel<String>(Channel.BUFFERED)

    /** The VIEW intents the activity received while running, in order. */
    val incomingUrls: Flow<String> = urls.receiveAsFlow()

    /** Machines whose server answered that it has no files route; a property of the server, not of a chat. */
    private val noFilesRoute = ConcurrentHashMap.newKeySet<String>()
    private val machinesLock = Mutex()

    /** Stops the pairing under way, if any. */
    @Volatile private var pairingStop: () -> Unit = {}

    init {
        viewModelScope.launch { _appearance.value = Appearance.of(services.kv.get(APPEARANCE_KEY)) }
        viewModelScope.launch {
            services.owner.collect { owner ->
                _pairing.value = null
                _busy.value = emptyMap()
                _requestNotices.value = emptyMap()
                _starting.value = emptyMap()
                _refusals.value = emptyMap()
                _sessionOps.value = emptyMap()
                _addressError.value = null
                _addingAddress.value = false
                _prefs.value = emptyMap()
                _composer.value = emptyMap()
                composerRead.clear()
                _refreshing.value = emptySet()
                _lastReachable.value = emptyMap()
                shells.keys.retainAll { it === owner }
                noFilesRoute.clear()
                _addresses.value = emptyList()
                if (owner != null) {
                    try {
                        _addresses.value = owner.services.addresses()
                    } catch (e: CancellationException) {
                        throw e
                    } catch (e: Exception) {
                        _addressError.value = addressErrorOf(e)
                    }
                    owner.store.loadMachines()
                }
            }
        }
        viewModelScope.launch {
            combine(services.owner, store.map { s -> s.machines.map { it.id } }.distinctUntilChanged()) { o, ids -> o to ids }
                .collect { (o, ids) -> refreshPaired(o, ids) }
        }
        viewModelScope.launch {
            // A machine is stamped while it answers and once more as it stops: the stamp left is when it was last heard.
            var answering = emptySet<String>()
            store.map { it.reachability }.distinctUntilChanged().collect { reachability ->
                val now = reachability.filterValues { it == Reachability.Reachable }.keys
                val at = services.clock.now()
                val heard = now + answering
                if (heard.isNotEmpty()) _lastReachable.update { it + heard.associateWith { at } }
                answering = now
            }
        }
    }

    private suspend fun refreshPaired(owner: OwnerSession?, ids: List<String> = store.value.machines.map { it.id }) {
        _paired.value = if (owner == null) emptySet() else ids.filter { owner.services.credentials.get(it) != null }.toSet()
    }

    /** Runs [block] on the current owner, if any; a failure the block does not catch is the notice. */
    private fun withOwner(block: suspend (OwnerSession) -> Unit) {
        val owner = services.owner.value ?: return
        viewModelScope.launch {
            try {
                block(owner)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _notice.value = messageOf(e)
            }
        }
    }

    /** The machine list holds [machineId], loading it once when it does not (a cold deep link). */
    private suspend fun ensureMachine(owner: OwnerSession, machineId: String) = machinesLock.withLock {
        if (owner.store.state.value.machines.none { it.id == machineId }) owner.store.loadMachines()
    }

    fun setAppearance(value: Appearance) {
        _appearance.value = value
        viewModelScope.launch { services.kv.set(APPEARANCE_KEY, value.id) }
    }

    fun showNotice(text: String) {
        if (text.isNotEmpty()) _notice.value = text
    }

    /** Clears the notice, only when it is still [text] (a newer one stays). */
    fun dismissNotice(text: String? = _notice.value) {
        _notice.update { if (it == text) null else it }
    }

    /** The activity's VIEW intent, handed to the navigation. */
    fun receiveUrl(url: String) {
        urls.trySend(url)
    }

    // ── machines and the account ──

    fun loadMachines() = withOwner { it.store.loadMachines() }

    /** Disconnects every machine, then opens the browser; a failure is the status's lastFailure. */
    fun signIn() {
        val hub = services.hub.value ?: return
        services.owner.value?.store?.disconnectAll()
        viewModelScope.launch {
            try {
                hub.signIn()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // The status carries the failure's word; the screen says it.
            }
        }
    }

    /** Clears the push registrations, then forgets the login; machines that did not confirm are said. */
    fun signOut() {
        val owner = services.owner.value ?: return
        owner.store.disconnectAll()
        _signingOut.value = true
        viewModelScope.launch {
            try {
                val result: PushCleanupResult = owner.services.signOut()
                if (result.pending != 0) _notice.value = if (result.retryRecorded) SIGNED_OUT_RETRY else SIGNED_OUT_NO_RETRY
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                _notice.value = SIGN_OUT_FAILED
            } finally {
                _signingOut.value = false
            }
        }
    }

    /**
     * Adds an address at the end of the list: kept by the owner services as an origin this
     * build sends a credential to (a refused one is [addressError]), then the list and the
     * machines read again, and [onAdded] so the form clears.
     */
    fun addAddress(url: String, name: String, onAdded: () -> Unit = {}) {
        val owner = services.owner.value ?: return
        if (_addingAddress.value) return
        _addingAddress.value = true
        changeAddresses(owner, settled = { _addingAddress.value = false }) {
            owner.services.addAddress(url, name)
            onAdded()
        }
    }

    /** Names the address [url]; a blank [name] takes its name away. */
    fun renameAddress(url: String, name: String) {
        val owner = services.owner.value ?: return
        changeAddresses(owner) { owner.services.renameAddress(url, name) }
    }

    /** Takes the address [url] out of the list; the machines paired through it stay paired. */
    fun removeAddress(url: String) {
        val owner = services.owner.value ?: return
        changeAddresses(owner) { owner.services.removeAddress(url) }
    }

    /**
     * One change of the list on [owner]: [change], then the list as the owner keeps it and the
     * machines listed again. A failure is [addressError] and lists nothing again; [settled]
     * runs either way.
     */
    private fun changeAddresses(owner: OwnerSession, settled: () -> Unit = {}, change: suspend () -> Unit) {
        _addressError.value = null
        viewModelScope.launch {
            try {
                change()
                val kept = owner.services.addresses()
                if (services.owner.value === owner) _addresses.value = kept
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (services.owner.value === owner) _addressError.value = addressErrorOf(e)
                return@launch
            } finally {
                settled()
            }
            owner.store.loadMachines()
        }
    }

    /**
     * Forgets the pairing of [machine]: its connection closed, its shell's reads dropped, the
     * cold launch no longer opening on it, then its push registration cleared on the machine
     * and its credential and record gone, and the machines listed again. A clear still owed,
     * this machine's or an earlier one's (an unknown count included), is said as a notice, the
     * way the sign-out says it.
     */
    fun forgetMachine(machine: Machine) = withOwner { owner ->
        val id = machine.id
        owner.store.disconnect(id)
        shellOf(owner).forget(id)
        if (owner.kv.get(LAST_MACHINE_KEY) == id) owner.kv.remove(LAST_MACHINE_KEY)
        val cleanup = owner.services.forgetMachine(id)
        if (cleanup.pending != 0) _notice.value = if (cleanup.retryRecorded) FORGOTTEN_RETRY else FORGOTTEN_NO_RETRY
        owner.store.loadMachines()
        refreshPaired(owner)
    }

    fun setMainMachine(machineId: String) = withOwner { it.store.setMainMachine(machineId) }

    fun removeDeveloperMachine(machineId: String) = withOwner { owner ->
        owner.store.removeDeveloperMachine(machineId)
        refreshPaired(owner)
    }

    /** A development build's server by address and token; [onDone] on success, [onError] with the sentence. */
    fun addDeveloperMachine(url: String, token: String, name: String, onDone: () -> Unit, onError: (String) -> Unit) {
        val owner = services.owner.value ?: return onError("The account is still loading. Try again.")
        viewModelScope.launch {
            try {
                owner.store.addDeveloperMachine(url, token, name)
                refreshPaired(owner)
                onDone()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                onError(messageOf(e))
            }
        }
    }

    /** Connects to the machine and remembers it as the one a cold launch opens on, when it is listed. */
    fun openMachine(machineId: String) = withOwner { owner ->
        ensureMachine(owner, machineId)
        if (owner.store.state.value.machines.none { it.id == machineId }) return@withOwner
        owner.kv.set(LAST_MACHINE_KEY, machineId)
        try {
            owner.store.connect(machineId)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // The lists say why in their own error fields.
        }
    }

    fun loadWorkspaces(machineId: String) = withOwner { owner ->
        ensureMachine(owner, machineId)
        owner.store.loadWorkspaces(machineId)
    }

    fun loadSessions(machineId: String) = withOwner { owner ->
        ensureMachine(owner, machineId)
        owner.store.loadSessions(machineId)
    }

    fun loadRequests(machineId: String) = withOwner { owner ->
        ensureMachine(owner, machineId)
        owner.store.loadRequests(machineId)
    }

    /** After a resume: the machine's sessions, requests and shell read again. */
    fun refreshMachine(machineId: String) {
        loadSessions(machineId)
        loadRequests(machineId)
        loadShell(machineId)
    }

    /**
     * One pull: [reads] on the current owner, [machineId] in [refreshing] from now until they
     * have all answered or failed, and never for less than [MIN_REFRESH_MS]. A pull made while
     * one is out joins it.
     */
    private fun pull(machineId: String, reads: suspend (OwnerSession) -> Unit) {
        val owner = services.owner.value ?: return
        if (machineId in _refreshing.value) return
        _refreshing.update { it + machineId }
        viewModelScope.launch {
            try {
                coroutineScope {
                    launch { delay(MIN_REFRESH_MS) }
                    launch {
                        ensureMachine(owner, machineId)
                        reads(owner)
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _notice.value = messageOf(e)
            } finally {
                _refreshing.update { it - machineId }
            }
        }
    }

    /** Home's pull: the sessions, the requests and the whole shell, read again together. */
    fun pullMachine(machineId: String) = pull(machineId) { owner ->
        coroutineScope {
            launch { owner.store.loadSessions(machineId) }
            launch { owner.store.loadRequests(machineId) }
            launch { shellOf(owner).refreshAndWait(machineId) }
        }
    }

    /** The session list's pull: the sessions, the requests their rows speak of, and the groups. */
    fun pullSessions(machineId: String) = pull(machineId) { owner ->
        coroutineScope {
            launch { owner.store.loadSessions(machineId) }
            launch { owner.store.loadRequests(machineId) }
            launch { shellOf(owner).refreshOverviewAndWait(machineId) }
        }
    }

    /** The limits page's pull: the accounts and their usage. */
    fun pullLimits(machineId: String) = pull(machineId) { owner -> shellOf(owner).refreshLimitsAndWait(machineId) }

    /**
     * Retry on a machine that does not answer: its connection is let go and made again now,
     * rather than at the push channel's next backoff, and everything it shows is read again.
     * Called from Home and the session list, where no chat is open on that connection.
     */
    fun retryMachine(machineId: String) {
        services.owner.value?.store?.disconnect(machineId)
        openMachine(machineId)
        loadWorkspaces(machineId)
        refreshMachine(machineId)
    }

    // ── the shell ──

    /** Every read of the machine's shell again (Home's and Settings' first look, a pull, a resume). */
    fun loadShell(machineId: String) = withOwner { owner ->
        ensureMachine(owner, machineId)
        shellOf(owner).refresh(machineId)
    }

    /** The groups again (the session list's pull). */
    fun refreshGroups(machineId: String) = withOwner { owner ->
        ensureMachine(owner, machineId)
        shellOf(owner).refreshOverview(machineId)
    }

    /** The accounts and their usage again (the limits page's pull). */
    fun refreshLimits(machineId: String) = withOwner { owner ->
        ensureMachine(owner, machineId)
        shellOf(owner).refreshLimits(machineId)
    }

    /**
     * Reads what the phone remembers of [machineId]'s shell, once per owner: its preferences,
     * and the text left in its quick composer, which goes back in the field unless the person
     * has typed there since.
     */
    fun loadPrefs(machineId: String) = withOwner { owner ->
        if (composerRead.add(machineId)) {
            val text = owner.kv.get(shellComposerKey(machineId)).orEmpty()
            if (text.isNotEmpty() && services.owner.value === owner) {
                updateComposer(machineId) { if (it.text.isEmpty()) it.copy(text = text) else it }
            }
        }
        if (_prefs.value.containsKey(machineId)) return@withOwner
        val stored = decodeShellPrefs(owner.kv.get(shellPrefsKey(machineId)))
        if (services.owner.value === owner) _prefs.update { if (it.containsKey(machineId)) it else it + (machineId to stored) }
    }

    private fun updatePrefs(machineId: String, change: (ShellPrefs) -> ShellPrefs) {
        val owner = services.owner.value ?: return
        val next = change(_prefs.value[machineId] ?: ShellPrefs())
        _prefs.update { it + (machineId to next) }
        viewModelScope.launch { owner.kv.set(shellPrefsKey(machineId), encodeShellPrefs(next)) }
    }

    /** The person folded or opened a group on the phone: it stays so on this phone. */
    fun setGroupFolded(machineId: String, groupId: String, folded: Boolean) =
        updatePrefs(machineId) { it.copy(folds = it.folds + (groupId to folded)) }

    /** Settings' default workspace of a new chat; null goes back to the last used. */
    fun setDefaultWorkspace(machineId: String, workspaceId: String?) = updatePrefs(machineId) { it.copy(defaultWorkspace = workspaceId) }

    /** Settings' default agent of a new chat; null goes back to the last used. */
    fun setDefaultProfile(machineId: String, profileId: String?) = updatePrefs(machineId) { it.copy(defaultProfile = profileId) }

    private fun updateComposer(machineId: String, change: (ComposerDraft) -> ComposerDraft) =
        _composer.update { it + (machineId to change(it[machineId] ?: ComposerDraft())) }

    /** The composer's text, kept on the phone as a chat's draft is: it survives the process, and an empty one is removed. */
    fun setComposerText(machineId: String, text: String) {
        // What is typed from now on stands: a stored text read later never replaces it.
        composerRead.add(machineId)
        updateComposer(machineId) { it.copy(text = text) }
        keepComposerText(machineId)
    }

    /** Writes what the composer of [machineId] holds when its turn comes, so the last write is the last text. */
    private fun keepComposerText(machineId: String) {
        val owner = services.owner.value ?: return
        viewModelScope.launch {
            composerWrites.withLock {
                if (services.owner.value !== owner) return@withLock
                val text = _composer.value[machineId]?.text.orEmpty()
                if (text.isEmpty()) owner.kv.remove(shellComposerKey(machineId)) else owner.kv.set(shellComposerKey(machineId), text)
            }
        }
    }

    fun pickComposerWorkspace(machineId: String, workspaceId: String) = updateComposer(machineId) { it.copy(workspaceId = workspaceId) }

    fun pickComposerProfile(machineId: String, profileId: String) = updateComposer(machineId) { it.copy(profileId = profileId) }

    /**
     * The quick composer's Send: a new chat on the chosen profile in the chosen workspace
     * (startSession, so one start at a time and the refusal kept for the composer), then
     * [onStarted] with the session and the text, which the chat sends through its own send
     * path as it opens. The workspace and the profile become the last used; the text leaves
     * the composer once the session exists, since the chat now holds it.
     */
    fun quickStart(machineId: String, onStarted: (SessionInfo, String) -> Unit) {
        val owner = services.owner.value ?: return
        val draft = _composer.value[machineId] ?: return
        val text = draft.text.trim()
        if (text.isEmpty()) return
        val pick = composerPick(owner.store.state.value, machineId, draft, _prefs.value[machineId] ?: ShellPrefs())
        val workspace = pick.workspace ?: return
        val profile = pick.profile ?: return
        startSession(machineId, workspace, profile) { info ->
            updatePrefs(machineId) { it.copy(lastWorkspace = workspace.id, lastProfile = profile.id) }
            _composer.update { it + (machineId to ComposerDraft()) }
            keepComposerText(machineId)
            onStarted(info, text)
        }
    }

    /** Answers a request; one the server says another client settled first keeps a sentence. */
    fun resolveRequest(machineId: String, requestId: String, response: RequestResponse) {
        val owner = services.owner.value ?: return
        _busy.update { it + (machineId to (it[machineId].orEmpty() + requestId)) }
        viewModelScope.launch {
            val notice = try {
                if (owner.store.resolveRequest(machineId, requestId, response).accepted) null else SETTLED_ELSEWHERE
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                messageOf(e)
            } finally {
                _busy.update { it + (machineId to (it[machineId].orEmpty() - requestId)) }
            }
            _requestNotices.update { all ->
                val mine = all[machineId].orEmpty()
                all + (machineId to if (notice == null) mine - requestId else mine + (requestId to notice))
            }
        }
    }

    // ── launch ──

    /**
     * Reads a file of [machineId] for the file screen (PRDCT-6332): its text, or why it could
     * not be read in the machine's words (a refused path, a missing file), never a notice.
     */
    suspend fun readFile(machineId: String, root: String, path: String): Result<FileText> {
        val owner = services.owner.value ?: return Result.failure(IllegalStateException("Sign in to read this file."))
        return try {
            ensureMachine(owner, machineId)
            Result.success(owner.store.readFile(machineId, root, path))
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    fun loadProfiles(source: String) = withOwner { owner ->
        ensureMachine(owner, source)
        owner.store.loadProfiles(source)
    }

    /** Starts a session from a profile; [onStarted] with the session, else the refusal kept for the screen. */
    fun startSession(machineId: String, workspace: WorkspaceView, profile: LaunchProfileView, onStarted: (SessionInfo) -> Unit) {
        val owner = services.owner.value ?: return
        if (_starting.value[machineId] != null) return
        _starting.update { it + (machineId to profile.id) }
        _refusals.update { it - machineId }
        viewModelScope.launch {
            try {
                onStarted(owner.store.startSession(machineId, workspace, profile))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _refusals.update { it + (machineId to messageOf(e)) }
            } finally {
                _starting.update { it - machineId }
            }
        }
    }

    // ── pairing ──

    /**
     * Pairs with [machine] once: the states as they come, a cancel stops it at the next step.
     * On the approval the machine becomes the main one when none was, and the push token is
     * registered (asking for the notification permission); a token the platform will not hand
     * is said as a notice, never as a pairing failure.
     */
    fun pair(machine: Machine?) {
        val owner = services.owner.value ?: return
        if (machine == null) {
            _pairing.value = PairingState.Failed(EnrollmentFailure.Protocol, MACHINE_UNAVAILABLE)
            return
        }
        pairingStop()
        val cancelled = AtomicBoolean(false)
        val cancel: () -> Boolean = { cancelled.get() || services.owner.value !== owner }
        pairingStop = { cancelled.set(true) }
        _pairing.value = PairingState.Requesting
        viewModelScope.launch {
            try {
                val result = owner.services.pair(machine, { state -> if (!cancel()) _pairing.value = state }, cancel)
                if (!cancel()) _pairing.value = result
                if (result !is PairingState.Approved || cancel()) return@launch
                // The credential store made it the main machine if none was: the store says so too.
                val main = owner.services.credentials.mainMachineId()
                if (main == null || main == machine.id) owner.store.setMainMachine(machine.id)
                refreshPaired(owner)
                when (val token = owner.services.registerPush(machine.id)) {
                    is TokenRegistration.Unsupported -> showNotice(token.reason)
                    is TokenRegistration.Failed -> showNotice(token.reason)
                    else -> Unit
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                if (!cancel()) _pairing.value = PairingState.Failed(EnrollmentFailure.Network, PAIRING_FAILED)
            }
        }
    }

    /** The person left the pairing or pressed Cancel: polling stops at the next step. */
    fun cancelPairing() {
        pairingStop()
        if (_pairing.value.let { it == null || it == PairingState.Requesting || it is PairingState.Waiting }) {
            _pairing.value = PairingState.Cancelled
        }
    }

    /** Forgets a settled pairing before a new screen starts one. */
    fun resetPairing() {
        pairingStop()
        _pairing.value = null
    }

    // ── a session's life ──

    /** Marks [op] under way on [key], unless an act already is: answers whether this one may go. */
    private fun beginOp(key: String, op: SessionBusy): Boolean {
        var began = false
        _sessionOps.update {
            if (key in it) {
                it
            } else {
                began = true
                it + (key to op)
            }
        }
        return began
    }

    /**
     * Closes a session on its machine, once the person confirmed: the agent stops there and its
     * tab closes. [onClosed] once the server said so (the lists were read again by then); a
     * refusal is the notice, in the server's sentence.
     */
    fun closeSession(machineId: String, sessionId: String, onClosed: () -> Unit = {}) {
        val owner = services.owner.value ?: return
        val key = conversationKey(machineId, sessionId)
        if (!beginOp(key, SessionBusy.Closing)) return
        viewModelScope.launch {
            try {
                val outcome = owner.store.stopSession(machineId, sessionId)
                if (outcome.ok) onClosed() else showNotice(outcome.error ?: "The session could not be closed.")
            } finally {
                _sessionOps.update { it - key }
            }
        }
    }

    /**
     * Resume on an ended session: a restart only if it is stopped, on the account it had. A
     * refusal because it runs after all is no failure ([RestartOutcome.Running]); a session
     * that came back without its conversation says so.
     */
    fun resumeSession(machineId: String, sessionId: String, onDone: (RestartOutcome) -> Unit = {}) =
        restart(machineId, sessionId, SessionBusy.Resuming, AccountOverride(), onlyIfStopped = true, resendRejected = false, onDone)

    /**
     * Moves a session of [provider] to [account]; [fromLimit]: asked from the limit notice, so the
     * message the old account refused is sent again on the new one.
     */
    fun switchAccount(
        machineId: String,
        sessionId: String,
        provider: String,
        account: AccountChoice,
        fromLimit: Boolean,
        onDone: (RestartOutcome) -> Unit = {},
    ) = restart(machineId, sessionId, SessionBusy.Switching, accountOverrideOf(provider, account), onlyIfStopped = false, resendRejected = fromLimit, onDone)

    private fun restart(
        machineId: String,
        sessionId: String,
        op: SessionBusy,
        account: AccountOverride,
        onlyIfStopped: Boolean,
        resendRejected: Boolean,
        onDone: (RestartOutcome) -> Unit,
    ) {
        val owner = services.owner.value ?: return
        val key = conversationKey(machineId, sessionId)
        if (!beginOp(key, op)) return
        viewModelScope.launch {
            try {
                val outcome = owner.store.restartSession(machineId, sessionId, account, onlyIfStopped, resendRejected)
                when (outcome) {
                    is RestartOutcome.Failed -> showNotice(outcome.message)
                    is RestartOutcome.Restarted -> if (!outcome.resumed) showNotice(STARTED_FRESH)
                    is RestartOutcome.Running -> Unit
                }
                onDone(outcome)
            } finally {
                _sessionOps.update { it - key }
            }
        }
    }

    // ── chat ──

    /** The composer and subscription of one conversation on the current owner; null while no owner exists. */
    fun chat(machineId: String, sessionId: String): ChatSession? {
        val owner = services.owner.value ?: return null
        return ChatSession(
            owner = owner,
            machineId = machineId,
            sessionId = sessionId,
            files = services.files,
            scope = viewModelScope,
            filesRouteOf = { it !in noFilesRoute },
            markNoFilesRoute = { noFilesRoute.add(it) },
        )
    }

    companion object {
        /** The factory the activity builds the ViewModel with, from the process's services. */
        fun factory(services: AppServices): ViewModelProvider.Factory = viewModelFactory {
            initializer { ClaveViewModel(services) }
        }
    }
}
