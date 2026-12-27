"""Play the site's DU iframe in a private window. Report only verified video times."""
import json
import os
import sys
from time import monotonic

try:
    from PySide6.QtCore import Qt, QTimer, QUrl
    from PySide6.QtGui import QKeySequence, QShortcut
    from PySide6.QtNetwork import QNetworkProxy
    from PySide6.QtWidgets import QApplication
    from PySide6.QtWebEngineCore import QWebEngineFrame, QWebEnginePage, QWebEngineProfile, QWebEngineSettings
    from PySide6.QtWebEngineWidgets import QWebEngineView
except ImportError:
    sys.exit(3)


episode = QUrl(sys.argv[1])
target = float(sys.argv[3])
select_du = """
(() => {
  const du = [...document.querySelectorAll('#links-backup .btn3dsv')].find(n => n.textContent.trim() === 'DU');
  if (!du) return;
  if (!du.classList.contains('active')) {
    if (!window.selectedDU) { window.selectedDU = true; du.click(); }
    return;
  }
  const frame = document.querySelector('#media-player iframe');
  if (!frame?.src) return;
  if (!window.styledDU) {
    const style = document.createElement('style');
    style.textContent = `html,body { overflow:hidden!important; background:black!important }
      body * { visibility:hidden!important }
      #media-player iframe { visibility:visible!important; position:fixed!important; inset:0!important;
        width:100vw!important; height:100vh!important; border:0!important; z-index:2147483647!important }`;
    document.head.append(style);
    frame.focus();
    window.styledDU = true;
  }
  return frame.src;
})()
"""

sample = """
(() => {
  if (document.querySelector('#challenge-stage,#challenge-form')) return 'verification';
  const v = document.querySelector('video');
  if (!v) return;
  if (v.error) return 'error';
  if (!window.styledDU) {
    const style = document.createElement('style');
    style.textContent = '#avs-pause-ad { display:none!important }';
    document.head.append(style);
    window.styledDU = true;
  }
  if (!v.playingDU && v.paused && !v.ended && (v.currentSrc || v.src)) {
    // The player can pause during its initial seek.
    v.play().catch(() => {});
  }
  if (!Number.isFinite(v.duration) || v.duration <= 0 || v.seeking) return;
  if (!v.playingDU) {
    const target = Math.min(TARGET, Math.max(0, v.duration - 1));
    if (target && !v.soughtDU) {
      if (!v.seekable.length || v.seekable.end(v.seekable.length - 1) < target) return;
      v.soughtDU = true;
      v.currentTime = target;
      return;
    }
    if (v.readyState < 2 || !v.videoWidth || !v.currentTime || (v.paused && !v.ended)) return;
    if (target && Math.abs(target - v.currentTime) > 2) return 'error';
    v.playingDU = true;
  }
  let ahead = 0;
  for (let i = 0; i < v.buffered.length; i++)
    if (v.buffered.start(i) <= v.currentTime && v.buffered.end(i) >= v.currentTime)
      ahead = v.buffered.end(i) - v.currentTime;
  return JSON.stringify({position:v.currentTime, duration:v.duration, paused:v.paused,
    buffering:v.readyState < 3, ahead, eof:v.ended});
})()
"""


class Player(QWebEnginePage):
    def javaScriptConsoleMessage(self, *args):
        pass  # The site logs signed media URLs.

    def acceptNavigationRequest(self, url, kind, main):
        return not main or (url.scheme(), url.authority(), url.path()) == (
            episode.scheme(), episode.authority(), episode.path())


def leave_fullscreen():
    page.triggerAction(QWebEnginePage.WebAction.ExitFullScreen)
    view.showNormal()


def fullscreen(request):
    if request.toggleOn() and (position is None or request.origin().authority() not in
                               (episode.authority(), video_frame.url().authority())):
        return request.reject()
    request.accept()
    view.showFullScreen() if request.toggleOn() else view.showNormal()


