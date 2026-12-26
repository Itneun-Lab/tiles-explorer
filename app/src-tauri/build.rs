fn main() {
    // Re-embed the Windows .exe icon whenever icon.ico changes — otherwise
    // cargo skips recompiling and the taskbar keeps the stale embedded icon.
    println!("cargo:rerun-if-changed=icons/icon.ico");
    tauri_build::build()
}
