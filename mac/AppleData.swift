// 中控台数据助手：日历、提醒事项、屏幕使用时间只经过它；这几样的系统权限（日历、提醒事项、完全磁盘访问）也只给它，
// 中控台本体和它启动的网页服务拿不到。
// 中控台.app 定时把它打开（不抢前台）；它读一遍，把整理好的结果写进
// ~/Library/Application Support/local.control-center/apple/，然后退出。写出的文件只有自己能读（0600）：
// · calendar.json：今明两天的日程（标题、起止时间、日历颜色）、今明两天到期和已经过期的提醒、前 7 天到后 7 天每天的日程数和时长。
//   不写地点、备注、参与人、网址；生日日历和已取消的日程不要。
// · health.txt：iPhone 快捷指令存进 iCloud 云盘的「中控台/health.txt」原样复制一份，中控台本体就不用再要 iCloud 云盘的权限。
// · screentime.json：近 15 天每天、每类设备、每个分类的使用秒数和凌晨 0–5 点的秒数（读 knowledgeC.db，需要完全磁盘访问）；不写 app 名字。
// · status.json：这次读的时间、健康导出找没找到、屏幕使用时间读到几行（只含条数的诊断）。
// 弹权限框时会一直等用户点；等太久就自己退出（150 秒），下一轮再来。
// 加 --probe：只记录屏幕使用时间那几个数据库的「形状」（文件名、表名、列名、行数、最早和最晚的时间），不读具体数值，写 probe.json。
// 加 --selftest：只跑本文件里纯计算部分的自检，不碰任何数据，通过就退出码 0。
// 日期一律按北京时间分天；全天日程和不带时区的提醒是「浮动」日期，按写下时的年月日算。
import AppKit
import EventKit
import SQLite3

let beijing = TimeZone(identifier: "Asia/Shanghai")!
let bj: Calendar = { var c = Calendar(identifier: .gregorian); c.timeZone = beijing; return c }()
let home = FileManager.default.homeDirectoryForCurrentUser
let outDir = home.appendingPathComponent("Library/Application Support/local.control-center/apple", isDirectory: true)
let maxHealthBytes = 4 * 1024 * 1024
let maxListed = 60

let isoFormatter: ISO8601DateFormatter = {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return f
}()
func iso(_ d: Date) -> String { isoFormatter.string(from: d) }

// 某一时刻在某个日历（时区）里是哪一天：'YYYY-MM-DD'
func dayKey(_ d: Date, _ cal: Calendar = bj) -> String {
    let c = cal.dateComponents([.year, .month, .day], from: d)
    return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
}

struct Day { let key: String; let start: Date; let end: Date }

// 前 7 天到后 6 天，共 14 天（北京时间）；下标 7 是今天、8 是明天
func window(now: Date) -> [Day] {
    let today = bj.startOfDay(for: now)
    return (-7...6).map { i in
        let s = bj.date(byAdding: .day, value: i, to: today)!
        return Day(key: dayKey(s), start: s, end: bj.date(byAdding: .day, value: 1, to: s)!)
    }
}

struct Ev {
    let title: String
    let allDay: Bool
    let start: Date
    let end: Date
    let startDay: String // 全天日程才有：第一天和最后一天（浮动日期）
    let endDay: String
    let color: String?
}

func touches(_ e: Ev, _ d: Day) -> Bool {
    if e.allDay { return e.startDay <= d.key && d.key <= e.endDay }
    return (e.start < d.end && e.end > d.start) || (e.start == e.end && e.start >= d.start && e.start < d.end)
}

func dayCounts(_ events: [Ev], _ days: [Day]) -> [[String: Any]] {
    days.map { d in
        var timed = 0, allDay = 0, seconds = 0.0
        for e in events where touches(e, d) {
            if e.allDay {
                allDay += 1
            } else {
                timed += 1
                seconds += min(e.end, d.end).timeIntervalSince(max(e.start, d.start))
            }
        }
        return ["date": d.key, "timed": timed, "allDay": allDay, "minutes": Int((seconds / 60).rounded())]
    }
}

func eventJSON(_ e: Ev) -> [String: Any] {
    var o: [String: Any] = ["title": e.title, "allDay": e.allDay]
    if e.allDay {
        o["startDay"] = e.startDay
        o["endDay"] = e.endDay
    } else {
        o["start"] = iso(e.start)
        o["end"] = iso(e.end)
    }
    if let c = e.color { o["color"] = c }
    return o
}

func hex(_ color: NSColor?) -> String? {
    guard let c = color?.usingColorSpace(.sRGB) else { return nil }
    let v = [c.redComponent, c.greenComponent, c.blueComponent].map { max(0, min(255, Int(($0 * 255).rounded()))) }
    return String(format: "#%02X%02X%02X", v[0], v[1], v[2])
}

// 提醒的截止：带时间的给时刻（没写时区按北京时间），只写了日期的给浮动日期
func due(_ dc: DateComponents) -> (date: Date?, day: String?) {
    guard let y = dc.year, let m = dc.month, let d = dc.day else { return (nil, nil) }
    guard let h = dc.hour else { return (nil, String(format: "%04d-%02d-%02d", y, m, d)) }
    var cal = bj
    if let tz = dc.timeZone { cal.timeZone = tz }
    return (cal.date(from: DateComponents(year: y, month: m, day: d, hour: h, minute: dc.minute ?? 0, second: dc.second ?? 0)), nil)
}

func statusName(_ s: EKAuthorizationStatus) -> String {
    switch s {
    case .fullAccess: return "ok"
    case .writeOnly: return "writeOnly"
    case .denied: return "denied"
    case .restricted: return "restricted"
    case .notDetermined: return "notDetermined"
    @unknown default: return "error"
    }
}

// 第一次会弹系统权限框；之后直接给已有的状态
func ensureAccess(_ type: EKEntityType) async -> String {
    if EKEventStore.authorizationStatus(for: type) == .notDetermined {
        let s = EKEventStore()
        do {
            if type == .event { _ = try await s.requestFullAccessToEvents() } else { _ = try await s.requestFullAccessToReminders() }
        } catch {
            return "error"
        }
        // 回答之后系统要过一会儿才报出新状态（2026-11-03 第一次运行实测读到了「没问过」），最多等 3 秒
        var waited = 0
        while EKEventStore.authorizationStatus(for: type) == .notDetermined && waited < 12 {
            try? await Task.sleep(nanoseconds: 250_000_000)
            waited += 1
        }
    }
    return statusName(EKEventStore.authorizationStatus(for: type))
}

