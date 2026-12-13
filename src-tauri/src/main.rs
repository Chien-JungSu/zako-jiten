// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some("--uninstall-cleanup") {
        jp_smart_dictionary_lib::uninstall_cleanup(args.get(2).map(String::as_str).unwrap_or(""));
        return;
    }
    jp_smart_dictionary_lib::run()
}
