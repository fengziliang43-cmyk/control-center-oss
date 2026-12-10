// 中控台.app：把本机的中控台网页装进一个原生窗口，不再弹终端。
// · 打开：中控台服务没在跑，就在后台用 Node 启动它（输出写到 ~/Library/Logs/中控台/server.log）；
//   已经在跑（比如从终端启动的）就直接连上。
// · 关掉窗口：网页整个释放，不再每分钟刷新、不占 CPU；程序留在程序坞里，点图标重新打开。
// · 退出（⌘Q）：只停掉这个 app 自己启动的服务，别处启动的不管。
// 网页和服务都在工程里，改它们不用重新编译这个 app；工程位置由编译脚本写进 Info.plist 的 CCProjectRoot。
// · Apple 数据：窗口开着时每 10 分钟打开一次「中控台数据助手」，它读日历、提醒事项、屏幕使用时间，写好就退出。
//   系统权限只给它，这个 app 和它启动的服务都不要这些权限。关窗就不再叫它。
//   助手单独装在 ~/Library/Application Support/local.control-center/，不放进本 app 里面：
//   macOS 会把装在 app 里面的助手当成这个 app 来问权限（2026-11-03 实测），权限就又落回本体了。
// 自检：环境变量 CC_APP_CHECK=1 时自动走一遍「打开 → 关窗 → 像点程序坞一样重开 → 退出」，每步打印一行 CHECK；
// CC_APP_SHOT 给出网页截图的保存路径。
import AppKit
import CryptoKit
import ServiceManagement
import WebKit

let port = Int(ProcessInfo.processInfo.environment["CC_PORT"] ?? "") ?? 4800
let home = URL(string: "http://127.0.0.1:\(port)/")!

// 标题栏那一条：网页铺到了它下面，这里替网页接住拖动和双击（双击按系统设置缩放或最小化）
final class DragStrip: NSView {
    override var mouseDownCanMoveWindow: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) {
        guard event.clickCount == 2 else { window?.performDrag(with: event); return }
        switch UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") {
        case "Minimize": window?.performMiniaturize(nil)
        case "None": break
        default: window?.performZoom(nil)
        }
    }
}

@MainActor
final class App: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, NSMenuItemValidation {
    var window: NSWindow?
    var web: WKWebView?
    var strip: DragStrip?
    var server: Process? // 只有这个 app 自己启动的服务才记在这里
    var starting = false
    var retried = false
    var launchedAtLogin = false
    var pendingHash = ""
    let env = ProcessInfo.processInfo.environment
    let root = URL(fileURLWithPath: Bundle.main.object(forInfoDictionaryKey: "CCProjectRoot") as? String ?? "", isDirectory: true)
    let check = ProcessInfo.processInfo.environment["CC_APP_CHECK"] == "1"
    var checkStep = 0
    var portConflict = false
    var portConflictInfo = ""
    let helper = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Library/Application Support/local.control-center/中控台数据助手.app")
    var appleTimer: Timer?

    var localDirPath: String {
        if let custom = env["CC_LOCAL"], !custom.isEmpty {
            let expanded = (custom as NSString).expandingTildeInPath
            return URL(fileURLWithPath: expanded).standardizedFileURL.path
        }
        return root.standardizedFileURL.appendingPathComponent(".local").path
    }
    var instanceId: String {
        let raw = "\(root.standardizedFileURL.path)\0\(localDirPath)"
        let digest = SHA256.hash(data: Data(raw.utf8))
        return digest.map { String(format: "%02x", $0) }.joined().prefix(12).lowercased()
    }
    var logFile: URL {
        if let dir = env["CC_LOG_DIR"], !dir.isEmpty {
            return URL(fileURLWithPath: dir, isDirectory: true).appendingPathComponent("server.log")
        }
        return FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/中控台/server.log")
    }

