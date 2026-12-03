//! Agent Bridge itself: agents, chats, browser tools and mods, talking to the
//! extension through `extension` (which the caller connects).

use std::rc::Rc;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::sync::mpsc;

use crate::agents::AgentManager;
use crate::chats::Chats;
use crate::config::extension_dir;
use crate::extension::{Event, Extension};
use crate::mods::{delete_mod, ensure_mods_dir, import_mod, load_mods, reveal_mod, set_mod_enabled, set_mod_vars, watch_dir, watch_mods};
use crate::tools::ToolServer;
use crate::update::{clean_up_after_update, self_update, UpdateOptions};
use crate::updates::{apply_update, check_for_updates, forget_installed, record_installed, schedule_update_checks, updates_view};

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

pub fn start(dev: bool) -> std::io::Result<Bridge> {
    ensure_mods_dir()?;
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

    let (ext, ch) = (extension.clone(), chats.clone());
    watch_mods(move |ids| {
        crate::info!("[mods] changed: {}", ids.join(", "));
        // An agent's edit reloads only its own tab, not other tabs on the same
        // site (which may have their own chats going). A hand edit reloads all.
        let editors = ch.tabs_that_edited(&ids);
        push_mods(&ext, ids, (!editors.is_empty()).then_some(editors));
        send_updates(&ext); // an edited mod stops getting updates
    });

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
            Event::Connected => {
                push_mods(&extension, vec![], None);
                send_updates(&extension);
                chats.on_connect();
            }
            Event::Message(msg) => {
                on_message(&extension, &msg);
                chats.on_message(&msg);
            }
        }
    }
}

fn on_message(extension: &Rc<Extension>, msg: &Value) {
    let s = |k: &str| msg[k].as_str().unwrap_or_default().to_string();
    let id = s("id");
    let fail = |id: &str, e: String| crate::error!("[mods] {id}: {e}");
    let ext = extension.clone();
    match msg["type"].as_str().unwrap_or_default() {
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
        "sync_mods" => {
            tokio::task::spawn_local(async move {
                if let Ok(mods) = load_mods(false).await {
                    push_mods(&ext, mods.into_iter().map(|m| m.id).collect(), None);
                }
            });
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
        "mod_delete" => match delete_mod(&id) {
            Ok(()) => {
                tokio::task::spawn_local(async move {
                    let _ = forget_installed(&id).await;
                });
            }
            Err(e) => fail(&id, e),
        },
        "mods_check_updates" => {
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
        "mod_reveal" => {
            if let Err(e) = reveal_mod(&id) {
                fail(&id, e);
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
