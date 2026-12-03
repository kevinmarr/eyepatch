//! STUB: replaced by the port of updates.ts.
use std::rc::Rc;
use serde_json::Value;

pub async fn record_installed(_id: &str, _content: &str, _source: Option<&str>) -> Result<(), String> { todo!() }
pub async fn forget_installed(_id: &str) -> Result<(), String> { todo!() }
pub async fn updates_view() -> Result<Value, String> { todo!() }
pub async fn check_for_updates(_on_change: Rc<dyn Fn()>) { todo!() }
pub async fn apply_update(_id: &str) -> Result<(), String> { todo!() }
pub fn schedule_update_checks(_on_change: Rc<dyn Fn()>) { todo!() }
