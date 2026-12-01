// Publisher: runs the meeting-publisher job on a timer (see publisher.rs).
mod publisher;

use tauri::{
  menu::{Menu, MenuItem},
  tray::TrayIconBuilder,
  Manager, WebviewUrl, WebviewWindowBuilder,
};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_opener::OpenerExt;

// ADMIN_URL can be overridden at build time for dev —
// `ADMIN_URL=http://localhost:3001 bun run dev` points the shell at the local
// web app. Data updates need no reload either way: the page's live poll
// (~3s) pulls them; Reload (Cmd+R) picks up a new deploy or clears a stale bundle.
fn admin_url() -> &'static str {
  option_env!("ADMIN_URL").unwrap_or("https://basalt.ac/admin")
}

fn allowed_host() -> String {
  tauri::Url::parse(admin_url())
    .ok()
    .and_then(|u| u.host_str().map(str::to_string))
    .unwrap_or_else(|| "basalt.ac".to_string())
}

fn show_main(app: &tauri::AppHandle) {
  if let Some(win) = app.get_webview_window("main") {
    let _ = win.show();
    let _ = win.unminimize();
    let _ = win.set_focus();
  }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_opener::init())
    // Launch at login, replacing what launchd did for the local jobs.
    .plugin(tauri_plugin_autostart::init(
      tauri_plugin_autostart::MacosLauncher::LaunchAgent,
      None,
    ))
    .plugin(
      tauri_plugin_log::Builder::default()
        .level(log::LevelFilter::Info)
        .build(),
    )
    .setup(|app| {
      publisher::seed(app.handle());
      publisher::spawn_loop(app.handle().clone());
      let _ = app.autolaunch().enable();

      // Same-origin navigation stays in the window; anything else (e.g.
      // YouTube embeds, docs links) opens in the default browser.
      let handle = app.handle().clone();
      let host = allowed_host();
      let url: tauri::Url = admin_url().parse().expect("valid admin url");
      WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
        .title("Basalt Desktop")
        .inner_size(1400.0, 900.0)
        // Kill the rubber-band bounce so it feels like an app pane, not a page.
        .initialization_script(
          "(function(){var s=document.createElement('style');s.textContent='html,body{overscroll-behavior:none!important}';(document.head||document.documentElement).appendChild(s)})();",
        )
        // Consume Escape in the page so macOS never sees it: a prevented keydown
        // is marked handled by WKWebView and stops at the responder chain instead
        // of reaching AppKit's toggle-fullscreen. Capture phase, preventDefault
        // only — page handlers still run, so dialogs/overlays keep closing on Esc.
        .initialization_script(
          "(function(){document.addEventListener('keydown',function(e){if(e.key==='Escape')e.preventDefault();},true)})();",
        )
        // Mouse side buttons: wry synthesizes mousedown with button 3 (back) /
        // 4 (forward) into the page but never navigates, so map them to history.
        // SPA pushState entries live in the webview's back/forward list, so
        // history.back()/forward() step through in-app page transitions.
        .initialization_script(
          "(function(){document.addEventListener('mousedown',function(e){if(e.button===3){e.preventDefault();history.back()}else if(e.button===4){e.preventDefault();history.forward()}},true)})();",
        )
        .on_navigation(move |nav| {
          let keep = nav.host_str() == Some(host.as_str()) || nav.scheme() == "about";
          if !keep {
            let _ = handle.opener().open_url(nav.to_string(), None::<&str>);
          }
          keep
        })
        .build()?;

      // Menu bar with Cmd+R Reload — data is already live via the page's poll;
      // this is for picking up a fresh deploy or clearing a stale bundle.
      let reload = MenuItem::with_id(app, "reload", "Reload", true, Some("CmdOrCtrl+R"))?;
      let app_menu = Menu::with_items(app, &[&reload])?;
      app.set_menu(app_menu)?;

      let open = MenuItem::with_id(app, "open", "Open Basalt Desktop", true, None::<&str>)?;
      let sync = MenuItem::with_id(app, "sync", "Sync meetings now", true, None::<&str>)?;
      let logs = MenuItem::with_id(app, "logs", "Open data folder", true, None::<&str>)?;
      let quit = MenuItem::with_id(app, "quit", "Quit Basalt Desktop", true, None::<&str>)?;
      let menu = Menu::with_items(app, &[&open, &sync, &logs, &quit])?;
      let tray = TrayIconBuilder::with_id("main-tray")
        .icon(app.default_window_icon().expect("default window icon").clone())
        .tooltip("Basalt Desktop")
        .menu(&menu)
        .on_menu_event(|app, event| match event.id.as_ref() {
          "open" => show_main(app),
          "sync" => app.state::<publisher::Publisher>().sync_now(),
          "logs" => {
            let _ = app.opener().open_path(publisher::data_dir(app).display().to_string(), None::<&str>);
          }
          "quit" => app.exit(0),
          _ => {}
        })
        .build(app)?;
      // The tray icon must outlive setup; leaking one small struct for the
      // app lifetime is the simplest way to guarantee it.
      std::mem::forget(tray);

      Ok(())
    })
    // Closing the window hides to the tray; quitting happens from the tray menu.
    .on_window_event(|window, event| {
      if let tauri::WindowEvent::CloseRequested { api, .. } = event {
        api.prevent_close();
        let _ = window.hide();
      }
    })
    // App-menu events (Reload).
    .on_menu_event(|app, event| {
      if event.id.as_ref() == "reload" {
        if let Some(win) = app.get_webview_window("main") {
          let _ = win.reload();
        }
      }
    })
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}