func fetchReminders(_ store: EKEventStore, _ p: NSPredicate) async -> [EKReminder] {
    await withCheckedContinuation { c in store.fetchReminders(matching: p) { c.resume(returning: $0 ?? []) } }
}

func collectCalendar(now: Date) async -> [String: Any] {
    let calStatus = await ensureAccess(.event)
    let remStatus = await ensureAccess(.reminder)
    let store = EKEventStore() // 授权之后新建一个，才看得到数据
    let days = window(now: now)
    let shownDays = [days[7], days[8]]
    var calendar: [String: Any] = ["status": calStatus]
    if calStatus == "ok" {
        // 浮动的全天日程按这台 Mac 的时区（芝加哥）落在 0 点，前后各多取一天再按日期筛
        let local = Calendar.current
        let p = store.predicateForEvents(withStart: days[0].start.addingTimeInterval(-86400), end: days[13].end.addingTimeInterval(86400), calendars: nil)
        let events: [Ev] = store.events(matching: p).compactMap { e in
            if e.calendar.type == .birthday || e.status == .canceled { return nil }
            let start: Date = e.startDate, end = max(e.endDate ?? start, start)
            let title = String((e.title ?? "").prefix(200))
            let color = hex(e.calendar.color)
            if e.isAllDay {
                let last = end > start ? end.addingTimeInterval(-1) : start
                return Ev(title: title, allDay: true, start: start, end: end, startDay: dayKey(start, local), endDay: dayKey(last, local), color: color)
            }
            return Ev(title: title, allDay: false, start: start, end: end, startDay: "", endDay: "", color: color)
        }
        let shown = events.filter { e in shownDays.contains { touches(e, $0) } }.sorted { $0.start < $1.start }
        calendar["events"] = shown.prefix(maxListed).map(eventJSON)
        calendar["days"] = dayCounts(events, days)
    }
    var reminders: [String: Any] = ["status": remStatus]
    if remStatus == "ok" {
        let open = await fetchReminders(store, store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: nil))
        let done = await fetchReminders(store, store.predicateForCompletedReminders(withCompletionDateStarting: days[7].start, ending: now, calendars: nil))
        let tomorrow = days[8]
        let items: [(at: Date, json: [String: Any])] = open.compactMap { r in
            guard let dc = r.dueDateComponents else { return nil }
            let (date, day) = due(dc)
            var o: [String: Any] = ["title": String((r.title ?? "").prefix(200))]
            if let c = hex(r.calendar?.color) { o["color"] = c }
            if let date, date < tomorrow.end {
                o["due"] = iso(date)
                return (date, o)
            }
            if let day, day <= tomorrow.key, let at = bj.date(from: DateComponents(year: Int(day.prefix(4)), month: Int(day.dropFirst(5).prefix(2)), day: Int(day.suffix(2)))) {
                o["dueDay"] = day
                return (at, o)
            }
            return nil
        }
        reminders["items"] = items.sorted { $0.at < $1.at }.prefix(maxListed).map(\.json)
        reminders["open"] = open.count
        reminders["doneToday"] = done.count
    }
    return ["version": 1, "generatedAt": iso(now), "calendar": calendar, "reminders": reminders]
}

// MARK: 写文件：先写同目录的临时文件再改名，只有自己能读
func write(_ name: String, _ data: Data) throws {
    let fm = FileManager.default
    try fm.createDirectory(at: outDir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    let url = outDir.appendingPathComponent(name)
    let tmp = outDir.appendingPathComponent(".\(name).\(getpid()).tmp")
    try data.write(to: tmp)
    try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: tmp.path)
    guard rename(tmp.path, url.path) == 0 else {
        try? fm.removeItem(at: tmp)
        throw CocoaError(.fileWriteUnknown)
    }
}

func json(_ obj: Any) -> Data {
    (try? JSONSerialization.data(withJSONObject: obj, options: [.sortedKeys, .withoutEscapingSlashes])) ?? Data("{}".utf8)
}

// MARK: 健康：iPhone 快捷指令导出到 iCloud 云盘的文件，原样复制
func copyHealth() -> (status: String, modified: Date?) {
    let docs = home.appendingPathComponent("Library/Mobile Documents")
    let candidates = [
        docs.appendingPathComponent("iCloud~is~workflow~my~workflows/Documents/中控台/health.txt"), // 快捷指令默认存的「Shortcuts」文件夹
        docs.appendingPathComponent("com~apple~CloudDocs/中控台/health.txt"),
    ]
    let found = candidates.compactMap { url -> (url: URL, modified: Date)? in
        guard let a = try? FileManager.default.attributesOfItem(atPath: url.path), let m = a[.modificationDate] as? Date else { return nil }
        return (url, m)
    }.max { $0.modified < $1.modified }
    guard let found else { return ("missing", nil) }
    guard let data = try? Data(contentsOf: found.url) else { return ("unreadable", found.modified) }
    guard data.count <= maxHealthBytes else { return ("tooLarge", found.modified) }
    if (try? Data(contentsOf: outDir.appendingPathComponent("health-icloud.txt"))) != data {
        do { try write("health-icloud.txt", data) } catch { return ("unwritable", found.modified) }
    }
    return ("ok", found.modified)
}

// MARK: 屏幕使用时间：读 knowledgeC.db 里的 /app/usage（哪个 app 在前台、从几点到几点）
// 2026-11-03 在这台 macOS 26 上实测：ScreenTimeAgent 的数据库被系统整个拦住，连「完全磁盘访问」也进不去，只能读这个。
// · 这台 Mac 自己的记录当作 mac；别的设备同步来的行按 ZSYNCPEER 的型号分成 iphone、ipad、other。
// · 同一时刻开着几个 app 的重叠部分只算一次（算先开始的那个）；有「屏幕亮着」的记录（/display/isBacklit）就把用时裁到亮屏的时间里。
// · 一天按北京时间切；只写每天、每类设备、每个分类的秒数和凌晨 0–5 点的秒数，不写 app 名字，也不写什么时候用了什么。
// · 读到的行数、天数这类只含条数的诊断写进 status.json，方便判断数据靠不靠谱。
let screenCategories = ["社交", "娱乐", "效率与财务", "创意", "信息与阅读", "教育", "游戏", "健康与健身", "购物与美食", "旅游", "实用工具", "其他"]
let deviceClasses = ["mac", "iphone", "ipad", "other"]
let knowledgeCPath = home.appendingPathComponent("Library/Application Support/Knowledge/knowledgeC.db").path
let biomeSyncPath = home.appendingPathComponent("Library/Biome/sync/sync.db").path
let ignoredBundles: Set<String> = ["com.apple.loginwindow", "com.apple.ScreenSaver.Engine"]
let screenDays = 15 // 今天和前 14 天

