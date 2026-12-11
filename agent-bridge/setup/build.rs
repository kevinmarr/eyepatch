// Bakes in Agent Bridge's version and executable (EYEPATCH_BRIDGE_EXE, when
// building for Windows), and embeds the icon, version information and an
// application manifest.
include!("../windows/resources.rs");

fn main() {
    let cargo = std::fs::read_to_string("../Cargo.toml").expect("../Cargo.toml");
    let version = cargo
        .lines()
        .find_map(|l| l.strip_prefix("version = \"").and_then(|v| v.strip_suffix('"')))
        .expect("Agent Bridge's version in ../Cargo.toml");
    println!("cargo:rerun-if-changed=../Cargo.toml");
    println!("cargo:rustc-env=EYEPATCH_VERSION={version}");
    println!("cargo:rustc-env=EYEPATCH_PUBLISHER={PUBLISHER}");

    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        println!("cargo:rerun-if-env-changed=EYEPATCH_BRIDGE_EXE");
        let exe = std::env::var("EYEPATCH_BRIDGE_EXE").expect("Set EYEPATCH_BRIDGE_EXE to the eyepatch-agent-bridge.exe this setup program installs");
        let exe = std::fs::canonicalize(&exe).unwrap_or_else(|e| panic!("EYEPATCH_BRIDGE_EXE ({exe}): {e}"));
        println!("cargo:rerun-if-changed={}", exe.display());
        println!("cargo:rustc-env=EYEPATCH_BRIDGE_EXE_PATH={}", exe.display());
    }
    embed_windows_resources("Eyepatch Agent Bridge Setup", "eyepatch-agent-bridge-setup.exe", version, Some("setup.manifest"));
}
