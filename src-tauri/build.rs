use std::path::{Path, PathBuf};

fn main() {
    // 与 vite.config.ts 保持同一优先级和基准：HUB_LITE_OUT_DIR 覆盖默认缓存目录，
    // 相对路径以项目根（src-tauri 的上一级）解析，而不是 build.rs 所在的 src-tauri。
    let dist_dir = match std::env::var_os("HUB_LITE_OUT_DIR") {
        Some(raw) => {
            let path = PathBuf::from(raw);
            if path.is_absolute() {
                path
            } else {
                Path::new(env!("CARGO_MANIFEST_DIR"))
                    .parent()
                    .expect("src-tauri 必须位于项目根目录下")
                    .join(path)
            }
        }
        None => PathBuf::from("D:/codex/DesktopHub-work/desktophub-lite-dist"),
    };
    // 若只在 build.rs 里写死默认目录，用户改用 HUB_LITE_OUT_DIR 后 cargo 不会重新嵌入新产物。
    println!("cargo:rerun-if-changed={}", dist_dir.display());
    println!("cargo:rerun-if-env-changed=HUB_LITE_OUT_DIR");
    tauri_build::build()
}