// 系统把 App Store 的分类写在 Info.plist 的 LSApplicationCategoryType 里
let storeCategory: [String: String] = [
    "public.app-category.social-networking": "社交",
    "public.app-category.entertainment": "娱乐", "public.app-category.music": "娱乐", "public.app-category.video": "娱乐", "public.app-category.sports": "娱乐",
    "public.app-category.productivity": "效率与财务", "public.app-category.business": "效率与财务", "public.app-category.finance": "效率与财务",
    "public.app-category.developer-tools": "效率与财务",
    "public.app-category.graphics-design": "创意", "public.app-category.photography": "创意",
    "public.app-category.news": "信息与阅读", "public.app-category.reference": "信息与阅读", "public.app-category.weather": "信息与阅读",
    "public.app-category.education": "教育",
    "public.app-category.games": "游戏",
    "public.app-category.healthcare-fitness": "健康与健身", "public.app-category.medical": "健康与健身",
    "public.app-category.travel": "旅游",
    "public.app-category.utilities": "实用工具",
]
// 常见的 app 先按这张表分（Mac 和 iPhone 的都有）；表里没有的再看系统里装的 app 自己写的分类，还是不知道就是「其他」
let knownCategory: [String: String] = [
    "com.tencent.xinWeChat": "社交", "com.tencent.xin": "社交", "com.tencent.qq": "社交", "com.tencent.mqq": "社交",
    "com.apple.MobileSMS": "社交", "com.apple.FaceTime": "社交", "com.xingin.discover": "社交", "com.sina.weibo": "社交",
    "org.telegram.desktop": "社交", "ru.keepcoder.Telegram": "社交", "com.hnc.Discord": "社交",
    "com.ss.iphone.ugc.Aweme": "娱乐", "com.zhiliaoapp.musically": "娱乐", "tv.danmaku.bilianime": "娱乐", "com.netease.cloudmusic": "娱乐",
    "com.apple.Music": "娱乐", "com.apple.TV": "娱乐", "com.apple.podcasts": "娱乐", "com.apple.Music.iOS": "娱乐",
    "com.apple.Safari": "信息与阅读", "com.apple.mobilesafari": "信息与阅读", "com.google.Chrome": "信息与阅读", "org.mozilla.firefox": "信息与阅读",
    "com.microsoft.edgemac": "信息与阅读", "company.thebrowser.Browser": "信息与阅读", "com.zhihu.ios": "信息与阅读",
    "com.apple.mail": "效率与财务", "com.apple.mobilemail": "效率与财务", "com.apple.iCal": "效率与财务", "com.apple.mobilecal": "效率与财务",
    "com.apple.Notes": "效率与财务", "com.apple.mobilenotes": "效率与财务", "com.apple.reminders": "效率与财务", "com.apple.Preview": "效率与财务",
    "com.apple.Terminal": "效率与财务", "com.apple.dt.Xcode": "效率与财务", "md.obsidian": "效率与财务", "com.microsoft.VSCode": "效率与财务",
    "com.anthropic.claudefordesktop": "效率与财务", "com.openai.chat": "效率与财务", "us.zoom.xos": "效率与财务", "com.tencent.meeting": "效率与财务",
    "com.alibaba.DingTalkMac": "效率与财务", "com.electron.lark": "效率与财务", "com.bytedance.macos.feishu": "效率与财务",
    "com.tinyspeck.slackmacgap": "效率与财务", "com.tencent.WeWorkMac": "效率与财务",
    "com.apple.finder": "实用工具", "com.apple.systempreferences": "实用工具", "com.apple.ActivityMonitor": "实用工具", "com.apple.Photos": "创意",
]
var categoryCache: [String: String] = [:]
func categoryOf(_ bundle: String) -> String {
    if let c = categoryCache[bundle] { return c }
    var result = knownCategory[bundle] ?? "其他"
    if result == "其他", bundle.hasPrefix("com.microsoft.") || bundle.hasPrefix("com.jetbrains.") || bundle.hasPrefix("com.apple.dt.") { result = "效率与财务" }
    if result == "其他", let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundle),
       let type = Bundle(url: url)?.object(forInfoDictionaryKey: "LSApplicationCategoryType") as? String {
        result = storeCategory[type] ?? (type.hasSuffix("-games") ? "游戏" : "其他")
    }
    categoryCache[bundle] = result
    return result
}

struct Use { let bundle: String; let start: Double; let end: Double; let cls: String } // 秒，从 2001-01-01 起算（Core Data 的算法）
struct Seg { let bundle: String; let start: Double; let end: Double }
struct DayAcc { var seconds = 0.0; var night = 0.0; var categories: [String: Double] = [:] }

let bjOffset = 8.0 * 3600
func dayIndex(_ t: Double) -> Int { Int(floor((t + bjOffset) / 86400)) }
func dayStartRef(_ idx: Int) -> Double { Double(idx) * 86400 - bjOffset }
func dayKeyOf(_ idx: Int) -> String { dayKey(Date(timeIntervalSinceReferenceDate: dayStartRef(idx) + 43200)) }

// 按开始时间排好，后一个和前面重叠的部分去掉，这样同一时刻只算一个 app，总和就是「有 app 在用的时间」
func partition(_ rows: [Use]) -> [Seg] {
    var out: [Seg] = []
    var cursor = -Double.infinity
    for r in rows.sorted(by: { $0.start < $1.start }) {
        let s = max(r.start, cursor)
        if r.end > s { out.append(Seg(bundle: r.bundle, start: s, end: r.end)); cursor = r.end }
    }
    return out
}
func mergeSpans(_ spans: [(Double, Double)]) -> [(Double, Double)] {
    var out: [(Double, Double)] = []
    for s in spans.filter({ $0.1 > $0.0 }).sorted(by: { $0.0 < $1.0 }) {
        if let last = out.last, s.0 <= last.1 { out[out.count - 1].1 = max(last.1, s.1) } else { out.append(s) }
    }
    return out
}
func clip(_ segs: [Seg], to lit: [(Double, Double)]) -> [Seg] {
    var out: [Seg] = []
    for s in segs {
        for (a, b) in lit where b > s.start && a < s.end {
            let lo = max(a, s.start), hi = min(b, s.end)
            if hi > lo { out.append(Seg(bundle: s.bundle, start: lo, end: hi)) }
        }
    }
    return out
}

