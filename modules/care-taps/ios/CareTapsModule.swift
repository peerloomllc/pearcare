import ExpoModulesCore
import EXNotifications
import UserNotifications

// Handles "Took it" and "Later" on PearCare reminders natively, so the buttons
// work when no app code is running. The iOS half of plugins/with-android-care-taps.js;
// see that file and src/tapQueue.js for the whole design.
//
// The categories use opensAppToForeground: false, so iOS launches the app in the
// background and calls the notification center delegate. expo-notifications
// owns that delegate (NotificationCenterManager) and forwards to every
// NotificationDelegate registered with it; ours is registered at launch by
// CareTapsAppDelegateSubscriber, before the response arrives. For a took/later
// tap on one of our reminders it:
//   - appends the tap to Library/Application Support/pearcare-taps.jsonl;
//   - removes the delivered notification;
//   - "Later": adds the repeat itself ('later:' + occurrence id, same content
//     and category, 10 minutes out);
//   - "Took it": removes a pending 'later:' repeat.
// An unanswered pill rings once more ('again:' + occurrence id, set by
// lib/reminders.ts): "Took it" removes that one too and "Later" moves it to half
// an hour after the repeat.
// A reminder for several pills (src/together.js) has `itemIds`: its tap is queued
// once per pill.
// It returns true, so expo does not queue the response for JS. The expo
// emitter still sees it, but PearCare's JS no longer listens for responses;
// it drains the queue instead (lib/taps.ts). NotificationCenterManager calls
// the completion handler after the delegates return.

extension Notification.Name {
  static let careTapsChanged = Notification.Name("PearCareCareTapsChanged")
}

final class CareTapsStore {
  static let shared = CareTapsStore()
  private let lock = NSLock()

  private var url: URL {
    let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir.appendingPathComponent("pearcare-taps.jsonl")
  }

  private func lines() -> [String] {
    guard let text = try? String(contentsOf: url, encoding: .utf8) else { return [] }
    return text.split(separator: "\n").map(String.init).filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
  }

  func append(_ entry: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: entry),
          let line = String(data: data, encoding: .utf8) else { return }
    lock.lock(); defer { lock.unlock() }
    let bytes = Data((line + "\n").utf8)
    if let handle = try? FileHandle(forWritingTo: url) {
      handle.seekToEndOfFile()
      handle.write(bytes)
      handle.closeFile()
    } else {
      try? bytes.write(to: url, options: .atomic)
    }
  }

  func readAll() -> String {
    lock.lock(); defer { lock.unlock() }
    let parsed = lines().compactMap { line -> Any? in
      guard let d = line.data(using: .utf8) else { return nil }
      return try? JSONSerialization.jsonObject(with: d)
    }
    guard let data = try? JSONSerialization.data(withJSONObject: parsed),
          let text = String(data: data, encoding: .utf8) else { return "[]" }
    return text
  }

  // Remove the given ids and any line that does not parse.
  func ack(_ ids: [String]) -> Int {
    lock.lock(); defer { lock.unlock() }
    let drop = Set(ids)
    var keep: [String] = []
    var removed = 0
    for line in lines() {
      let obj = line.data(using: .utf8).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
      let id = obj?["id"] as? String ?? ""
      if id.isEmpty || drop.contains(id) { removed += 1 } else { keep.append(line) }
    }
    if keep.isEmpty { try? FileManager.default.removeItem(at: url) }
    else { try? Data((keep.joined(separator: "\n") + "\n").utf8).write(to: url, options: .atomic) }
    return removed
  }
}

final class CareTapsDelegate: NotificationDelegate {
  static let shared = CareTapsDelegate()
  static let laterSeconds: TimeInterval = 10 * 60
  // The same as AGAIN_MINUTES in src/reminderPlan.js.
  static let againSeconds: TimeInterval = 30 * 60

