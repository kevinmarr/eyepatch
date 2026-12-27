//! Agent Bridge itself: agents, chats, browser tools and mods, talking to the
//! extension through `extension` (which the caller connects).

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::path::PathBuf;
use std::rc::Rc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tokio::sync::mpsc;

use crate::agents::AgentManager;
use crate::chats::Chats;
use crate::config::{extension_dir, mods_dir};
use crate::extension::{Event, Extension};
use crate::mods::{delete_mod, import_mod, load_mods, open_mod, open_mods_folder, set_mod_enabled, set_mod_vars, watch_dir, watch_mods, ModsWatcher};
use crate::mods_folder::{change_folder, folder_view, pick_folder};
use crate::tools::ToolServer;
use crate::update::{clean_up_after_update, self_update, UpdateOptions};
use crate::updates::{apply_update, check_for_updates, check_is_due, forget_installed, record_installed, schedule_update_checks, updates_view};

pub struct Bridge {
    pub extension: Rc<Extension>,
    chats: Rc<Chats>,
    tools: Rc<ToolServer>,
}

impl Bridge {
    /// Save chats, stop agents and remove the tools' socket.
    pub async fn shutdown(&self) {
        self.chats.shutdown().await;
        self.tools.close();
    }
}

/// Send the mods to the extension. CSS changes hot-swap in every open tab.
/// JS changes reload `reload_tabs`, or every matching tab when that's None.
/// `by_user` are the changed mods the user installed, updated or moved here, not
/// an agent: the extension doesn't ask about the sites they use.
fn push_mods(extension: &Rc<Extension>, changed: Vec<String>, by_user: Vec<String>, reload_tabs: Option<Vec<i64>>) {
    if !extension.connected() {
        return;
    }
    // Browser calls wait until the tabs have the new mods.
    let hold = extension.hold_calls();
    let extension = extension.clone();
    tokio::task::spawn_local(async move {
        let _hold = hold;
        let result: Result<(), String> = async {
            let mods = load_mods(true).await?;
            let params = json!({ "mods": mods, "changed": changed, "byUser": by_user, "reloadTabs": reload_tabs });
            let r = extension.call("apply_mods", params, Some(Duration::from_secs(45)), true).await?;
            for (id, err) in r.result["errors"].as_object().into_iter().flatten() {
                crate::warn!("[mods] {id}: {}", err.as_str().unwrap_or_default());
            }
            Ok(())
        }
        .await;
        if let Err(e) = result {
            crate::error!("[mods] apply failed: {e}");
        }
    });
}

/// Tell Settings which mods have updates.
fn send_updates(extension: &Rc<Extension>) {
    if !extension.connected() {
        return;
    }
    let extension = extension.clone();
    tokio::task::spawn_local(async move {
        let updates = updates_view().await.unwrap_or(Value::Null);
        extension.send(json!({ "type": "mod_updates", "updates": updates }));
    });
}

/// Tell Settings where the mods folder is (and whether it's there).
fn send_folder(extension: &Rc<Extension>) {
    extension.send(json!({ "type": "mods_folder", "folder": folder_view() }));
}

thread_local! {
    static WATCHER: RefCell<Option<ModsWatcher>> = const { RefCell::new(None) };
    /// Bumped whenever the folder being watched changes, which ends a wait for a missing one.
    static WATCHING: Cell<u64> = const { Cell::new(0) };
    /// Mods the user just installed or updated, and when, until the watcher reports them.
    static BY_USER: RefCell<HashMap<String, Instant>> = RefCell::default();
}

