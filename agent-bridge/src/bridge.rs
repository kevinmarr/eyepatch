//! Agent Bridge itself: agents, chats, browser tools and mods, talking to the
//! extension through `extension` (which the caller connects).

use std::cell::{Cell, RefCell};
use std::path::PathBuf;
use std::rc::Rc;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::sync::mpsc;

use crate::agents::AgentManager;
use crate::chats::Chats;
use crate::config::{extension_dir, is_profile_id, mods_dir, profile, set_profile};
use crate::extension::{Event, Extension};
use crate::mods::{delete_mod, import_mod, load_mods, open_mod, open_mods_folder, set_mod_enabled, set_mod_vars, watch_dir, watch_mods, ModsWatcher};
use crate::profile::{change_folder, folder_view, pick_folder};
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
fn push_mods(extension: &Rc<Extension>, changed: Vec<String>, reload_tabs: Option<Vec<i64>>) {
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
            let params = json!({ "mods": mods, "changed": changed, "reloadTabs": reload_tabs });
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
}

/// Watch the profile's mods folder, instead of whichever one was watched. A
/// folder that's missing (a disk that isn't plugged in) is checked for every
/// few seconds, and used once it's back.
fn watch_folder(extension: &Rc<Extension>, chats: &Rc<Chats>) {
    let generation = WATCHING.get() + 1;
    WATCHING.set(generation);
    WATCHER.take();
    let dir = mods_dir();
    if !dir.is_dir() {
        crate::warn!("[mods] {} isn't there; waiting for it", dir.display());
        let (ext, ch) = (extension.clone(), chats.clone());
        tokio::task::spawn_local(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(5)).await;
                if WATCHING.get() != generation {
                    return;
                }
                if dir.is_dir() {
                    crate::info!("[mods] {} is back", dir.display());
                    watch_folder(&ext, &ch);
                    push_all_mods(&ext);
                    send_folder(&ext);
                    return;
                }
            }
        });
        return;
    }
    let (ext, ch) = (extension.clone(), chats.clone());
    let watcher = watch_mods(&dir, move |ids| {
        crate::info!("[mods] changed: {}", ids.join(", "));
        // An agent's edit reloads only its own tab, not other tabs on the same
        // site (which may have their own chats going). A hand edit reloads all.
        let editors = ch.tabs_that_edited(&ids);
        push_mods(&ext, ids, (!editors.is_empty()).then_some(editors));
        send_updates(&ext); // an edited mod stops getting updates
    });
    WATCHER.set(watcher);
}

/// Send the mods, every one of them changed (a folder came back or another was chosen).
fn push_all_mods(extension: &Rc<Extension>) {
    let ext = extension.clone();
    tokio::task::spawn_local(async move {
        if let Ok(mods) = load_mods(false).await {
            push_mods(&ext, mods.into_iter().map(|m| m.id).collect(), None);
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
        Ok(changed) => push_mods(ext, changed, None),
        Err(_) => push_all_mods(ext),
    }
    send_updates(ext);
    send_folder(ext);
    ext.send(json!({ "type": "options_event", "event": event }));
}

/// The extension said which profile it is (its hello): serve that profile's
/// mods. The same profile again (dev mode's extension reloading) carries on.
/// Also tells it whether Eyepatch is in other browser profiles: if not, its
/// removal should offer to uninstall Agent Bridge too, and a profile seen for
/// the first time is a reinstall, which gets the earlier mods back.
fn use_profile(extension: &Rc<Extension>, chats: &Rc<Chats>, msg: &Value) {
    // From the Web Store, this profile is one of those counted.
    let from_store = msg["installType"] == "normal";
    let others = crate::register::profiles_with_eyepatch().saturating_sub(usize::from(from_store));
    extension.send(json!({ "type": "installs", "others": others }));
    let id = match msg["profileId"].as_str() {
        Some(id) if is_profile_id(id) => id.to_string(),
        _ => {
            crate::warn!("[profile] the extension sent no profile id; using \"default\"");
            "default".to_string()
        }
    };
    if profile().map(|p| p.id) != Some(id.clone()) {
        set_profile(crate::profile::open(&id, from_store && others == 0));
        watch_folder(extension, chats);
    }
    push_mods(extension, vec![], None);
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
            // Mods wait for the hello, which says whose they are.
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
    match kind {
        "hello" => return use_profile(extension, chats, msg),
        // Comes before the hello (see checkBridge in extension/background.js).
        "bridge_update" => {}
        // Nothing about mods makes sense before the hello says whose they are.
        _ if profile().is_none() => return,
        _ => {}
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
        "sync_mods" => push_all_mods(extension),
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
            Ok(()) => push_mods(extension, vec![id], None),
            Err(e) => fail(&id, e),
        },
        // UserCSS @var values from Settings; styles hot-swap.
        "mod_set_vars" => {
            let values = serde_json::from_value(msg["values"].clone()).ok();
            match set_mod_vars(&id, values) {
                Ok(()) => push_mods(extension, vec![id], None),
                Err(e) => fail(&id, e),
            }
        }
        // Settings' "Delete all mods": into the trash, like deleting one.
        "mods_delete_all" => {
            let ids = crate::mods::mod_ids_in(&mods_dir()).unwrap_or_default();
            for id in &ids {
                if let Err(e) = delete_mod(id) {
                    fail(id, e);
                }
            }
            tokio::task::spawn_local(async move {
                for id in ids {
                    let _ = forget_installed(&id).await;
                }
                send_updates(&ext);
            });
        }
        // Settings' "Uninstall": stop the agents, uninstall, and exit, which
        // Settings sees as Agent Bridge no longer being installed.
        "bridge_uninstall" => {
            let chats = chats.clone();
            tokio::task::spawn_local(async move {
                crate::warn!("[uninstall] uninstalling Eyepatch Agent Bridge");
                chats.shutdown().await;
                WATCHER.take();
                crate::uninstall::uninstall();
                std::process::exit(0);
            });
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
                match apply_update(&id).await {
                    Ok(()) => send_updates(&ext),
                    Err(e) => {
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
