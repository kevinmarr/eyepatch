// Windows resources for Eyepatch's executables: the Eyepatch icon (Explorer,
// the taskbar, Installed apps) and version information (the file's Properties
// → Details tab, and the name Task Manager shows). Shared by Agent Bridge's
// build script and the setup program's, each of which `include!`s this file.
//
// It writes a resource script into OUT_DIR, with the paths and version baked
// in, and has embed-resource compile and link it (rc.exe with MSVC, windres
// with MinGW). Other platforms skip it.

/// Who Windows shows as the publisher (file details, Installed apps): the
/// name on the Azure Artifact Signing certificate, so it matches the signature.
#[allow(dead_code)]
const PUBLISHER: &str = "Kevin Marr";

/// `description` is what Task Manager and the Details tab show; `manifest`, if
/// given, is an application manifest (a file in this folder) to embed too.
#[allow(dead_code)]
fn embed_windows_resources(description: &str, file_name: &str, version: &str, manifest: Option<&str>) {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }
    let here = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    let dir = [here.join("windows"), here.join("../windows")].into_iter().find(|d| d.join("eyepatch.ico").exists()).expect("agent-bridge/windows");
    let dir = dir.canonicalize().unwrap();
    // Resource scripts want backslashes doubled; plain verbatim paths (no \\?\ prefix) for rc.exe.
    let file = |name: &str| {
        let p = dir.join(name).display().to_string();
        p.trim_start_matches(r"\\?\").replace('\\', r"\\")
    };
    println!("cargo:rerun-if-changed={}", dir.display());

    let mut parts = version.split('.').map(|p| p.parse::<u16>().expect("version"));
    let (a, b, c) = (parts.next().unwrap(), parts.next().unwrap_or(0), parts.next().unwrap_or(0));
    let mut rc = format!(
        r#"#pragma code_page(65001)
1 ICON "{icon}"

1 VERSIONINFO
FILEVERSION {a},{b},{c},0
PRODUCTVERSION {a},{b},{c},0
FILEFLAGSMASK 0x3f
FILEFLAGS 0
FILEOS 0x40004
FILETYPE 1
FILESUBTYPE 0
BEGIN
  BLOCK "StringFileInfo"
  BEGIN
    BLOCK "040904b0"
    BEGIN
      VALUE "CompanyName", "{PUBLISHER}"
      VALUE "FileDescription", "{description}"
      VALUE "FileVersion", "{version}"
      VALUE "InternalName", "{file_name}"
      VALUE "LegalCopyright", "Copyright (c) 2026 Kevin Marr. MIT License."
      VALUE "OriginalFilename", "{file_name}"
      VALUE "ProductName", "Eyepatch"
      VALUE "ProductVersion", "{version}"
    END
  END
  BLOCK "VarFileInfo"
  BEGIN
    VALUE "Translation", 0x409, 1200
  END
END
"#,
        icon = file("eyepatch.ico"),
    );
    if let Some(manifest) = manifest {
        // 1 = CREATEPROCESS_MANIFEST_RESOURCE_ID, 24 = RT_MANIFEST.
        rc.push_str(&format!("\n1 24 \"{}\"\n", file(manifest)));
        if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
            // Ours is the only manifest: don't let the linker make another.
            println!("cargo:rustc-link-arg-bins=/MANIFEST:NO");
        }
    }
    let out = std::path::PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("eyepatch.rc");
    std::fs::write(&out, rc).unwrap();
    embed_resource::compile(&out, embed_resource::NONE).manifest_required().unwrap();
}
