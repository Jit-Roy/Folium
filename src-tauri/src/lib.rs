#[cfg(target_os = "windows")]
mod caption;
pub mod ai;
mod commands;
mod db;
mod vault;

use ai::AiManagerState;
use db::{
    checkpoint_wal, init_connection, load_window_bounds, resolve_appdata_paths,
    save_window_bounds, DbState, WindowBoundsState, WindowTrackState,
};
use std::collections::HashSet;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::{Emitter, Manager, PhysicalPosition, PhysicalSize, Position, Size, WindowEvent};

static BOUNDS_SAVE_GEN: AtomicU64 = AtomicU64::new(0);

fn schedule_window_bounds_save(app_handle: tauri::AppHandle) {
    let gen = BOUNDS_SAVE_GEN.fetch_add(1, Ordering::Relaxed) + 1;
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(400));
        if BOUNDS_SAVE_GEN.load(Ordering::Relaxed) != gen {
            return;
        }
        let track = app_handle.state::<WindowTrackState>();
        let db = app_handle.state::<DbState>();
        let snapshot = track.bounds.lock().ok().map(|b| b.clone());
        if let Some(b) = snapshot {
            if let Ok(conn) = db.conn.lock() {
                save_window_bounds(&conn, &b);
            }
        }
    });
}