/// Watch the mods folder, instead of whichever one was watched. Every few
/// seconds, also check whether it moved: another browser's Agent Bridge chose
/// another folder (see mods_folder.rs), or a folder that was missing (a disk
/// that wasn't plugged in) is back. Either way, watch that one instead.
fn watch_folder(extension: &Rc<Extension>, chats: &Rc<Chats>) {
    let generation = WATCHING.get() + 1;
    WATCHING.set(generation);
    WATCHER.take();
    let dir = mods_dir();
    let there = dir.is_dir();
    {
        let (ext, ch, dir) = (extension.clone(), chats.clone(), dir.clone());
        tokio::task::spawn_local(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(5)).await;
                if WATCHING.get() != generation {
                    return;
                }
                let now = mods_dir();
                if now != dir {
                    crate::info!("[mods] another browser moved the mods to {}", now.display());
                } else if !there && dir.is_dir() {
                    crate::info!("[mods] {} is back", dir.display());
                } else {
                    continue;
                }
                watch_folder(&ext, &ch);
                // (An agent could have moved the folder: not the user, as far as we know.)
                push_all_mods(&ext, false);
                send_updates(&ext);
                send_folder(&ext);
                return;
            }
        });
    }
    if !there {
        crate::warn!("[mods] {} isn't there; waiting for it", dir.display());
        return;
    }
    let (ext, ch) = (extension.clone(), chats.clone());
    let watcher = watch_mods(&dir, move |ids| {
        crate::info!("[mods] changed: {}", ids.join(", "));
        // An agent's edit reloads only its own tab, not other tabs on the same
        // site (which may have their own chats going). A hand edit reloads all.
        let editors = ch.tabs_that_edited(&ids);
        let by_user = BY_USER.with_borrow_mut(|mods| {
            ids.iter().filter(|id| mods.remove(*id).is_some_and(|at| at.elapsed() < Duration::from_secs(60))).cloned().collect()
        });
        push_mods(&ext, ids, by_user, (!editors.is_empty()).then_some(editors));
        send_updates(&ext); // an edited mod stops getting updates
    });
    WATCHER.set(watcher);
}

/// Send the mods, every one of them changed (a folder came back or another was chosen).
fn push_all_mods(extension: &Rc<Extension>, by_user: bool) {
    let ext = extension.clone();
    tokio::task::spawn_local(async move {
        if let Ok(mods) = load_mods(false).await {
            let ids: Vec<String> = mods.into_iter().map(|m| m.id).collect();
            push_mods(&ext, ids.clone(), if by_user { ids } else { vec![] }, None);
        }
    });
}

/// Use another mods folder (None: the default one), and tell Settings how it went.
async fn use_folder(ext: &Rc<Extension>, chats: &Rc<Chats>, to: Option<PathBuf>) {
    let result = change_folder(to).await;
    watch_folder(ext, chats);
    let event = match &result {
        Ok(_) => json!({ "type": "mods_folder_done" }),
        Err(e) => {
            crate::error!("[mods] changing folder: {e}");
            json!({ "type": "mods_folder_done", "error": e })
        }
    };
    match result {
        Ok(changed) => push_mods(ext, changed.clone(), changed, None),
        Err(_) => push_all_mods(ext, true),
    }
    send_updates(ext);
    send_folder(ext);
    ext.send(json!({ "type": "options_event", "event": event }));
}

/// The extension's hello: send it the mods (watching their folder first, the
/// first time), their updates and where they are.
fn on_hello(extension: &Rc<Extension>, chats: &Rc<Chats>) {
    if WATCHING.get() == 0 {
        crate::mods_folder::prepare();
        watch_folder(extension, chats);
    }
    push_mods(extension, vec![], vec![], None);
    send_updates(extension);
    send_folder(extension);
}

pub fn start(dev: bool) -> std::io::Result<Bridge> {
    clean_up_after_update();

    let (extension, events) = Extension::new();
    let ext = extension.clone();
    let agents = AgentManager::new(move |msg| ext.send(msg));
    agents.init();
    let tools = ToolServer::listen()?;
    let chats = Chats::new(extension.clone(), agents, tools.clone());

    let ext = extension.clone();
    schedule_update_checks(Rc::new(move || send_updates(&ext)));
    tokio::task::spawn_local(handle_events(extension.clone(), chats.clone(), events));

    // Dev loop for the extension itself: edit a file in extension/ and it reloads.
    if dev {
        let ext = extension.clone();
        watch_dir(extension_dir(), move || {
            crate::info!("[dev] extension files changed; reloading extension");
            ext.send(json!({ "type": "reload_extension" }));
        });
    }

    Ok(Bridge { extension, chats, tools })
}

async fn handle_events(extension: Rc<Extension>, chats: Rc<Chats>, mut events: mpsc::UnboundedReceiver<Event>) {
    while let Some(event) = events.recv().await {
        match event {
            // Mods wait for the hello, which comes once the extension has
            // checked this Agent Bridge's version.
            Event::Connected => chats.on_connect(),
            Event::Message(msg) => {
                on_message(&extension, &chats, &msg);
                chats.on_message(&msg);
            }
        }
    }
}

