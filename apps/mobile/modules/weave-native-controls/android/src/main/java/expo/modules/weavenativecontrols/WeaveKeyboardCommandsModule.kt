package expo.modules.weavenativecontrols

import android.content.Context
import android.view.KeyEvent
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

class WeaveKeyboardCommandsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("WeaveKeyboardCommands")

    View(WeaveKeyboardCommandsView::class) {
      Prop("enabledCommands") { view: WeaveKeyboardCommandsView, commands: List<String> ->
        view.enabledCommands = commands.toSet()
      }
      Events("onCommand")
    }
  }
}

class WeaveKeyboardCommandsView(
  context: Context,
  appContext: AppContext
) : ExpoView(context, appContext) {
  private val onCommand by EventDispatcher()
  var enabledCommands = emptySet<String>()

  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    val command = commandFor(event)?.takeIf { enabledCommands.contains(it) }
    if (command != null) onCommand(mapOf("command" to command))
    return command != null || super.dispatchKeyEvent(event)
  }

  private fun commandFor(event: KeyEvent): String? {
    if (event.action != KeyEvent.ACTION_DOWN || event.repeatCount != 0) {
      return null
    }
    if (event.keyCode == KeyEvent.KEYCODE_TAB && !event.isCtrlPressed && !event.isAltPressed) {
      return if (event.isShiftPressed) "searchPreviousTab" else "searchNextTab"
    }
    if (!event.isCtrlPressed) return null
    return when {
      event.keyCode == KeyEvent.KEYCODE_K && !event.isShiftPressed && !event.isAltPressed -> "search"
      event.keyCode == KeyEvent.KEYCODE_P && !event.isShiftPressed && !event.isAltPressed -> "commandPalette"
      event.keyCode == KeyEvent.KEYCODE_C && event.isShiftPressed && !event.isAltPressed ->
        "copyThreadReference"
      event.keyCode == KeyEvent.KEYCODE_H && event.isShiftPressed && !event.isAltPressed ->
        "cycleHost"
      else -> null
    }
  }
}
