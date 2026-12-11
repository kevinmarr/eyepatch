// Embeds the Eyepatch icon and version information when building for Windows.
include!("windows/resources.rs");

fn main() {
    embed_windows_resources("Eyepatch Agent Bridge", "eyepatch-agent-bridge.exe", env!("CARGO_PKG_VERSION"), None);
}
