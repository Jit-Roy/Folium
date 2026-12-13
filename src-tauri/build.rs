fn main() {
    println!("cargo:rerun-if-changed=../assets/icons/app-icon.ico");
    tauri_build::build()
}