def control(action):
    if video_frame and video_frame.isValid():
        video_frame.runJavaScript(f"{{ const v = document.querySelector('video'); if (v) {{ {action} }} }}", 1)


def report(data):
    global last_progress, position
    if not data:
        return
    if data == "verification":
        return app.exit(4)
    if data == "error":
        return app.exit(5)
    state = json.loads(data)
    if position is None:
        view.hide()
        view.setAttribute(Qt.WidgetAttribute.WA_DontShowOnScreen, False)
        page.setAudioMuted("--mute" in sys.argv[4:])
        view.show()
    if state["position"] != position or state["paused"]:
        last_progress = monotonic()
    position = state["position"]
    print(data)
    if state["eof"]:
        app.quit()


def observe(src):
    global video_frame
    if not src:
        return
    url = QUrl(src)
    if not url.path().startswith("/player/") or url.scheme() != episode.scheme():
        return
    if url.authority() not in ("storage.googleapiscdn.com", episode.authority()):
        return
    for frame in page.mainFrame().children():
        if frame.url() == url:
            video_frame = frame
            frame.runJavaScript(sample.replace("TARGET", str(target if position is None else position)), 1, report)
            break


def tick():
    if monotonic() - last_progress > (30 if position is None else 60):
        return app.exit(5)
    # Use an isolated script world; page scripts never receive a native bridge.
    page.runJavaScript(select_du, 1, observe)


app = QApplication(["anime-tui"])
proxy = os.getenv("ANIME_TUI_PROXY") or os.getenv("PLAYWRIGHT_PROXY_SERVER")
if proxy:
    address = QUrl(proxy if "://" in proxy else f"http://{proxy}")
    kind = {"http": QNetworkProxy.ProxyType.HttpProxy, "socks5": QNetworkProxy.ProxyType.Socks5Proxy}.get(address.scheme())
    if not kind or not address.isValid() or not address.host():
        sys.exit(6)
    port = address.port(80 if address.scheme() == "http" else 1080)
    QNetworkProxy.setApplicationProxy(QNetworkProxy(kind, address.host(), port, address.userName(), address.password()))

view = QWebEngineView()
view.resize(960, 540)
view.setWindowTitle(f"anime-tui · {sys.argv[2]} · DU")
profile = QWebEngineProfile(app)
page = Player(profile, view)
view.setPage(page)
QShortcut(QKeySequence("Q"), view, view.close)
QShortcut(QKeySequence("F"), view, lambda: leave_fullscreen() if view.isFullScreen() else view.showFullScreen())
QShortcut(QKeySequence("Esc"), view, leave_fullscreen)
QShortcut(QKeySequence("Space"), view, lambda: control("v.paused ? v.play() : v.pause()"))
QShortcut(QKeySequence("Left"), view, lambda: control("v.currentTime -= 5"))
QShortcut(QKeySequence("Right"), view, lambda: control("v.currentTime += 5"))
QShortcut(QKeySequence("M"), view, lambda: control("v.muted = !v.muted"))
page.setAudioMuted(True)
page.settings().setUnknownUrlSchemePolicy(QWebEngineSettings.UnknownUrlSchemePolicy.DisallowUnknownUrlSchemes)
page.settings().setAttribute(QWebEngineSettings.WebAttribute.JavascriptCanOpenWindows, False)
page.settings().setAttribute(QWebEngineSettings.WebAttribute.PlaybackRequiresUserGesture, False)
page.settings().setAttribute(QWebEngineSettings.WebAttribute.FullScreenSupportEnabled, True)
page.fullScreenRequested.connect(fullscreen)
page.renderProcessTerminated.connect(lambda *_: app.exit(5))
# The site needs a nonzero viewport to load its server buttons. Show only the playing iframe.
view.setAttribute(Qt.WidgetAttribute.WA_DontShowOnScreen)
view.show()
page.load(episode)
video_frame = None
position = None
last_progress = monotonic()
timer = QTimer()
timer.timeout.connect(tick)
timer.start(400)
sys.exit(app.exec())