// uses 里是窗口内的记录；lit 是亮屏的时间段（空的就不裁）。返回写进 screentime.json 的 days 和 classes，再加几个只含条数的诊断
func aggregate(_ uses: [Use], lit: [(Double, Double)], now: Date, category: (String) -> String) -> (days: [[String: Any]], classes: [String], diag: [String: Any]) {
    let nowRef = now.timeIntervalSinceReferenceDate
    let todayIdx = dayIndex(nowRef), firstIdx = todayIdx - (screenDays - 1)
    let winStart = dayStartRef(firstIdx)
    let litMerged = mergeSpans(lit)
    var acc: [Int: [String: DayAcc]] = [:]
    var rawSeconds = 0.0, keptSeconds = 0.0 // 这台 Mac 去重叠之后的秒数，和再裁到亮屏之后的秒数
    var rowsByClass: [String: Int] = [:]
    var otherApps = Set<String>(), allApps = Set<String>()
    for cls in deviceClasses {
        let rows = uses.compactMap { u -> Use? in
            guard u.cls == cls, !ignoredBundles.contains(u.bundle) else { return nil }
            let s = max(u.start, winStart), e = min(u.end, nowRef)
            return e > s ? Use(bundle: u.bundle, start: s, end: e, cls: cls) : nil
        }
        rowsByClass[cls] = rows.count
        var segs = partition(rows)
        // 亮屏的记录只对这台 Mac 自己有意义；裁掉多少只看 mac
        let rawSum = segs.reduce(0) { $0 + ($1.end - $1.start) }
        if cls == "mac", !litMerged.isEmpty { segs = clip(segs, to: litMerged) }
        if cls == "mac" { rawSeconds += rawSum; keptSeconds += segs.reduce(0) { $0 + ($1.end - $1.start) } }
        for seg in segs {
            let cat = category(seg.bundle)
            allApps.insert(seg.bundle)
            if cat == "其他" { otherApps.insert(seg.bundle) }
            var t = seg.start
            while t < seg.end {
                let idx = dayIndex(t), dayEnd = dayStartRef(idx + 1), ds = dayStartRef(idx)
                let e = min(seg.end, dayEnd)
                var a = acc[idx]?[cls] ?? DayAcc()
                a.seconds += e - t
                a.night += max(0, min(e, ds + 5 * 3600) - max(t, ds))
                a.categories[cat, default: 0] += e - t
                acc[idx, default: [:]][cls] = a
                t = e
            }
        }
    }
    var days: [[String: Any]] = []
    var seen = Set<String>()
    var otherSeconds = 0, allSeconds = 0
    for idx in firstIdx...todayIdx {
        var devices: [String: Any] = [:]
        for cls in deviceClasses {
            guard let a = acc[idx]?[cls] else { continue }
            var cats: [String: Int] = [:]
            for (k, v) in a.categories where v >= 0.5 { cats[k] = Int(v.rounded()) }
            let seconds = min(cats.values.reduce(0, +), 86400)
            guard seconds > 0 else { continue }
            devices[cls] = ["seconds": seconds, "night": min(Int(a.night.rounded()), seconds, 18000), "categories": cats] as [String: Any]
            seen.insert(cls)
            allSeconds += seconds
            otherSeconds += cats["其他"] ?? 0
        }
        if !devices.isEmpty { days.append(["date": dayKeyOf(idx), "devices": devices]) }
    }
    let diag: [String: Any] = [
        "rows": rowsByClass.filter { $0.value > 0 },
        "daysWithData": days.count,
        "litSpans": litMerged.count,
        "clipRatio": rawSeconds > 0 ? (keptSeconds / rawSeconds * 100).rounded() / 100 : NSNull(),
        "otherShare": allSeconds > 0 ? (Double(otherSeconds) / Double(allSeconds) * 100).rounded() / 100 : NSNull(),
        "apps": allApps.count, "appsInOther": otherApps.count,
    ]
    return (days, deviceClasses.filter { seen.contains($0) }, diag)
}

func deviceClass(deviceID: String?, model: String?, local: Set<String>) -> String {
    guard let d = deviceID?.lowercased(), !d.isEmpty, !local.contains(d) else { return "mac" }
    let m = (model ?? "").lowercased()
    if m.hasPrefix("iphone") { return "iphone" }
    if m.hasPrefix("ipad") { return "ipad" }
    return "other"
}

func sqliteRows(_ db: OpaquePointer, _ sql: String, bind: [Double] = []) -> [[String?]]? {
    var stmt: OpaquePointer?
    guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { return nil }
    defer { sqlite3_finalize(stmt) }
    for (i, v) in bind.enumerated() { sqlite3_bind_double(stmt, Int32(i + 1), v) }
    var out: [[String?]] = []
    while true {
        let rc = sqlite3_step(stmt)
        if rc == SQLITE_DONE { return out }
        guard rc == SQLITE_ROW else { return nil }
        out.append((0..<sqlite3_column_count(stmt)).map { i in sqlite3_column_text(stmt, i).map { String(cString: $0) } })
    }
}

// 这台 Mac 自己在同步表里的设备标识，knowledgeC 的行如果用这些标识就也算「mac」
func localDeviceIDs() -> Set<String> {
    var db: OpaquePointer?
    let encoded = biomeSyncPath.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? biomeSyncPath
    guard sqlite3_open_v2("file:\(encoded)?mode=ro&immutable=1", &db, SQLITE_OPEN_READONLY | SQLITE_OPEN_URI, nil) == SQLITE_OK, let db else { sqlite3_close(db); return [] }
    defer { sqlite3_close(db) }
    let rows = sqliteRows(db, "SELECT device_identifier, ids_device_identifier FROM DevicePeer WHERE me = 1") ?? []
    return Set(rows.flatMap { $0.compactMap { $0?.lowercased() } }.filter { !$0.isEmpty })
}

