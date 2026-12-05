import ExpoModulesCore
import UIKit

public final class LauncherIconModule: Module {
  public func definition() -> ModuleDefinition {
    Name("FourteenLauncherIcon")

    AsyncFunction("getState") { () -> [String: Any] in
      let app = UIApplication.shared
      return ["current": app.alternateIconName.map { String($0.dropFirst("AppIcon-".count)) } ?? "classic",
              "available": app.supportsAlternateIcons]
    }.runOnQueue(.main)

    AsyncFunction("setIcon") { (id: String, promise: Promise) in
      let app = UIApplication.shared
      let name: String? = id == "classic" ? nil : "AppIcon-\(id)"
      let icons = Bundle.main.object(forInfoDictionaryKey: "CFBundleIcons") as? [String: Any]
      let alternates = icons?["CFBundleAlternateIcons"] as? [String: Any]
      guard app.supportsAlternateIcons, name.map({ alternates?[$0] != nil }) ?? true else {
        promise.reject("ICON_UNAVAILABLE", "This app icon is not available.")
        return
      }
      guard app.alternateIconName != name else {
        promise.resolve(nil)
        return
      }
      app.setAlternateIconName(name) { error in
        if let error {
          promise.reject("ICON_CHANGE_FAILED", error.localizedDescription)
        } else {
          promise.resolve(nil)
        }
      }
    }.runOnQueue(.main)
  }
}
