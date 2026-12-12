package expo.modules.launchericon

import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// A distinct set discards explicit enabled/disabled flags from the test build
// with the retired Classic icon, yielding one new primary icon on update.
private const val PREFIX = ".LauncherIcon_v2_"

class LauncherIconModule : Module() {
  private val lock = Any()

  override fun definition() = ModuleDefinition {
    Name("FourteenLauncherIcon")

    AsyncFunction("getState") {
      synchronized(lock) {
        val context = requireNotNull(appContext.reactContext)
        val aliases = launcherAliases(context)
        val selected = aliases.entries.firstOrNull { (id, component) ->
          when (context.packageManager.getComponentEnabledSetting(component)) {
            PackageManager.COMPONENT_ENABLED_STATE_ENABLED -> true
            PackageManager.COMPONENT_ENABLED_STATE_DEFAULT -> id == "black"
            else -> false
          }
        }?.key ?: "black"
        mapOf("current" to selected, "available" to (aliases.size > 1 && aliases.containsKey("black")))
      }
    }

    AsyncFunction("setIcon") { id: String ->
      synchronized(lock) {
        val context = requireNotNull(appContext.reactContext)
        val pm = context.packageManager
        val aliases = launcherAliases(context)
        val target = requireNotNull(aliases[id]) { "This app icon is not available." }
        val enable = PackageManager.COMPONENT_ENABLED_STATE_ENABLED
        val disable = PackageManager.COMPONENT_ENABLED_STATE_DISABLED
        val flags = PackageManager.DONT_KILL_APP
        val changes = aliases.values.mapNotNull { component ->
          val state = if (component == target) enable else disable
          if (pm.getComponentEnabledSetting(component) == state) null else component to state
        }
        if (changes.isNotEmpty()) {
          if (Build.VERSION.SDK_INT >= 33) {
            pm.setComponentEnabledSettings(changes.map { (component, state) ->
              PackageManager.ComponentEnabledSetting(component, state, flags)
            })
          } else {
            // Older versions do not offer atomic updates. Enable the new alias before disabling old ones.
            changes.sortedBy { it.first != target }.forEach { (component, state) ->
              pm.setComponentEnabledSetting(component, state, flags)
            }
          }
        }
        Unit
      }
    }
  }

  @Suppress("DEPRECATION")
  private fun launcherAliases(context: Context): Map<String, ComponentName> {
    val packageName = context.packageName
    val prefix = packageName + PREFIX
    val flags = PackageManager.GET_ACTIVITIES or PackageManager.MATCH_DISABLED_COMPONENTS
    return context.packageManager.getPackageInfo(packageName, flags).activities.orEmpty()
      .filter { it.name.startsWith(prefix) && it.targetActivity == "$packageName.MainActivity" }
      .associate { it.name.removePrefix(prefix) to ComponentName(packageName, it.name) }
  }
}
