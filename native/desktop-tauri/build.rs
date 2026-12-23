fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=objc/orbis_macos_speech.m");
        cc::Build::new()
            .file("objc/orbis_macos_speech.m")
            .flag("-fobjc-arc")
            .compile("orbis_macos_speech");
        println!("cargo:rustc-link-lib=framework=Foundation");
        println!("cargo:rustc-link-lib=framework=AVFoundation");
        println!("cargo:rustc-link-lib=framework=Speech");
        println!("cargo:rustc-link-lib=framework=CoreGraphics");
    }
    tauri_build::build();
}
