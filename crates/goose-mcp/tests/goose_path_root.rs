#![cfg(all(
    feature = "memory-server",
    feature = "autovisualiser",
    feature = "computer-controller"
))]

use std::path::Path;

use goose_mcp::{AutoVisualiserRouter, ComputerControllerServer, MemoryServer};

fn files_under(dir: &Path) -> Vec<String> {
    let mut found = Vec::new();
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            found.push(path.display().to_string());
            if path.is_dir() {
                found.extend(files_under(&path));
            }
        }
    }
    found
}

#[test]
fn built_in_servers_keep_their_files_under_goose_path_root() {
    let root = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    std::env::set_var("GOOSE_PATH_ROOT", root.path());
    std::env::set_var("HOME", home.path());
    std::env::remove_var("XDG_CONFIG_HOME");
    std::env::remove_var("XDG_CACHE_HOME");

    let memory = MemoryServer::new();
    memory
        .remember("", "places", "the shop is on Main St", &[], true, None)
        .unwrap();
    let _visualiser = AutoVisualiserRouter::new();
    let _controller = ComputerControllerServer::new();

    assert!(root.path().join("config/memory/places.txt").is_file());
    assert!(root.path().join("cache/autovisualiser").is_dir());
    assert!(root.path().join("cache/computer_controller").is_dir());
    assert_eq!(files_under(home.path()), Vec::<String>::new());
}
