#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if std::env::args().nth(1).as_deref() == Some("--folium-mcp-stdio") {
        std::process::exit(folium_lib::ai::mcp::run_stdio_mcp_bridge());
    }
    folium_lib::run()
}
