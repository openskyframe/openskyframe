# Spike #225, throwaway: the smallest wrapper around the system web view (WebKitGTK, the engine Tauri uses on Linux).
# One full-screen window, a persistent data directory, and no way past a certificate error.
import os
import signal
import sys

import gi

gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import GLib, Gtk, WebKit2  # noqa: E402

data = os.environ["WRAPPER_DATA"]
manager = WebKit2.WebsiteDataManager(
    base_data_directory=os.path.join(data, "data"), base_cache_directory=os.path.join(data, "cache"))
manager.get_cookie_manager().set_persistent_storage(
    os.path.join(data, "cookies.sqlite"), WebKit2.CookiePersistentStorage.SQLITE)
context = WebKit2.WebContext.new_with_website_data_manager(manager)
view = WebKit2.WebView.new_with_context(context)
print("WebKitGTK", WebKit2.get_major_version(), WebKit2.get_minor_version(), WebKit2.get_micro_version(), file=sys.stderr)


def refuse_tls(_view, uri, _certificate, errors):
    print("Certificate not verified for", uri, errors, file=sys.stderr)
    return False  # WebKit shows its error page; the wrapper offers nothing to continue.


view.connect("load-failed-with-tls-errors", refuse_tls)
window = Gtk.Window()
window.add(view)
window.fullscreen()
window.connect("destroy", Gtk.main_quit)
GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGTERM, lambda: (window.destroy(), False)[1])
view.load_uri(sys.argv[1])
window.show_all()
Gtk.main()
