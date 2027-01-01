fn main() {
    // Look for system libraries in System32 only. Otherwise a DLL someone left in Downloads would be
    // loaded by the portable app when it's run from there.
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        println!("cargo:rustc-link-arg-bins=/DEPENDENTLOADFLAG:0x800");
    }
    tauri_build::build()
}