    func applicationWillFinishLaunching(_ note: Notification) {
        let e = NSAppleEventManager.shared().currentAppleEvent
        launchedAtLogin = e?.eventID == kAEOpenApplication
            && e?.paramDescriptor(forKeyword: keyAEPropData)?.enumCodeValue == keyAELaunchedAsLogInItem
    }
    func applicationDidFinishLaunching(_ note: Notification) {
        buildMenu()
        say("login-item=\(SMAppService.mainApp.status.rawValue) at-login=\(launchedAtLogin)")
        // 开机时被系统打开：不弹窗口，只在后台把服务和引擎起来（和关窗休眠一样）；点程序坞图标才开窗口
        if launchedAtLogin && !check { start() } else { openWindow() }
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ app: NSApplication) -> Bool { false }
    func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool { true }
    func applicationShouldHandleReopen(_ app: NSApplication, hasVisibleWindows: Bool) -> Bool {
        openWindow()
        return true
    }
    func applicationWillTerminate(_ note: Notification) {
        let own = server?.isRunning == true
        let stopped = stopServer()
        say("quit own-server=\(own) stopped=\(stopped)")
    }

    // MARK: 窗口
    func openWindow(hash: String = "") {
        if let window {
            window.makeKeyAndOrderFront(nil)
            if !hash.isEmpty { go(hash) }
            return
        }
        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 820),
                         styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                         backing: .buffered, defer: false)
        w.title = "中控台"
        w.titleVisibility = .hidden
        w.titlebarAppearsTransparent = true
        w.isReleasedWhenClosed = false
        w.isRestorable = false
        w.minSize = NSSize(width: 390, height: 560)
        w.backgroundColor = NSColor(srgbRed: 0.81, green: 0.88, blue: 1, alpha: 1)
        w.delegate = self
        w.center()
        w.setFrameAutosaveName("中控台")

        let content = NSView()
        w.contentView = content
        let top = titlebarHeight(w)
        let cfg = WKWebViewConfiguration()
        cfg.applicationNameForUserAgent = "ControlCenterMac/1.0"
        // 告诉网页它在 app 里：顶栏让出红绿灯那一条
        cfg.userContentController.addUserScript(WKUserScript(
            source: "document.documentElement.dataset.shell='mac';document.documentElement.style.setProperty('--shell-top','\(Int(top))px');",
            injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let web = WKWebView(frame: content.bounds, configuration: cfg)
        web.autoresizingMask = [.width, .height]
        web.navigationDelegate = self
        web.uiDelegate = self
        content.addSubview(web)
        let strip = DragStrip(frame: NSRect(x: 0, y: content.bounds.height - top, width: content.bounds.width, height: top))
        strip.autoresizingMask = [.width, .minYMargin]
        content.addSubview(strip)

        window = w
        self.web = web
        self.strip = strip
        pendingHash = hash
        w.makeKeyAndOrderFront(nil)
        showStatus("正在打开中控台…")
        start()
        startAppleData()
    }

    func windowWillClose(_ note: Notification) {
        // 关窗即休眠：网页连同它的进程一起释放，不再刷新，也不再叫数据助手
        appleTimer?.invalidate()
        appleTimer = nil
        web?.navigationDelegate = nil
        web?.uiDelegate = nil
        web?.removeFromSuperview()
        web = nil
        strip = nil
        window = nil
        guard check else { return }
        Task {
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            say("closed window=\(window == nil) web=\(web == nil) own-server=\(server?.isRunning == true)")
            _ = applicationShouldHandleReopen(NSApp, hasVisibleWindows: false) // 像点程序坞图标一样
        }
    }
    func windowDidEnterFullScreen(_ note: Notification) { strip?.isHidden = true; applyShellTop() }
    func windowDidExitFullScreen(_ note: Notification) { strip?.isHidden = false; applyShellTop() }

    func titlebarHeight(_ w: NSWindow) -> CGFloat {
        w.styleMask.contains(.fullScreen) ? 0 : w.frame.height - w.contentLayoutRect.height
    }
    func applyShellTop() {
        guard let window, let web else { return }
        web.evaluateJavaScript("document.documentElement.style.setProperty('--shell-top','\(Int(titlebarHeight(window)))px')")
    }

    // MARK: 中控台服务
    func start() {
        guard !starting else { return }
        starting = true
        Task {
            defer { starting = false }
            if await isUp() { return loadHome() }
            if portConflict { return showStatus(portConflictInfo) }
            if server?.isRunning != true {
                guard let node = findNode() else {
                    return showStatus("找不到能用的 Node（要 24 以上）。请检查中控台日志。")
                }
                launch(node)
            }
            // 平时零点几秒就起来；第一次打开时 macOS 会弹窗问权限，没点之前服务会卡住，所以最多等 30 秒
            var waited = 0
            while server?.isRunning == true && waited < 120 {
                try? await Task.sleep(nanoseconds: 250_000_000)
                waited += 1
                if await isUp() { return loadHome() }
                if portConflict { return showStatus(portConflictInfo) }
                if waited == 8 { showStatus("正在启动中控台服务…第一次打开时，macOS 会问能不能访问「文稿」和「桌面」文件夹，请点「允许」。") }
            }
            if await isUp() { return loadHome() }
            if portConflict { return showStatus(portConflictInfo) }
            showStatus(failureText())
        }
    }

    func failureText() -> String {
        let log = (try? String(contentsOf: logFile, encoding: .utf8)) ?? ""
        if log.contains("operation not permitted") {
            return "macOS 没让中控台读「文稿」文件夹。到 系统设置 → 隐私与安全性 → 文件与文件夹，给「中控台」打开「文稿」，再按 ⌘R。"
        }
        return "中控台服务没有起来。按 ⌘R 再试一次；还不行，查看日志 \(logFile.path)。"
    }

    func isUp() async -> Bool {
        portConflict = false
        portConflictInfo = ""
        let req = URLRequest(url: home.appendingPathComponent("api/health"), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 1.5)
        guard let (data, response) = try? await URLSession.shared.data(for: req),
              let http = response as? HTTPURLResponse else { return false }
        if http.statusCode != 200 {
            portConflict = true
            portConflictInfo = "端口 \(port) 已被其他程序占用（HTTP \(http.statusCode)），无法启动当前中控台服务。"
            return false
        }
        guard let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              body["service"] as? String == "control-center" else {
            portConflict = true
            portConflictInfo = "端口 \(port) 已被其他程序占用，没连上当前中控台服务。"
            return false
        }
        if let remoteInstance = body["instance"] as? String, remoteInstance != instanceId {
            portConflict = true
            portConflictInfo = "端口 \(port) 正在运行另一份中控台（\(remoteInstance)），当前工程（\(instanceId)）未覆盖它。可改设 CC_PORT 启动。"
            return false
        }
        return true
    }

    // 找一个能直接运行本服务并支持 TypeScript 剥离的 Node（24 以上）
    func findNode() -> URL? {
        let fm = FileManager.default
        let user = fm.homeDirectoryForCurrentUser.path
        var candidates: [String] = []
        if let custom = env["CC_NODE_BIN"], !custom.isEmpty { candidates.append(custom) }
        candidates.append(contentsOf: [
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "\(user)/.volta/bin/node",
            "\(user)/.local/share/mise/shims/node",
            "\(user)/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node",
        ])
        for baseDir in ["\(user)/.nvm/versions/node", "\(user)/.local/share/fnm/node-versions"] {
            if let versions = try? fm.contentsOfDirectory(atPath: baseDir).sorted().reversed() {
                for v in versions {
                    candidates.append("\(baseDir)/\(v)/bin/node")
                    candidates.append("\(baseDir)/\(v)/installation/bin/node")
                }
            }
        }
        for path in candidates where fm.isExecutableFile(atPath: path) {
            let p = Process()
            p.executableURL = URL(fileURLWithPath: path)
            p.arguments = ["-e", "const major = Number(process.versions.node.split('.')[0]); process.exit(major >= 24 ? 0 : 1)"]
            p.standardOutput = FileHandle.nullDevice
            p.standardError = FileHandle.nullDevice
            guard (try? p.run()) != nil else { continue }
            p.waitUntilExit()
            if p.terminationStatus == 0 { return p.executableURL }
        }
        return nil
    }

    func sanitizedEnv() -> [String: String] {
        let agentPrefixes = ["ANTIGRAVITY_", "JETSKI_", "AGY_", "CHROME_DEVTOOLS_MCP_"]
        let certKeys = [
            "SSL_CERT_FILE", "NODE_EXTRA_CA_CERTS", "REQUESTS_CA_BUNDLE",
            "CURL_CA_BUNDLE", "AWS_CA_BUNDLE", "PIP_CERT", "GIT_SSL_CAINFO",
            "GRPC_DEFAULT_SSL_ROOTS_FILE_PATH", "npm_config_cafile"
        ]
        let proxyKeys = ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy"]
        let fm = FileManager.default
        var out: [String: String] = [:]
        var hasAgentEnv = false
        for (k, v) in env {
            if agentPrefixes.contains(where: { k.hasPrefix($0) }) {
                hasAgentEnv = true
                continue
            }
            out[k] = v
        }
        for key in certKeys {
            if let val = out[key], !val.isEmpty {
                if val.contains("proxy_cert_") {
                    hasAgentEnv = true
                    out.removeValue(forKey: key)
                } else if !fm.fileExists(atPath: val) {
                    out.removeValue(forKey: key)
                }
            }
        }
        if let pathVal = out["PATH"], pathVal.contains("agy-plugin-cli-") {
            hasAgentEnv = true
            out["PATH"] = pathVal.split(separator: ":").filter { !$0.contains("agy-plugin-cli-") }.joined(separator: ":")
        }
        if hasAgentEnv {
            for key in proxyKeys { out.removeValue(forKey: key) }
        }
        return out
    }

    func launch(_ node: URL) {
        let fm = FileManager.default
        let logDir = logFile.deletingLastPathComponent()
        try? fm.createDirectory(at: logDir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try? fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: logDir.path)
        fm.createFile(atPath: logFile.path, contents: nil, attributes: [.posixPermissions: 0o600])
        try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: logFile.path)
        let p = Process()
        p.executableURL = node
        p.arguments = [root.appendingPathComponent("server/server.mjs").path]
        p.currentDirectoryURL = root
        p.environment = sanitizedEnv()
        p.standardInput = FileHandle.nullDevice
        if let out = try? FileHandle(forWritingTo: logFile) {
            p.standardOutput = out
            p.standardError = out
        }
        do {
            try p.run()
            server = p
        } catch {
            showStatus("中控台服务启动失败：\(error.localizedDescription)")
        }
    }

    @discardableResult
    func stopServer() -> Bool {
        guard let p = server, p.isRunning else { server = nil; return false }
        p.terminate() // SIGTERM，只发给自己启动的那个进程
        let deadline = Date().addingTimeInterval(3)
        while p.isRunning && Date() < deadline { usleep(50_000) }
        if p.isRunning {
            kill(p.processIdentifier, SIGKILL)
            let killDeadline = Date().addingTimeInterval(0.5)
            while p.isRunning && Date() < killDeadline { usleep(25_000) }
        }
        server = nil
        return !p.isRunning
    }

    // MARK: 数据助手
    func startAppleData() {
        appleTimer?.invalidate()
        appleTimer = Timer.scheduledTimer(withTimeInterval: 600, repeats: true) { _ in
            MainActor.assumeIsolated { self.refreshAppleData() }
        }
        refreshAppleData()
    }
    // 用系统的方式打开（不抢前台），它才算一个独立的 app：系统权限记在它自己名下
    func refreshAppleData() {
        let exists = FileManager.default.fileExists(atPath: helper.path)
        // 自检时不叫它，免得第一次运行就弹权限框
        if check { return say("helper exists=\(exists)") }
        guard exists else { return }
        let cfg = NSWorkspace.OpenConfiguration()
        cfg.activates = false
        cfg.addsToRecentItems = false
        NSWorkspace.shared.openApplication(at: helper, configuration: cfg)
    }
    @objc func refreshAppleDataNow(_ sender: Any?) { refreshAppleData() }
    // 「完全磁盘访问」系统不会弹框问，要在系统设置里手动加：打开那一页，同时在访达里选中数据助手，拖进列表就行
    @objc func openHelperPermissions(_ sender: Any?) {
        NSWorkspace.shared.activateFileViewerSelecting([helper])
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles") {
            NSWorkspace.shared.open(url)
        }
    }
    // 开机时自动打开（用户 11-17 定）：开关是用户自己点的，macOS 会提示「已添加登录项」，系统设置的登录项里也能关
    @objc func toggleLoginItem(_ sender: NSMenuItem) {
        let app = SMAppService.mainApp
        do {
            if app.status == .enabled { try app.unregister() } else { try app.register() }
        } catch {
            let alert = NSAlert()
            alert.messageText = "没设成开机时自动打开"
            alert.informativeText = error.localizedDescription
            alert.runModal()
        }
        if app.status == .requiresApproval { SMAppService.openSystemSettingsLoginItems() }
    }
    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        if item.action == #selector(toggleLoginItem(_:)) {
            item.state = SMAppService.mainApp.status == .enabled ? .on : .off
        }
        return true
    }

    // MARK: 网页
    func loadHome() {
        guard let web else { return }
        let url = URL(string: home.absoluteString + pendingHash) ?? home
        pendingHash = ""
        web.load(URLRequest(url: url))
    }
    // 打开某个详情：#storage、#tasks（网页里监听了 hashchange）
    func go(_ hash: String) {
        guard let web, web.url?.host == "127.0.0.1" else { pendingHash = hash; return }
        web.evaluateJavaScript("location.hash = '\(hash)'")
    }
    func showStatus(_ text: String) {
        let safe = text.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
        web?.loadHTMLString("""
            <!doctype html><meta charset="utf-8"><style>
            :root{color-scheme:light dark}
            body{margin:0;height:100vh;display:grid;place-items:center;font:15px -apple-system,"PingFang SC",sans-serif;background:#cfe0ff;color:#1d1d1f}
            @media (prefers-color-scheme:dark){body{background:#0b1022;color:#f5f5f7}}
            p{max-width:460px;line-height:1.6;text-align:center;padding:0 24px}
            </style><p>\(safe)</p>
            """, baseURL: nil)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        if url.scheme == "about" || (url.scheme == "http" && url.host == "127.0.0.1" && url.port == port) { return .allow }
        // Obsidian 链接等外部地址交给系统：Obsidian 或默认浏览器
        if ["http", "https", "obsidian"].contains(url.scheme ?? "") { NSWorkspace.shared.open(url) }
        return .cancel
    }
    // 网页里 target="_blank" 的链接也交给系统
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url, ["http", "https", "obsidian"].contains(url.scheme ?? "") { NSWorkspace.shared.open(url) }
        return nil
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard webView.url?.host == "127.0.0.1" else { return }
        retried = false
        applyShellTop()
        guard check else { return }
        Task {
            try? await Task.sleep(nanoseconds: 2_500_000_000)
            await checkLoaded()
        }
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let e = error as NSError
        let lost = [NSURLErrorCannotConnectToHost, NSURLErrorNetworkConnectionLost, NSURLErrorTimedOut]
        guard e.domain == NSURLErrorDomain, lost.contains(e.code) else { return }
        // 服务中途停了：自动重启一次，还不行就提示
        if retried { showStatus("连不上中控台服务。按 ⌘R 再试一次。") } else { retried = true; start() }
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    // MARK: 菜单
    @objc func reloadConsole(_ sender: Any?) {
        guard window != nil else { return openWindow() }
        retried = false
        if web?.url?.host == "127.0.0.1" { web?.reload() } else { start() }
    }
    @objc func show(_ sender: NSMenuItem) { openWindow(hash: sender.representedObject as? String ?? "") }

    func buildMenu() {
        let bar = NSMenu()
        func menu(_ title: String, _ items: [NSMenuItem]) {
            let m = NSMenu(title: title)
            items.forEach(m.addItem)
            let holder = NSMenuItem()
            holder.submenu = m
            bar.addItem(holder)
        }
        func item(_ title: String, _ action: Selector, _ key: String = "", _ mods: NSEvent.ModifierFlags = .command, hash: String? = nil) -> NSMenuItem {
            let i = NSMenuItem(title: title, action: action, keyEquivalent: key)
            i.keyEquivalentModifierMask = mods
            i.representedObject = hash
            return i
        }
        menu("中控台", [
            item("关于中控台", #selector(NSApplication.orderFrontStandardAboutPanel(_:))),
            .separator(),
            item("给数据助手开权限…", #selector(openHelperPermissions(_:))),
            item("开机时自动打开", #selector(toggleLoginItem(_:))),
            .separator(),
            item("隐藏中控台", #selector(NSApplication.hide(_:)), "h"),
            item("隐藏其他", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
            item("全部显示", #selector(NSApplication.unhideAllApplications(_:))),
            .separator(),
            item("退出中控台", #selector(NSApplication.terminate(_:)), "q"),
        ])
        // 没有「编辑」菜单，网页里的输入框就不能拷贝粘贴
        menu("编辑", [
            item("撤销", Selector(("undo:")), "z"),
            item("重做", Selector(("redo:")), "z", [.command, .shift]),
            .separator(),
            item("剪切", #selector(NSText.cut(_:)), "x"),
            item("拷贝", #selector(NSText.copy(_:)), "c"),
            item("粘贴", #selector(NSText.paste(_:)), "v"),
            item("全选", #selector(NSText.selectAll(_:)), "a"),
        ])
        // 「显示」：刷新，以及原来桌面启动器能直接打开的几个详情
        menu("显示", [
            item("重新载入", #selector(reloadConsole(_:)), "r"),
            item("刷新 Apple 数据", #selector(refreshAppleDataNow(_:)), "r", [.command, .shift]),
            .separator(),
            item("存储体检", #selector(show(_:)), "2", hash: "#storage"),
            item("后台任务", #selector(show(_:)), "3", hash: "#tasks"),
            .separator(),
            item("进入全屏幕", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]),
        ])
        menu("窗口", [
            item("最小化", #selector(NSWindow.performMiniaturize(_:)), "m"),
            item("缩放", #selector(NSWindow.performZoom(_:))),
            item("关闭窗口", #selector(NSWindow.performClose(_:)), "w"),
            .separator(),
            item("中控台", #selector(show(_:)), "0", hash: ""),
        ])
        NSApp.mainMenu = bar
    }

    // MARK: 自检
    func say(_ text: String) {
        guard check else { return }
        print("CHECK \(text)")
        fflush(stdout)
    }
    // 第一次打开：报告并截图，然后关窗；重开后再报告一次，然后退出
    func checkLoaded() async {
        guard let web, let window else { return }
        checkStep += 1
        let close = window.standardWindowButton(.closeButton).map { $0.convert($0.bounds, to: nil) } ?? .zero
        let page = try? await web.evaluateJavaScript("JSON.stringify({shell: document.documentElement.dataset.shell, top: getComputedStyle(document.querySelector('.top')).paddingTop, widgets: document.querySelectorAll('#board .w').length})")
        say("loaded step=\(checkStep) titlebar=\(Int(titlebarHeight(window))) close-button=\(close) window=\(window.frame.size) own-server=\(server?.isRunning == true) page=\(page as? String ?? "?")")
        guard checkStep == 1 else { return NSApp.terminate(nil) }
        if let path = ProcessInfo.processInfo.environment["CC_APP_SHOT"],
           let image = try? await web.takeSnapshot(configuration: nil),
           let tiff = image.tiffRepresentation,
           let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) {
            try? png.write(to: URL(fileURLWithPath: path))
            say("shot \(path)")
        }
        window.performClose(nil)
    }
}

@main
struct Main {
    static var signals: [DispatchSourceSignal] = []

    @MainActor static func main() {
        let app = NSApplication.shared
        let delegate = App()
        app.delegate = delegate
        app.setActivationPolicy(.regular)
        // kill 或 Ctrl-C 也走正常退出，好把自己启动的服务停掉
        for sig in [SIGTERM, SIGINT] {
            signal(sig, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: sig, queue: .main)
            source.setEventHandler { MainActor.assumeIsolated { NSApp.terminate(nil) } }
            source.resume()
            signals.append(source)
        }
        app.run()
    }
}