fn on_message(extension: &Rc<Extension>, chats: &Rc<Chats>, msg: &Value) {
    let s = |k: &str| msg[k].as_str().unwrap_or_default().to_string();
    let id = s("id");
    let fail = |id: &str, e: String| crate::error!("[mods] {id}: {e}");
    let ext = extension.clone();
    let kind = msg["type"].as_str().unwrap_or_default();
    if kind == "hello" {
        return on_hello(extension, chats);
    }
    match kind {
        // The extension wants another version: replace this executable, then it restarts us.
        "bridge_update" => {
            let version = s("version");
            tokio::task::spawn_local(async move {
                match self_update(&version, UpdateOptions::default()).await {
                    Ok(()) => ext.send(json!({ "type": "bridge_update_done", "version": version })),
                    Err(e) => {
                        crate::error!("[update] failed: {e}");
                        ext.send(json!({ "type": "bridge_update_failed", "version": version, "error": e }));
                    }
                }
            });
        }
        // User scripts were just allowed: register every mod and reload the tabs it applies to.
        "sync_mods" => push_all_mods(extension, false),
        // Settings' "Change…": the system's folder dialog, then that folder,
        // with the mods moved into it.
        "mods_folder_choose" => {
            let chats = chats.clone();
            tokio::task::spawn_local(async move {
                match pick_folder(&mods_dir()).await {
                    Ok(Some(path)) => use_folder(&ext, &chats, Some(path)).await,
                    Ok(None) => ext.send(json!({ "type": "options_event", "event": { "type": "mods_folder_done" } })),
                    Err(e) => ext.send(json!({ "type": "options_event", "event": { "type": "mods_folder_done", "error": e } })),
                }
            });
        }
        // Settings' "Use default".
        "mods_folder_default" => {
            let chats = chats.clone();
            tokio::task::spawn_local(async move { use_folder(&ext, &chats, None).await });
        }
        // From the side panel or Options page. The on/off state isn't in the
        // mod's file, so apply it here; the mods watcher applies the rest.
        "mod_set_enabled" => match set_mod_enabled(&id, msg["enabled"] == true) {
            Ok(()) => push_mods(extension, vec![id], vec![], None),
            Err(e) => fail(&id, e),
        },
        // UserCSS @var values from Settings; styles hot-swap.
        "mod_set_vars" => {
            let values = serde_json::from_value(msg["values"].clone()).ok();
            match set_mod_vars(&id, values) {
                Ok(()) => push_mods(extension, vec![id], vec![], None),
                Err(e) => fail(&id, e),
            }
        }
        "mod_delete" => match delete_mod(&id) {
            Ok(()) => {
                tokio::task::spawn_local(async move {
                    let _ = forget_installed(&id).await;
                });
            }
            Err(e) => fail(&id, e),
        },
        // Settings opened: look for mod updates, unless that was done in the last hour.
        "mods_check_updates_if_due" if check_is_due(60.0 * 60.0 * 1000.0) => {
            tokio::task::spawn_local(check_for_updates(Rc::new(move || send_updates(&ext))));
        }
        "mod_update" => {
            tokio::task::spawn_local(async move {
                BY_USER.with_borrow_mut(|mods| mods.insert(id.clone(), Instant::now()));
                match apply_update(&id).await {
                    Ok(()) => send_updates(&ext),
                    Err(e) => {
                        BY_USER.with_borrow_mut(|mods| mods.remove(&id));
                        crate::error!("[mods] updating {id}: {e}");
                        ext.send(json!({ "type": "options_event", "event": { "type": "mod_update_failed", "id": id, "error": e } }));
                    }
                }
            });
        }
        "mod_open" => {
            if let Err(e) = open_mod(&id) {
                fail(&id, e);
            }
        }
        "mods_folder_open" => {
            if let Err(e) = open_mods_folder() {
                crate::error!("[mods] {e}");
            }
        }
        "mod_import" => {
            let (content, request_id) = (s("content"), msg["requestId"].clone());
            let url = msg["url"].as_str().map(str::to_string);
            match import_mod(&s("fileName"), &content) {
                Ok(id) => {
                    BY_USER.with_borrow_mut(|mods| mods.insert(id.clone(), Instant::now()));
                    tokio::task::spawn_local(async move {
                        // Installed from a URL: updates can come from there (see updates.rs).
                        let _ = record_installed(&id, &content, url.as_deref()).await;
                        ext.send(json!({ "type": "options_event", "event": { "type": "mod_imported", "requestId": request_id, "id": id } }));
                        send_updates(&ext);
                    });
                }
                Err(e) => {
                    extension.send(json!({ "type": "options_event", "event": { "type": "mod_imported", "requestId": request_id, "error": e } }))
                }
            }
        }
        _ => {}
    }
}