fn is_position_on_any_monitor(
    win: &tauri::WebviewWindow,
    x: i32,
    y: i32,
    w: u32,
    h: u32,
) -> bool {
    let Ok(monitors) = win.available_monitors() else {
        return true;
    };
    if monitors.is_empty() {
        return true;
    }
    let rx2 = x.saturating_add(w as i32);
    let ry2 = y.saturating_add(h as i32);
    for m in monitors {
        let mp = m.position();
        let ms = m.size();
        let mx2 = mp.x.saturating_add(ms.width as i32);
        let my2 = mp.y.saturating_add(ms.height as i32);
        let overlap_x = (rx2.min(mx2) - x.max(mp.x)).max(0);
        let overlap_y = (ry2.min(my2) - y.max(mp.y)).max(0);
        if overlap_x >= 80 && overlap_y >= 40 {
            return true;
        }
    }
    false
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .setup(|app| {
            let appdata_dir = std::env::var_os("FOLIUM_DATA_DIR")
                .filter(|v| !v.is_empty())
                .map(std::path::PathBuf::from)
                .unwrap_or_else(|| {
                    app.path()
                        .app_local_data_dir()
                        .expect("Failed to resolve AppData Local directory")
                });
            let (db_path, uploads_dir, vault_dir) = resolve_appdata_paths(&appdata_dir);
            let conn = init_connection(&db_path).expect("Failed to initialize SQLite database");
            let _ = vault::migrate_legacy_and_recover_vaults(&conn, &vault_dir, &uploads_dir);
            let saved_bounds = load_window_bounds(&conn);

            app.manage(AiManagerState::new(appdata_dir));
            app.manage(DbState {
                conn: Mutex::new(conn),
                db_path,
                uploads_dir,
                vault_dir,
                dirty_vault: Mutex::new(HashSet::new()),
            });

            let initial_bounds = saved_bounds.clone().unwrap_or(WindowBoundsState {
                x: 100,
                y: 60,
                width: 1520,
                height: 900,
                maximized: false,
            });

            app.manage(WindowTrackState {
                bounds: Mutex::new(initial_bounds.clone()),
                closing: Mutex::new(false),
            });

            if let Some(main_win) = app.get_webview_window("main") {
                if let Some(ref b) = saved_bounds {
                    let w = b.width.max(960);
                    let h = b.height.max(620);
                    let _ = main_win.set_size(Size::Physical(PhysicalSize::new(w, h)));
                    if is_position_on_any_monitor(&main_win, b.x, b.y, w, h) {
                        let _ = main_win
                            .set_position(Position::Physical(PhysicalPosition::new(b.x, b.y)));
                    }
                    if b.maximized {
                        let _ = main_win.maximize();
                    }
                }
                let _ = main_win.show();
                let _ = main_win.set_focus();
                #[cfg(target_os = "windows")]
                caption::init_native_caption(&main_win);
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            match event {
                WindowEvent::Moved(pos) => {
                    if window.is_minimized().unwrap_or(false)
                        || window.is_maximized().unwrap_or(false)
                    {
                        return;
                    }
                    let track = window.state::<WindowTrackState>();
                    if let Ok(mut b) = track.bounds.lock() {
                        b.x = pos.x;
                        b.y = pos.y;
                        b.maximized = false;
                    };
                    schedule_window_bounds_save(window.app_handle().clone());
                }
                WindowEvent::Resized(size) => {
                    if window.is_minimized().unwrap_or(false) {
                        return;
                    }
                    let is_max = window.is_maximized().unwrap_or(false);
                    let track = window.state::<WindowTrackState>();
                    if let Ok(mut b) = track.bounds.lock() {
                        b.maximized = is_max;
                        if !is_max && size.width >= 400 && size.height >= 300 {
                            b.width = size.width;
                            b.height = size.height;
                            if let Ok(pos) = window.outer_position() {
                                b.x = pos.x;
                                b.y = pos.y;
                            }
                        }
                    };
                    schedule_window_bounds_save(window.app_handle().clone());
                }
                WindowEvent::CloseRequested { api, .. } => {
                    let track = window.state::<WindowTrackState>();
                    let db = window.state::<DbState>();
                    let is_max = window.is_maximized().unwrap_or(false);
                    let is_min = window.is_minimized().unwrap_or(false);

                    if let Ok(mut b) = track.bounds.lock() {
                        b.maximized = is_max;
                        if !is_max && !is_min {
                            if let Ok(sz) = window.inner_size() {
                                if sz.width >= 400 && sz.height >= 300 {
                                    b.width = sz.width;
                                    b.height = sz.height;
                                }
                            }
                            if let Ok(pos) = window.outer_position() {
                                b.x = pos.x;
                                b.y = pos.y;
                            }
                        }
                        if let Ok(conn) = db.conn.lock() {
                            save_window_bounds(&conn, &b);
                        }
                    };

                    let mut already_closing = false;
                    if let Ok(mut flag) = track.closing.lock() {
                        if *flag {
                            already_closing = true;
                        } else {
                            *flag = true;
                        }
                    };

                    if !already_closing {
                        api.prevent_close();
                        let _ = window.emit("folium://close-requested", ());
                        let app_handle = window.app_handle().clone();
                        std::thread::spawn(move || {
                            std::thread::sleep(std::time::Duration::from_millis(900));
                            if let Some(win) = app_handle.get_webview_window("main") {
                                if let Some(ai_state) = app_handle.try_state::<AiManagerState>() {
                                    ai_state.shutdown_blocking();
                                }
                                if let Some(db_state) = app_handle.try_state::<DbState>() {
                                    commands::flush_dirty_vault_state(&db_state);
                                    if let Ok(conn) = db_state.conn.lock() {
                                        checkpoint_wal(&conn);
                                    }
                                }
                                let _ = win.destroy();
                            }
                        });
                    }
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_topics_tree,
            commands::create_topic,
            commands::rename_topic,
            commands::delete_topic,
            commands::reorder_topic,
            commands::move_topic,
            commands::add_topic_tag,
            commands::remove_topic_tag,
            commands::get_note,
            commands::save_note,
            commands::flush_vault,
            commands::export_folium_package,
            commands::export_folium_module,
            commands::import_folium_package,
            commands::search_notes,
            commands::save_uploaded_image,
            commands::save_uploaded_image_bytes,
            commands::export_text_file,
            commands::list_topic_tasks,
            commands::create_topic_task,
            commands::toggle_topic_task,
            commands::delete_topic_task,
            commands::list_planner_tasks,
            commands::create_planner_task,
            commands::update_planner_task,
            commands::delete_planner_task,
            commands::carry_forward_tasks,
            commands::archive_completed_tasks,
            commands::list_journal_entries,
            commands::get_journal_entry,
            commands::upsert_journal_entry,
            commands::delete_journal_entry,
            commands::get_app_state,
            commands::set_app_state,
            commands::set_app_state_batch,
            commands::get_all_app_state,
            commands::get_db_path,
            commands::get_vault_path,
            commands::confirm_app_close,
            commands::ref_browser_navigate,
            commands::ref_browser_bounds,
            commands::ref_browser_close_tab,
            commands::ref_browser_back,
            commands::ref_browser_forward,
            commands::ref_browser_reload,
            commands::ref_browser_open_external,
            commands::ref_browser_set_interactive,
            ai::ai_get_status,
            ai::ai_install_agy,
            ai::ai_cancel_download,
            ai::ai_check_for_update,
            ai::ai_authenticate,
            ai::ai_submit_auth_code,
            ai::ai_cancel_auth,
            ai::ai_new_chat,
            ai::ai_send_prompt,
            ai::ai_cancel_prompt,
            ai::ai_sign_out,
            ai::ai_remove_installation,
            ai::ai_resolve_mcp_tool_call,
            ai::ai_open_terms_url,
            ai::ai_open_external_url,
            ai::ai_set_model,
            ai::ai_set_config_option,
            ai::ai_list_chats,
            ai::ai_get_chat,
            ai::ai_save_chat,
            ai::ai_delete_chat,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Folium")
        .run(|app_handle, event| {
            if matches!(event, tauri::RunEvent::Exit | tauri::RunEvent::ExitRequested { .. }) {
                if let Some(ai_state) = app_handle.try_state::<AiManagerState>() {
                    ai_state.shutdown_blocking();
                }
            }
        });
}