// 在一个已经打开的 knowledgeC 库上读：返回 nil 表示表或列不对
func readScreenTime(_ db: OpaquePointer, now: Date, local: Set<String>) -> (uses: [Use], lit: [(Double, Double)], litRows: Int, latestEndAgeMinutes: Int?)? {
    let nowRef = now.timeIntervalSinceReferenceDate
    let from = dayStartRef(dayIndex(nowRef) - (screenDays - 1)), to = nowRef + 3600
    guard let rows = sqliteRows(db, """
        SELECT o.ZVALUESTRING, o.ZSTARTDATE, o.ZENDDATE, s.ZDEVICEID,
               (SELECT p.ZMODEL FROM ZSYNCPEER p WHERE p.ZDEVICEID = s.ZDEVICEID LIMIT 1)
        FROM ZOBJECT o LEFT JOIN ZSOURCE s ON s.Z_PK = o.ZSOURCE
        WHERE o.ZSTREAMNAME = '/app/usage' AND o.ZVALUESTRING IS NOT NULL
          AND o.ZENDDATE > ?1 AND o.ZSTARTDATE < ?2 AND o.ZENDDATE > o.ZSTARTDATE
        """, bind: [from, to]) else { return nil }
    let uses = rows.compactMap { r -> Use? in
        guard r.count == 5, let bundle = r[0], let s = r[1].flatMap(Double.init), let e = r[2].flatMap(Double.init) else { return nil }
        return Use(bundle: bundle, start: s, end: e, cls: deviceClass(deviceID: r[3], model: r[4], local: local))
    }
    // 亮屏的时间段：ZVALUEINTEGER 是 1 的那些；还没结束的那一段（结束时间不晚于开始）按「一直亮到现在」算，但只认最近 12 小时内开始的
    let litRows = sqliteRows(db, "SELECT ZSTARTDATE, ZENDDATE FROM ZOBJECT WHERE ZSTREAMNAME = '/display/isBacklit' AND ZVALUEINTEGER = 1 AND ZENDDATE > ?1 AND ZSTARTDATE < ?2", bind: [from, to]) ?? []
    let lit = litRows.compactMap { r -> (Double, Double)? in
        guard r.count == 2, let s = r[0].flatMap(Double.init), let e = r[1].flatMap(Double.init) else { return nil }
        if e > s { return (s, e) }
        return s > nowRef - 12 * 3600 ? (s, nowRef) : nil
    }
    let latest = uses.map(\.end).max().map { max(0, Int((nowRef - $0) / 60)) }
    return (uses, lit, litRows.count, latest)
}

func emptyScreenTime(_ status: String, now: Date) -> [String: Any] {
    ["version": 1, "generatedAt": iso(now), "status": status, "source": "knowledgeC", "classes": [String](), "days": [[String: Any]]()]
}

// 第一个返回值写进 screentime.json，第二个是写进 status.json 的诊断
func collectScreenTime(now: Date) -> (file: [String: Any], diag: [String: Any]) {
    guard FileManager.default.fileExists(atPath: knowledgeCPath) else { return (emptyScreenTime("missing", now: now), ["status": "missing"]) }
    func open(_ uri: String) -> OpaquePointer? {
        var db: OpaquePointer?
        guard sqlite3_open_v2(uri, &db, SQLITE_OPEN_READONLY | SQLITE_OPEN_URI, nil) == SQLITE_OK, let db else { sqlite3_close(db); return nil }
        sqlite3_busy_timeout(db, 2000)
        // 真的读一下：没权限、或者只读连接起不了 WAL 的共享文件，都在这里露出来
        guard sqliteRows(db, "SELECT 1 FROM sqlite_master LIMIT 1") != nil else { sqlite3_close(db); return nil }
        return db
    }
    let encoded = knowledgeCPath.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? knowledgeCPath
    // 先正常只读打开（能读到还没合并进主文件的最新记录）；不行再退一步，只读主文件
    guard let db = open("file:\(encoded)?mode=ro") ?? open("file:\(encoded)?mode=ro&immutable=1") else {
        return (emptyScreenTime("denied", now: now), ["status": "denied"])
    }
    defer { sqlite3_close(db) }
    guard let r = readScreenTime(db, now: now, local: localDeviceIDs()) else { return (emptyScreenTime("badSchema", now: now), ["status": "badSchema"]) }
    let a = aggregate(r.uses, lit: r.lit, now: now, category: categoryOf)
    var diag = a.diag
    diag["status"] = "ok"
    diag["litRows"] = r.litRows
    diag["latestEndAgeMinutes"] = r.latestEndAgeMinutes ?? NSNull()
    let file: [String: Any] = ["version": 1, "generatedAt": iso(now), "status": "ok", "source": "knowledgeC", "classes": a.classes, "days": a.days]
    return (file, diag)
}

// MARK: 屏幕使用时间的数据库「形状」：只看结构和行数，不读具体数值
func sqliteShape(_ path: String) -> [String: Any] {
    guard FileManager.default.fileExists(atPath: path) else { return ["exists": false] }
    var db: OpaquePointer?
    let encoded = path.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? path
    guard sqlite3_open_v2("file:\(encoded)?mode=ro&immutable=1", &db, SQLITE_OPEN_READONLY | SQLITE_OPEN_URI, nil) == SQLITE_OK, let db else {
        sqlite3_close(db)
        return ["exists": true, "open": false]
    }
    defer { sqlite3_close(db) }
    func rows(_ sql: String) -> [[String?]] {
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else { return [] }
        defer { sqlite3_finalize(stmt) }
        var out: [[String?]] = []
        while sqlite3_step(stmt) == SQLITE_ROW {
            out.append((0..<sqlite3_column_count(stmt)).map { i in sqlite3_column_text(stmt, i).map { String(cString: $0) } })
        }
        return out
    }
    let quote = { (s: String) in "\"\(s.replacingOccurrences(of: "\"", with: "\"\""))\"" }
    let names = rows("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").compactMap { $0.first ?? nil }
    var tables: [[String: Any]] = []
    for t in names {
        let cols = rows("PRAGMA table_info(\(quote(t)))").map { (name: $0[1] ?? "", type: $0[2] ?? "") }
        var item: [String: Any] = [
            "name": t,
            "rows": Int(rows("SELECT COUNT(*) FROM \(quote(t))").first?.first.flatMap { $0 } ?? "") ?? -1,
            "columns": cols.map { "\($0.name) \($0.type)" },
        ]
        // 名字以 DATE 结尾的数字列：只记最早和最晚（Core Data 从 2001-01-01 起算的秒），看数据覆盖多久
        var ranges: [String: [String]] = [:]
        for c in cols where c.name.uppercased().hasSuffix("DATE") {
            let q = quote(c.name)
            if let r = rows("SELECT MIN(\(q)), MAX(\(q)) FROM \(quote(t)) WHERE typeof(\(q)) IN ('integer', 'real')").first,
               let lo = r[0].flatMap(Double.init), let hi = r[1].flatMap(Double.init) {
                ranges[c.name] = [iso(Date(timeIntervalSinceReferenceDate: lo)), iso(Date(timeIntervalSinceReferenceDate: hi))]
            }
        }
        if !ranges.isEmpty { item["dateRanges"] = ranges }
        tables.append(item)
    }
    var out: [String: Any] = ["exists": true, "open": true, "tables": tables]
    if names.contains("ZOBJECT") {
        out["streams"] = rows("SELECT ZSTREAMNAME, COUNT(*) FROM ZOBJECT GROUP BY ZSTREAMNAME ORDER BY ZSTREAMNAME").map { "\($0[0] ?? "-") \($0[1] ?? "0")" }
    }
    return out
}

