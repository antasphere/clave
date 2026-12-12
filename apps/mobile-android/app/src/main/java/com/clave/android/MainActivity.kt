package com.clave.android

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.platform.LocalView
import androidx.core.view.WindowCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.clave.android.ui.ClaveApp
import com.clave.android.ui.ClaveViewModel
import com.clave.ui.theme.claveColorsFor
import com.clave.ui.theme.themeFor

/**
 * The one activity: edge to edge, the notification permission's launcher registered before
 * any content, and the app. The URL it was launched with goes to the app's own cold-launch
 * rule and is taken off the intent, so the navigation library never handles it a second
 * time; a VIEW intent that arrives while it runs is handed to the app's navigation. The
 * system's splash stays up until the app has laid its launch stack, so a launch goes from
 * the splash to the screen it opens on: never Machines first, then Home.
 */
class MainActivity : ComponentActivity() {
    private val viewModel: ClaveViewModel by viewModels { ClaveViewModel.factory(services(this)) }

    // Firebase's play-services-basement pulls androidx.fragment 1.1.0 onto the classpath; this
    // activity is a ComponentActivity with no fragment, so the result never routes through one.
    @SuppressLint("InvalidFragmentVersionForActivityResult")
    private val notificationPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        NotificationPermissionRequests.answer(granted)
    }

    private val askNotifications: () -> Unit = { notificationPermission.launch(Manifest.permission.POST_NOTIFICATIONS) }

    /** The system's splash, held until the launch stack is laid; read by the tests of the launch. */
    internal val splash = SplashHold()

    private val main = Handler(Looper.getMainLooper())

    /** The upper bound of the hold: the splash goes then, whatever the app has said. */
    private val splashDeadline = Runnable { splash.launchLaid() }

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        holdSplash()
        NotificationPermissionRequests.attach(askNotifications)
        val launchUrl = if (savedInstanceState == null) intent?.dataString else null
        intent?.data = null
        val services = services(this)
        setContent {
            val appearance by viewModel.appearance.collectAsStateWithLifecycle()
            val dark = claveColorsFor(themeFor(appearance, isSystemInDarkTheme())).isDark
            val view = LocalView.current
            SideEffect {
                val bars = WindowCompat.getInsetsController(window, view)
                bars.isAppearanceLightStatusBars = !dark
                bars.isAppearanceLightNavigationBars = !dark
            }
            ClaveApp(services, launchUrl, viewModel, onStarted = splash::launchLaid)
        }
    }

    /**
     * Keeps the system's splash over the window until the app says its launch stack is laid:
     * Android 12 and later hand the splash's view to the app at its first frame, and it stays
     * until removed. The app composes and draws beneath it meanwhile, under its own plain
     * cover, which is all an older Android shows. The app bounds its own launch (the wait for
     * the stored login, then for the stack), and the hold has an upper bound of its own on top
     * ([SPLASH_MAX_MS]), so the splash never stays for good.
     */
    private fun holdSplash() {
        main.postDelayed(splashDeadline, SPLASH_MAX_MS)
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
        splashScreen.setOnExitAnimationListener { view -> splash.handedOver { view.remove() } }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        intent.dataString?.let(viewModel::receiveUrl)
    }

    override fun onDestroy() {
        NotificationPermissionRequests.detach(askNotifications)
        main.removeCallbacks(splashDeadline)
        super.onDestroy()
    }
}
