#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use base64::Engine;
use jovector_core as core;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Cursor;
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tauri::State;

struct Doc {
    proxy: core::Prepared,
    full: core::Prepared,
}

#[derive(Default)]
struct AppState {
    docs: Mutex<HashMap<u32, Arc<Doc>>>,
    next: Mutex<u32>,
}

#[derive(Serialize)]
struct DocInfo {
    id: u32,
    name: String,
    path: Option<String>,
    width: u32,
    height: u32,
    format: String,
    preview: String,
    photo: bool,
}

#[derive(Deserialize)]
struct TraceParams {
    colors: usize,
    detail: f64,
    noise: f64,
    smoothing: f64,
}

#[derive(Serialize)]
struct LayerOut {
    hex: String,
    d: String,
    nodes: usize,
    area: usize,
    is_background: bool,
}

#[derive(Serialize)]
struct TraceOut {
    width: usize,
    height: usize,
    ms: u128,
    full: bool,
    work_width: usize,
    work_height: usize,
    layers: Vec<LayerOut>,
}

/// Rough "is this a photo?" check: photos have thousands of distinct colors even when small.
fn looks_like_photo(src: &image::RgbaImage) -> bool {
    let small = image::imageops::resize(src, 128, 128, image::imageops::FilterType::Triangle);
    let mut seen = std::collections::HashSet::new();
    for p in small.pixels() {
        if p[3] < 128 { continue; }
        seen.insert(((p[0] as u32 >> 3) << 10) | ((p[1] as u32 >> 3) << 5) | (p[2] as u32 >> 3));
    }
    seen.len() > 2600
}

fn format_of(bytes: &[u8]) -> String {
    match image::guess_format(bytes) {
        Ok(image::ImageFormat::Png) => "PNG",
        Ok(image::ImageFormat::Jpeg) => "JPG",
        Ok(image::ImageFormat::WebP) => "WEBP",
        Ok(image::ImageFormat::Bmp) => "BMP",
        Ok(image::ImageFormat::Gif) => "GIF",
        _ => "image",
    }
    .to_string()
}

fn make_doc(state: &AppState, bytes: Vec<u8>, name: String, path: Option<String>) -> Result<DocInfo, String> {
    let src = core::decode(&bytes)?;
    let (w, h) = (src.width(), src.height());
    if w < 4 || h < 4 { return Err("That image is too small to trace.".into()); }
    let long = w.max(h);
    let full_target = if long < 1000 { 1000 } else { long.min(2000) };
    let full = core::prepare(&src, full_target);
    let proxy = core::prepare(&src, 512.min(full_target));
    let photo = looks_like_photo(&src);
    let mut png = Vec::new();
    image::DynamicImage::ImageRgba8(src)
        .write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png)
        .map_err(|e| e.to_string())?;
    let preview = format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(&png));
    let id = { let mut n = state.next.lock().unwrap(); *n += 1; *n };
    state.docs.lock().unwrap().insert(id, Arc::new(Doc { proxy, full }));
    Ok(DocInfo { id, name, path, width: w, height: h, format: format_of(&bytes), preview, photo })
}

#[tauri::command]
async fn open_path(path: String, state: State<'_, AppState>) -> Result<DocInfo, String> {
    let p = path.clone();
    let bytes = tauri::async_runtime::spawn_blocking(move || std::fs::read(&p))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|_| "Couldn't open that file.".to_string())?;
    let name = std::path::Path::new(&path).file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "image".into());
    make_doc(&state, bytes, name, Some(path))
}

#[tauri::command]
async fn open_bytes(name: String, b64: String, state: State<'_, AppState>) -> Result<DocInfo, String> {
    let bytes = base64::engine::general_purpose::STANDARD.decode(b64.as_bytes()).map_err(|e| e.to_string())?;
    make_doc(&state, bytes, name, None)
}

#[tauri::command]
async fn trace(id: u32, params: TraceParams, full: bool, state: State<'_, AppState>) -> Result<TraceOut, String> {
    let doc = state.docs.lock().unwrap().get(&id).cloned().ok_or("That tab is closed.")?;
    tauri::async_runtime::spawn_blocking(move || {
        let t0 = Instant::now();
        let prep = if full { &doc.full } else { &doc.proxy };
        let p = core::Params {
            colors: params.colors.clamp(1, 3),
            detail: params.detail,
            noise: params.noise,
            smoothing: params.smoothing,
            keep_background: true,
            palette: None,
        };
        let t = core::trace(prep, &p, 1.0 / prep.scale);
        TraceOut {
            width: t.width,
            height: t.height,
            ms: t0.elapsed().as_millis(),
            full,
            work_width: prep.width,
            work_height: prep.height,
            layers: t.layers.into_iter().map(|l| LayerOut { hex: l.hex, d: l.d, nodes: l.nodes, area: l.area, is_background: l.is_background }).collect(),
        }
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn close_doc(id: u32, state: State<'_, AppState>) {
    state.docs.lock().unwrap().remove(&id);
}

#[tauri::command]
async fn save_text(path: String, text: String) -> Result<(), String> {
    std::fs::write(&path, text).map_err(|e| format!("Couldn't save: {e}"))
}

#[tauri::command]
fn reveal(path: String) {
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("explorer").arg(format!("/select,{}", path)).spawn();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = path;
    }
}

#[tauri::command]
fn file_exists(path: String) -> bool {
    std::path::Path::new(&path).exists()
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![open_path, open_bytes, trace, close_doc, save_text, reveal, file_exists])
        .run(tauri::generate_context!())
        .expect("error while running JoVector");
}