  func didReceive(_ response: UNNotificationResponse, completionHandler: @escaping () -> Void) -> Bool {
    let action = response.actionIdentifier
    guard action == "took" || action == "later" else { return false }
    let request = response.notification.request
    let info = request.content.userInfo
    guard let occ = info["occ"] as? String, occ.hasPrefix("occ:") else { return false }

    let tapAtMs = Int64(Date().timeIntervalSince1970 * 1000)
    for itemId in (info["itemIds"] as? String ?? info["itemId"] as? String ?? "").components(separatedBy: ",") {
      CareTapsStore.shared.append([
        "id": UUID().uuidString,
        "action": action,
        "notificationId": request.identifier,
        "occ": occ,
        "date": info["date"] as? String ?? "",
        "itemId": itemId,
        "slot": info["slot"] as? String ?? "",
        "tapAt": tapAtMs,
      ])
    }

    let center = UNUserNotificationCenter.current()
    let laterId = "later:" + occ
    let againId = "again:" + occ
    let pill = info["type"] as? String == "pill"
    center.removeDeliveredNotifications(withIdentifiers: [occ, laterId, againId])
    if action == "later" {
      // lib/reminders.ts reads `ringsAt`. Sound and level: a reminder it showed again
      // without ringing has neither.
      func put(_ id: String, _ seconds: TimeInterval) {
        guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else { return }
        var next = info
        next["ringsAt"] = tapAtMs + Int64(seconds * 1000)
        content.userInfo = next
        content.sound = .default
        if pill, #available(iOS 15.0, *) { content.interruptionLevel = .timeSensitive }
        center.add(UNNotificationRequest(identifier: id, content: content, trigger: UNTimeIntervalNotificationTrigger(timeInterval: seconds, repeats: false)))
      }
      put(laterId, CareTapsDelegate.laterSeconds)
      if pill { put(againId, CareTapsDelegate.laterSeconds + CareTapsDelegate.againSeconds) }
    } else {
      center.removePendingNotificationRequests(withIdentifiers: [laterId, againId])
      let afterDoneMs = (info["afterDoneMs"] as? NSNumber)?.int64Value ?? 0
      if afterDoneMs > 0, let itemId = info["itemId"] as? String, !itemId.isEmpty,
         let content = request.content.mutableCopy() as? UNMutableNotificationContent {
        let nextAtMs = tapAtMs + afterDoneMs
        let nextDateObj = Date(timeIntervalSince1970: TimeInterval(nextAtMs) / 1000.0)
        let comps = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: nextDateObj)
        let nextDate = String(format: "%04d%02d%02d", comps.year ?? 0, comps.month ?? 0, comps.day ?? 0)
        let nextSlot = String(format: "%02d%02d", comps.hour ?? 0, comps.minute ?? 0)
        let nextOcc = "occ:" + nextDate + ":" + itemId + ":" + nextSlot
        var nextInfo = info
        nextInfo["occ"] = nextOcc
        nextInfo["date"] = nextDate
        nextInfo["slot"] = nextSlot
        nextInfo["at"] = nextAtMs
        content.userInfo = nextInfo
        let delay = max(1.0, TimeInterval(afterDoneMs) / 1000.0)
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: delay, repeats: false)
        center.add(UNNotificationRequest(identifier: nextOcc, content: content, trigger: trigger))
        if pill {
          let again = UNTimeIntervalNotificationTrigger(timeInterval: delay + CareTapsDelegate.againSeconds, repeats: false)
          center.add(UNNotificationRequest(identifier: "again:" + nextOcc, content: content, trigger: again))
        }
      }
    }
    NotificationCenter.default.post(name: .careTapsChanged, object: nil)
    return true
  }
}

public class CareTapsAppDelegateSubscriber: ExpoAppDelegateSubscriber {
  public func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    NotificationCenterManager.shared.addDelegate(CareTapsDelegate.shared)
    return true
  }
}

public class CareTapsModule: Module {
  private var observer: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("CareTaps")
    Events("CareTapsChanged")

    OnStartObserving { [weak self] in
      self?.observer = NotificationCenter.default.addObserver(forName: .careTapsChanged, object: nil, queue: .main) { [weak self] _ in
        self?.sendEvent("CareTapsChanged", [:])
      }
    }
    OnStopObserving {
      if let o = self.observer { NotificationCenter.default.removeObserver(o) }
      self.observer = nil
    }

    AsyncFunction("read") { () -> String in
      return CareTapsStore.shared.readAll()
    }
    AsyncFunction("ack") { (ids: [String]) -> Int in
      return CareTapsStore.shared.ack(ids)
    }
    // expo-notifications stores the phone's time zone in every calendar trigger,
    // so after travel it would ring at the old zone's clock time. Set those again
    // without a zone: then iOS uses the zone the phone is in. Returns how many.
    AsyncFunction("followClock") { (promise: Promise) in
      let center = UNUserNotificationCenter.current()
      center.getPendingNotificationRequests { requests in
        let group = DispatchGroup()
        var moved = 0
        for request in requests {
          guard let old = request.trigger as? UNCalendarNotificationTrigger, !old.repeats,
                old.dateComponents.calendar != nil || old.dateComponents.timeZone != nil else { continue }
          var clock = DateComponents()
          clock.year = old.dateComponents.year
          clock.month = old.dateComponents.month
          clock.day = old.dateComponents.day
          clock.hour = old.dateComponents.hour
          clock.minute = old.dateComponents.minute
          clock.second = old.dateComponents.second
          let trigger = UNCalendarNotificationTrigger(dateMatching: clock, repeats: false)
          moved += 1
          group.enter()
          center.add(UNNotificationRequest(identifier: request.identifier, content: request.content, trigger: trigger)) { _ in group.leave() }
        }
        group.notify(queue: .main) { promise.resolve(moved) }
      }
    }
  }
}