// 一个文件夹：文件名（系统数据库的名字）、大小；子文件夹只数个数，不列名字
func dirShape(_ path: String, listNames: Bool) -> [String: Any] {
    let fm = FileManager.default
    var isDir: ObjCBool = false
    guard fm.fileExists(atPath: path, isDirectory: &isDir), isDir.boolValue else { return ["exists": false] }
    guard let items = try? fm.contentsOfDirectory(atPath: path) else { return ["exists": true, "listable": false] }
    var files: [String] = [], dirs = 0, bytes = 0
    for name in items.sorted() {
        let p = (path as NSString).appendingPathComponent(name)
        var sub: ObjCBool = false
        fm.fileExists(atPath: p, isDirectory: &sub)
        if sub.boolValue { dirs += 1; continue }
        let size = ((try? fm.attributesOfItem(atPath: p))?[.size] as? Int) ?? 0
        bytes += size
        if listNames { files.append("\(name) \(size)") }
    }
    var out: [String: Any] = ["exists": true, "listable": true, "fileCount": items.count - dirs, "dirCount": dirs, "bytes": bytes]
    if listNames { out["files"] = files }
    return out
}

func darwinUserDir() -> String {
    var buf = [CChar](repeating: 0, count: Int(PATH_MAX))
    return confstr(_CS_DARWIN_USER_DIR, &buf, buf.count) > 0 ? String(cString: buf) : ""
}

func probeShape(now: Date) -> [String: Any] {
    let lib = home.appendingPathComponent("Library").path
    let store = (darwinUserDir() as NSString).appendingPathComponent("com.apple.ScreenTimeAgent/Store")
    var dbs: [String: Any] = [:]
    for name in (try? FileManager.default.contentsOfDirectory(atPath: store)) ?? [] where name.hasSuffix(".sqlite") {
        dbs[name] = sqliteShape((store as NSString).appendingPathComponent(name))
    }
    let biome = "\(lib)/Biome/streams/restricted"
    let streams = ((try? FileManager.default.contentsOfDirectory(atPath: biome)) ?? []).sorted()
    var inFocus: [String: Any] = ["local": dirShape("\(biome)/App.InFocus/local", listNames: false)]
    let remote = "\(biome)/App.InFocus/remote"
    var remoteDevices: [[String: Any]] = []
    for d in ((try? FileManager.default.contentsOfDirectory(atPath: remote)) ?? []).sorted() {
        remoteDevices.append(dirShape("\(remote)/\(d)", listNames: false))
    }
    inFocus["remote"] = ["exists": FileManager.default.fileExists(atPath: remote), "devices": remoteDevices]
    return [
        "version": 1,
        "generatedAt": iso(now),
        "screenTimeStore": dirShape(store, listNames: true),
        "screenTimeDatabases": dbs,
        "knowledgeC": sqliteShape("\(lib)/Application Support/Knowledge/knowledgeC.db"),
        "biomeRestrictedStreams": streams,
        "biomeAppInFocus": inFocus,
        "biomeSync": sqliteShape("\(lib)/Biome/sync/sync.db"),
    ]
}

// MARK: 自检：只测纯计算，不碰数据
func selfTest() -> Bool {
    var ok = true
    func check(_ cond: Bool, _ what: String) {
        if !cond { ok = false; print("FAIL \(what)") }
    }
    let t = { (s: String) in isoFormatter.date(from: s)! }
    check(iso(Date(timeIntervalSince1970: 0)) == "1970-01-01T00:00:00.000Z", "iso")
    check(dayKey(t("2026-11-02T16:30:00.000Z")) == "2026-11-03", "北京时间过了午夜算第二天")
    let days = window(now: t("2026-11-02T03:30:00.000Z"))
    check(days.count == 14 && days[0].key == "2026-10-26" && days[7].key == "2026-11-02" && days[13].key == "2026-11-08", "14 天窗口")
    check(days[7].start == t("2026-11-01T16:00:00.000Z"), "今天从北京时间 0 点起")
    let night = Ev(title: "夜班", allDay: false, start: t("2026-11-02T14:00:00.000Z"), end: t("2026-11-03T00:00:00.000Z"), startDay: "", endDay: "", color: nil)
    let exam = Ev(title: "考试周", allDay: true, start: t("2026-11-02T06:00:00.000Z"), end: t("2026-11-05T06:00:00.000Z"), startDay: "2026-11-02", endDay: "2026-11-04", color: nil)
    let counts = dayCounts([night, exam], days)
    check(counts[7]["timed"] as? Int == 1 && counts[7]["minutes"] as? Int == 120 && counts[7]["allDay"] as? Int == 1, "跨午夜的日程：当天 120 分钟")
    check(counts[8]["timed"] as? Int == 1 && counts[8]["minutes"] as? Int == 480 && counts[8]["allDay"] as? Int == 1, "跨午夜的日程：第二天 480 分钟")
    check(counts[9]["allDay"] as? Int == 1 && counts[10]["allDay"] as? Int == 0, "全天日程算到最后一天为止")
    check(eventJSON(exam).keys.sorted() == ["allDay", "endDay", "startDay", "title"], "全天日程不带时刻")
    check(due(DateComponents(year: 2026, month: 11, day: 2)).day == "2026-11-02", "只写日期的提醒")
    check(due(DateComponents(year: 2026, month: 11, day: 2, hour: 20, minute: 0)).date == t("2026-11-02T12:00:00.000Z"), "没写时区的提醒按北京时间")
    var chicago = DateComponents(year: 2026, month: 11, day: 2, hour: 20, minute: 0)
    chicago.timeZone = TimeZone(identifier: "America/Chicago")
    check(due(chicago).date == t("2026-11-03T02:00:00.000Z"), "写了时区的提醒按它自己的时区")
    check(hex(NSColor(srgbRed: 1, green: 149 / 255, blue: 0, alpha: 1)) == "#FF9500", "颜色")
    selfTestScreenTime(check, t)
    return ok
}

func selfTestScreenTime(_ check: (Bool, String) -> Void, _ t: @escaping (String) -> Date) {
    let ref = { (s: String) in t(s).timeIntervalSinceReferenceDate }
    let use = { (b: String, s: String, e: String, c: String) in Use(bundle: b, start: ref(s), end: ref(e), cls: c) }
    // 分类
    check(categoryOf("com.tencent.xinWeChat") == "社交" && categoryOf("com.microsoft.Word") == "效率与财务" && categoryOf("no.such.app.x") == "其他", "分类")
    check(knownCategory.values.allSatisfy { screenCategories.contains($0) } && storeCategory.values.allSatisfy { screenCategories.contains($0) }, "分类名都在固定的 12 个里")
    // 北京时间每天从 UTC 16:00 起
    let d = dayIndex(ref("2026-11-02T00:00:00.000Z"))
    check(dayIndex(ref("2026-11-02T15:59:59.000Z")) == d && dayIndex(ref("2026-11-02T16:00:00.000Z")) == d + 1 && dayKeyOf(d) == "2026-11-02", "北京时间分天")
    // 重叠只算一次（算先开始的）
    let segs = partition([use("B", "2026-11-02T03:00:00.000Z", "2026-11-02T05:00:00.000Z", "mac"), use("A", "2026-11-02T02:00:00.000Z", "2026-11-02T04:00:00.000Z", "mac"),
                          use("C", "2026-11-02T02:30:00.000Z", "2026-11-02T03:30:00.000Z", "mac")])
    check(segs.map(\.bundle) == ["A", "B"] && segs[1].start == ref("2026-11-02T04:00:00.000Z") && segs[1].end == ref("2026-11-02T05:00:00.000Z"), "重叠部分只算一次，完全被盖住的不算")
    check(mergeSpans([(5, 9), (1, 3), (2, 4), (9, 10)]).map { [$0.0, $0.1] } == [[1, 4], [5, 10]], "合并亮屏时间段")
    // 汇总：现在是北京时间 11-02 18:00
    let now = t("2026-11-02T10:00:00.000Z")
    let uses = [
        use("com.tencent.xinWeChat", "2026-11-02T02:00:00.000Z", "2026-11-02T04:00:00.000Z", "mac"),     // 北京 10:00–12:00
        use("com.microsoft.Word", "2026-11-02T03:00:00.000Z", "2026-11-02T05:00:00.000Z", "mac"),        // 和上面重叠 1 小时；12:00–13:00 算 Word，亮屏只到 12:30
        use("no.such.app.x", "2026-11-01T15:00:00.000Z", "2026-11-01T18:00:00.000Z", "mac"),             // 北京 11-01 23:00 到 11-02 02:00，跨午夜
        use("com.ss.iphone.ugc.Aweme", "2026-11-02T09:00:00.000Z", "2026-11-02T09:30:00.000Z", "iphone"), // 手机 17:00–17:30
        use("com.tencent.xinWeChat", "2026-11-02T08:00:00.000Z", "2026-11-02T20:00:00.000Z", "mac"),     // 结束时间在「现在」之后：只算到现在
        use("com.apple.loginwindow", "2026-11-02T06:00:00.000Z", "2026-11-02T07:00:00.000Z", "mac"),      // 锁屏界面不算
    ]
    let lit = [(ref("2026-11-02T02:00:00.000Z"), ref("2026-11-02T04:30:00.000Z")), (ref("2026-11-01T15:00:00.000Z"), ref("2026-11-01T18:00:00.000Z")), (ref("2026-11-02T08:00:00.000Z"), ref("2026-11-02T10:00:00.000Z"))]
    let a = aggregate(uses, lit: lit, now: now, category: categoryOf)
    check(a.classes == ["mac", "iphone"], "有记录的设备类别")
    check(a.days.map { $0["date"] as? String ?? "" } == ["2026-11-01", "2026-11-02"], "只写有记录的那些天")
    let mac = { (i: Int) in (a.days[i]["devices"] as? [String: Any])?["mac"] as? [String: Any] }
    check(mac(0)?["seconds"] as? Int == 3600 && mac(0)?["night"] as? Int == 0, "跨午夜：11-01 只有 23:00–24:00，不算凌晨")
    // 11-02：微信 2 小时 + Word 裁到亮屏后 30 分钟 + 跨午夜那 2 小时（00:00–02:00，全在凌晨）+ 微信 16:00–18:00（到现在为止）2 小时
    check(mac(1)?["seconds"] as? Int == 7200 + 1800 + 7200 + 7200 && mac(1)?["night"] as? Int == 7200, "11-02 的总秒数和凌晨秒数")
    check((mac(1)?["categories"] as? [String: Int]) == ["社交": 14400, "效率与财务": 1800, "其他": 7200], "11-02 的分类")
    check(((a.days[1]["devices"] as? [String: Any])?["iphone"] as? [String: Any])?["seconds"] as? Int == 1800, "手机单独记")
    check(a.diag["clipRatio"] as? Double == 0.94 && a.diag["litSpans"] as? Int == 3, "亮屏裁掉了多少（8 小时裁成 7.5 小时）")
    check(a.diag["otherShare"] as? Double == 0.38 && a.diag["appsInOther"] as? Int == 1, "落在「其他」里的占比（28800 秒里有 10800 秒）")
    // 没有亮屏记录就不裁
    let noLit = aggregate([use("com.microsoft.Word", "2026-11-02T03:00:00.000Z", "2026-11-02T05:00:00.000Z", "mac")], lit: [], now: now, category: categoryOf)
    check(((noLit.days[0]["devices"] as? [String: Any])?["mac"] as? [String: Any])?["seconds"] as? Int == 7200, "没有亮屏记录就不裁")
    // 窗口之外（15 天以前）的不要；还没开始的（在现在之后）不要
    let old = aggregate([use("A", "2026-10-01T02:00:00.000Z", "2026-10-01T03:00:00.000Z", "mac"), use("B", "2026-11-02T11:00:00.000Z", "2026-11-02T12:00:00.000Z", "mac")], lit: [], now: now, category: categoryOf)
    check(old.days.isEmpty && old.classes.isEmpty, "窗口外和未来的不算")

    // 设备类别：这台 Mac 自己的标识、手机、平板、别的 Mac
    check(deviceClass(deviceID: nil, model: nil, local: []) == "mac" && deviceClass(deviceID: "ME-1", model: nil, local: ["me-1"]) == "mac", "本机")
    check(deviceClass(deviceID: "P", model: "iPhone16,1", local: []) == "iphone" && deviceClass(deviceID: "P", model: "iPad13,4", local: []) == "ipad"
          && deviceClass(deviceID: "P", model: "Mac14,2", local: []) == "other" && deviceClass(deviceID: "P", model: nil, local: []) == "other", "别的设备")

    // 在一个照 knowledgeC 的表结构建的内存库上读
    var mem: OpaquePointer?
    guard sqlite3_open(":memory:", &mem) == SQLITE_OK, let mem else { return check(false, "内存库打不开") }
    defer { sqlite3_close(mem) }
    let r = { (s: String) in ref(s) }
    let sql = """
    CREATE TABLE ZSYNCPEER (Z_PK INTEGER PRIMARY KEY, ZDEVICEID VARCHAR, ZMODEL VARCHAR);
    CREATE TABLE ZSOURCE (Z_PK INTEGER PRIMARY KEY, ZDEVICEID VARCHAR);
    CREATE TABLE ZOBJECT (Z_PK INTEGER PRIMARY KEY, ZSOURCE INTEGER, ZSTREAMNAME VARCHAR, ZVALUESTRING VARCHAR, ZVALUEINTEGER INTEGER, ZSTARTDATE REAL, ZENDDATE REAL);
    INSERT INTO ZSYNCPEER (ZDEVICEID, ZMODEL) VALUES ('PHONE-1', 'iPhone16,1'), ('PHONE-1', 'iPhone16,1'), ('MAC-2', 'Mac14,2');
    INSERT INTO ZSOURCE (Z_PK, ZDEVICEID) VALUES (1, NULL), (2, 'PHONE-1'), (3, 'MAC-2'), (4, 'ME-1');
    INSERT INTO ZOBJECT (ZSOURCE, ZSTREAMNAME, ZVALUESTRING, ZVALUEINTEGER, ZSTARTDATE, ZENDDATE) VALUES
      (1, '/app/usage', 'com.tencent.xinWeChat', NULL, \(r("2026-11-02T02:00:00.000Z")), \(r("2026-11-02T04:00:00.000Z"))),
      (2, '/app/usage', 'com.ss.iphone.ugc.Aweme', NULL, \(r("2026-11-02T09:00:00.000Z")), \(r("2026-11-02T09:30:00.000Z"))),
      (3, '/app/usage', 'com.apple.Safari', NULL, \(r("2026-11-02T06:00:00.000Z")), \(r("2026-11-02T06:10:00.000Z"))),
      (4, '/app/usage', 'com.microsoft.Word', NULL, \(r("2026-11-02T05:00:00.000Z")), \(r("2026-11-02T05:30:00.000Z"))),
      (1, '/app/usage', 'com.old.app', NULL, \(r("2026-10-01T02:00:00.000Z")), \(r("2026-10-01T03:00:00.000Z"))),
      (1, '/app/usage', 'com.zero.length', NULL, \(r("2026-11-02T07:00:00.000Z")), \(r("2026-11-02T07:00:00.000Z"))),
      (1, '/app/inFocus', 'com.other.stream', NULL, \(r("2026-11-02T02:00:00.000Z")), \(r("2026-11-02T04:00:00.000Z"))),
      (1, '/display/isBacklit', NULL, 1, \(r("2026-11-02T02:00:00.000Z")), \(r("2026-11-02T06:00:00.000Z"))),
      (1, '/display/isBacklit', NULL, 0, \(r("2026-11-02T06:00:00.000Z")), \(r("2026-11-02T08:00:00.000Z"))),
      (1, '/display/isBacklit', NULL, 1, \(r("2026-11-02T09:00:00.000Z")), \(r("2026-11-02T09:00:00.000Z")));
    """
    guard sqlite3_exec(mem, sql, nil, nil, nil) == SQLITE_OK else { return check(false, "内存库建不起来") }
    guard let read = readScreenTime(mem, now: now, local: ["me-1"]) else { return check(false, "读内存库") }
    check(read.uses.count == 4, "读到 4 条 /app/usage（窗口外的、零长度的、别的流的都不要，同步表里重复的型号不会让行翻倍）")
    check(Dictionary(grouping: read.uses, by: \.cls).mapValues(\.count) == ["mac": 2, "iphone": 1, "other": 1], "按设备分类")
    check(read.lit.count == 2 && read.litRows == 2, "亮屏：只认值是 1 的；没结束的那段算到现在")
    check(read.lit.contains { $0.0 == ref("2026-11-02T09:00:00.000Z") && $0.1 == now.timeIntervalSinceReferenceDate }, "没结束的亮屏算到现在")
    check(read.latestEndAgeMinutes == 30, "最近一条记录距现在 30 分钟")
    // 表不对就读不了
    var bare: OpaquePointer?
    if sqlite3_open(":memory:", &bare) == SQLITE_OK, let bare { check(readScreenTime(bare, now: now, local: []) == nil, "表不对返回 nil"); sqlite3_close(bare) }
}

@main
struct AppleData {
    @MainActor static func main() {
        let args = CommandLine.arguments
        if args.contains("--selftest") {
            let ok = selfTest()
            print(ok ? "selftest ok" : "selftest failed")
            exit(ok ? 0 : 1)
        }
        // 弹权限框要有一个 app 在跑；它不在程序坞出现
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        Task { @MainActor in
            let now = Date()
            // 等用户点权限框或者哪里卡住了：150 秒后自己退出，免得一直占着
            Task { try? await Task.sleep(nanoseconds: 150_000_000_000); exit(0) }
            if args.contains("--probe") {
                try? write("probe.json", json(probeShape(now: now)))
            } else {
                // 先做不弹框的，再做可能停在权限框上的日历和提醒事项
                let screen = collectScreenTime(now: now)
                try? write("screentime.json", json(screen.file))
                let health = copyHealth()
                try? write("status.json", json([
                    "version": 1, "generatedAt": iso(now), "health": health.status,
                    "healthModifiedAt": health.modified.map(iso) ?? NSNull(), "screentime": screen.diag,
                ] as [String: Any]))
                try? write("calendar.json", json(await collectCalendar(now: now)))
            }
            exit(0)
        }
        app.run()
    }
}
