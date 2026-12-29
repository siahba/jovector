//! JoVector core: flat-color quantization + per-color tracing with visioncortex (VTracer's engine).
//! Every output layer is traced from a disjoint pixel mask, so layers never overlap.

use std::fmt::Write as _;
use visioncortex::{BinaryImage, CompoundPathElement, PathSimplifyMode, PointF64};

#[derive(Clone, Debug)]
pub struct Params {
    /// 1..=3 foreground colors
    pub colors: usize,
    /// 0..=100 — higher keeps more corners and a tighter fit
    pub detail: f64,
    /// speckle size in source pixels (0..=16); blobs smaller than size² are merged away
    pub noise: f64,
    /// 0..=100 — higher = fewer nodes, softer curves
    pub smoothing: f64,
    /// also trace the background as its own layer
    pub keep_background: bool,
    /// optional fixed palette (sRGB) to snap the foreground colors to
    pub palette: Option<Vec<[u8; 3]>>,
}

impl Default for Params {
    fn default() -> Self {
        Params { colors: 3, detail: 72.0, noise: 4.0, smoothing: 35.0, keep_background: false, palette: None }
    }
}

#[derive(Clone, Debug)]
pub struct Layer {
    pub hex: String,
    pub rgb: [u8; 3],
    pub d: String,
    pub nodes: usize,
    pub area: usize,
    pub is_background: bool,
}

#[derive(Clone, Debug)]
pub struct Trace {
    pub width: usize,
    pub height: usize,
    pub layers: Vec<Layer>,
}

/// An RGBA image prepared for tracing (already resized to the working scale).
#[derive(Clone)]
pub struct Prepared {
    pub width: usize,
    pub height: usize,
    pub rgba: Vec<u8>,
    /// working pixels per source pixel
    pub scale: f64,
}

pub fn decode(bytes: &[u8]) -> Result<image::RgbaImage, String> {
    image::load_from_memory(bytes).map(|i| i.to_rgba8()).map_err(|e| format!("Couldn't read that image ({e})"))
}

/// Resize so the longest side is `target` (upscaling small art up to 4x, downscaling big art).
pub fn prepare(src: &image::RgbaImage, target: u32) -> Prepared {
    let (w, h) = (src.width(), src.height());
    let long = w.max(h).max(1) as f64;
    let mut s = target as f64 / long;
    if s > 4.0 { s = 4.0; }
    let (nw, nh) = (((w as f64 * s).round() as u32).max(1), ((h as f64 * s).round() as u32).max(1));
    let img = if (s - 1.0).abs() < 0.01 { src.clone() } else {
        let filter = if s > 1.0 { image::imageops::FilterType::CatmullRom } else { image::imageops::FilterType::Triangle };
        let r = image::imageops::resize(src, nw, nh, filter);
        // soften the original pixel grid so low-res art doesn't trace as staircases
        if s > 1.4 { image::imageops::blur(&r, (0.28 * s) as f32) } else { r }
    };
    Prepared { width: img.width() as usize, height: img.height() as usize, rgba: img.into_raw(), scale: s }
}

// ---------- color math (OKLab) ----------
fn srgb_to_lin(c: u8) -> f32 { let c = c as f32 / 255.0; if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) } }
fn lin_to_srgb(c: f32) -> u8 { let c = c.clamp(0.0, 1.0); let v = if c <= 0.0031308 { c * 12.92 } else { 1.055 * c.powf(1.0 / 2.4) - 0.055 }; (v * 255.0).round().clamp(0.0, 255.0) as u8 }
pub fn oklab(rgb: [u8; 3]) -> [f32; 3] {
    let (r, g, b) = (srgb_to_lin(rgb[0]), srgb_to_lin(rgb[1]), srgb_to_lin(rgb[2]));
    let l = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b).cbrt();
    let m = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b).cbrt();
    let s = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b).cbrt();
    [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
     1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
     0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s]
}
fn oklab_to_rgb(c: [f32; 3]) -> [u8; 3] {
    let l = (c[0] + 0.3963377774 * c[1] + 0.2158037573 * c[2]).powi(3);
    let m = (c[0] - 0.1055613458 * c[1] - 0.0638541728 * c[2]).powi(3);
    let s = (c[0] - 0.0894841775 * c[1] - 1.2914855480 * c[2]).powi(3);
    [lin_to_srgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
     lin_to_srgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
     lin_to_srgb(-0.0041960863 * l - 0.7034186168 * m + 1.7076147010 * s)]
}
#[inline] fn d2(a: &[f32; 3], b: &[f32; 3]) -> f32 { let (x, y, z) = (a[0] - b[0], a[1] - b[1], a[2] - b[2]); x * x + y * y + z * z }

/// Detect a solid background from the image border (or transparency).
fn detect_background(p: &Prepared, labs: &[[f32; 3]]) -> Option<[f32; 3]> {
    let (w, h) = (p.width, p.height);
    let mut border = Vec::new();
    for x in 0..w { border.push(x); border.push((h - 1) * w + x); }
    for y in 0..h { border.push(y * w); border.push(y * w + w - 1); }
    let opaque: Vec<usize> = border.iter().copied().filter(|&i| p.rgba[i * 4 + 3] >= 128).collect();
    if opaque.len() < border.len() / 2 { return None; } // transparent background: alpha handles it
    // mean of the most common border color (simple 2-pass mode)
    let mut best = (0usize, [0f32; 3]);
    for &i in opaque.iter().step_by((opaque.len() / 64).max(1)) {
        let c = labs[i];
        let n = opaque.iter().filter(|&&j| d2(&labs[j], &c) < 0.0016).count();
        if n > best.0 { best = (n, c); }
    }
    if (best.0 as f64) < opaque.len() as f64 * 0.6 { return None; }
    let (mut acc, mut n) = ([0f32; 3], 0f32);
    for &j in &opaque { if d2(&labs[j], &best.1) < 0.0025 { for k in 0..3 { acc[k] += labs[j][k]; } n += 1.0; } }
    Some([acc[0] / n, acc[1] / n, acc[2] / n])
}

/// Quantize to `k` foreground colors (+ background label). Returns (labels, centers, bg_label).
/// label 255 = transparent.
fn quantize(p: &Prepared, params: &Params) -> (Vec<u8>, Vec<[f32; 3]>, Option<u8>) {
    let n = p.width * p.height;
    let labs: Vec<[f32; 3]> = (0..n).map(|i| oklab([p.rgba[i * 4], p.rgba[i * 4 + 1], p.rgba[i * 4 + 2]])).collect();
    let bg = detect_background(p, &labs);
    let k = params.colors.clamp(1, 3);

    // sample foreground pixels (not transparent, not background)
    let bg_thresh = 0.0004; // ~0.02 OKLab: only near-exact background is excluded from sampling
    let is_fg = |i: usize| p.rgba[i * 4 + 3] >= 128 && bg.map_or(true, |b| d2(&labs[i], &b) > bg_thresh);
    let step = (n / 60000).max(1);
    let sample: Vec<[f32; 3]> = (0..n).step_by(step).filter(|&i| is_fg(i)).map(|i| labs[i]).collect();

    let mut centers: Vec<[f32; 3]> = if let Some(pal) = &params.palette {
        pal.iter().take(3).map(|c| oklab(*c)).collect()
    } else {
        kmeans(&sample, if k == 1 { 2 } else { k }, bg)
    };
    // 1 color = the "ink": keep the center farthest from the background (or the darkest),
    // the other center is assigned and then dropped so light areas become holes.
    let mut drop_label: Option<u8> = None;
    if k == 1 && params.palette.is_none() && centers.len() == 2 {
        let ink = match bg {
            Some(b) => if d2(&centers[0], &b) >= d2(&centers[1], &b) { 0 } else { 1 },
            None => if centers[0][0] <= centers[1][0] { 0 } else { 1 },
        };
        drop_label = Some(1 - ink as u8);
    }
    if centers.is_empty() { centers.push([0.0, 0.0, 0.0]); }
    let bg_label = bg.map(|b| { centers.push(b); (centers.len() - 1) as u8 });

    let nc = centers.len();
    const UNSURE: u8 = 254;
    // A pixel is "unsure" when it looks like an anti-aliased blend of two OTHER colors
    // (e.g. a teal/cream edge that happens to sit near amber). Those get grown from neighbours.
    let assign = |centers: &Vec<[f32; 3]>, labels: &mut Vec<u8>| {
        for i in 0..n {
            if p.rgba[i * 4 + 3] < 128 { labels[i] = 255; continue; }
            let px = &labs[i];
            let mut bi = 0; let mut bd = f32::MAX;
            for (ci, c) in centers.iter().enumerate() { let dd = d2(px, c); if dd < bd { bd = dd; bi = ci; } }
            let mut unsure = false;
            'pairs: for b in 0..centers.len() { for c in (b + 1)..centers.len() {
                if b == bi || c == bi { continue; }
                let (pb, pc) = (&centers[b], &centers[c]);
                let seg = [pc[0] - pb[0], pc[1] - pb[1], pc[2] - pb[2]];
                let len2 = seg[0] * seg[0] + seg[1] * seg[1] + seg[2] * seg[2];
                if len2 <= 1e-9 { continue; }
                let t = ((px[0] - pb[0]) * seg[0] + (px[1] - pb[1]) * seg[1] + (px[2] - pb[2]) * seg[2]) / len2;
                if !(0.2..=0.8).contains(&t) { continue; }
                let q = [pb[0] + seg[0] * t, pb[1] + seg[1] * t, pb[2] + seg[2] * t];
                if d2(px, &q) < bd * 0.5 { unsure = true; break 'pairs; }
            } }
            labels[i] = if unsure { UNSURE } else { bi as u8 };
        }
    };
    let mut labels = vec![255u8; n];
    assign(&centers, &mut labels);
    // layer colors come from confident (core) pixels only, so blurred edges don't muddy them
    if params.palette.is_none() {
        let mut acc = vec![[0f64; 4]; nc];
        for i in 0..n { let l = labels[i]; if (l as usize) < nc { let a = &mut acc[l as usize]; for c in 0..3 { a[c] += labs[i][c] as f64; } a[3] += 1.0; } }
        for (ci, a) in acc.iter().enumerate() { if a[3] > 0.0 && Some(ci as u8) != bg_label { centers[ci] = [(a[0] / a[3]) as f32, (a[1] / a[3]) as f32, (a[2] / a[3]) as f32]; } }
        assign(&centers, &mut labels);
    }
    // grow confident regions into the uncertain anti-aliased edge pixels
    let (w, h) = (p.width, p.height);
    for _ in 0..64 {
        let src = labels.clone();
        let mut changed = 0usize; let mut left = 0usize;
        for i in 0..n {
            if src[i] != UNSURE { continue; }
            let (x, y) = (i % w, i / w);
            let mut votes = [0u8; 256];
            for (dx, dy) in [(-1i32, 0i32), (1, 0), (0, -1), (0, 1), (-1, -1), (1, -1), (-1, 1), (1, 1)] {
                let (xx, yy) = (x as i32 + dx, y as i32 + dy);
                if xx < 0 || yy < 0 || xx >= w as i32 || yy >= h as i32 { continue; }
                let l = src[yy as usize * w + xx as usize];
                if l != UNSURE { votes[l as usize] += 1; }
            }
            // prefer the neighbour label whose color is closest, among labels present
            let mut best: Option<(u8, f32)> = None;
            for (l, &v) in votes.iter().enumerate() {
                if v == 0 { continue; }
                let dist = if l < nc { d2(&labs[i], &centers[l]) } else { 1.0 };
                let score = dist / (1.0 + 0.15 * v as f32);
                if best.map_or(true, |b| score < b.1) { best = Some((l as u8, score)); }
            }
            if let Some((l, _)) = best { labels[i] = l; changed += 1; } else { left += 1; }
        }
        if left == 0 || changed == 0 { break; }
    }
    for l in labels.iter_mut() { if *l == UNSURE { *l = 255; } }
    // background only counts where it touches the image edge; enclosed "background-colored"
    // areas (white text inside a badge) go to the nearest foreground color instead.
    if let Some(bl) = bg_label {
        let mut reach = vec![false; n];
        let mut st: Vec<usize> = Vec::new();
        for x in 0..w { st.push(x); st.push((h - 1) * w + x); }
        for y in 0..h { st.push(y * w); st.push(y * w + w - 1); }
        let bgc = centers[bl as usize];
        // flood only through near-exact background so thin dark outlines can't leak
        while let Some(i) = st.pop() {
            if reach[i] { continue; }
            let ok = labels[i] == 255 || (labels[i] == bl && d2(&labs[i], &bgc) < 0.0008);
            if !ok { continue; }
            reach[i] = true;
            let (x, y) = (i % w, i / w);
            if x > 0 { st.push(i - 1); } if x + 1 < w { st.push(i + 1); } if y > 0 { st.push(i - w); } if y + 1 < h { st.push(i + w); }
        }
        // then let the background swallow its own anti-aliased fringe (a few px)
        let rounds = (p.scale.max(1.0) * 1.25).ceil() as usize + 1;
        // a fringe pixel is a blend of the background and some other color than its own label
        let fringe = |i: usize, own: u8| -> bool {
            let px = &labs[i];
            let dn = if (own as usize) < centers.len() { d2(px, &centers[own as usize]) } else { return false };
            for (ci, c) in centers.iter().enumerate() {
                if ci as u8 == own || ci as u8 == bl { continue; }
                let seg = [c[0] - bgc[0], c[1] - bgc[1], c[2] - bgc[2]];
                let len2 = seg[0] * seg[0] + seg[1] * seg[1] + seg[2] * seg[2];
                if len2 < 1e-9 { continue; }
                let t = ((px[0] - bgc[0]) * seg[0] + (px[1] - bgc[1]) * seg[1] + (px[2] - bgc[2]) * seg[2]) / len2;
                if !(0.0..=0.6).contains(&t) { continue; }
                let q = [bgc[0] + seg[0] * t, bgc[1] + seg[1] * t, bgc[2] + seg[2] * t];
                if d2(px, &q) < dn * 0.6 { return true; }
            }
            false
        };
        for _ in 0..rounds {
            let prev = reach.clone();
            for i in 0..n {
                if prev[i] { continue; }
                if labels[i] != bl && !fringe(i, labels[i]) { continue; }
                let (x, y) = (i % w, i / w);
                if (x > 0 && prev[i - 1]) || (x + 1 < w && prev[i + 1]) || (y > 0 && prev[i - w]) || (y + 1 < h && prev[i + w]) { reach[i] = true; }
            }
        }
        for i in 0..n { if reach[i] && labels[i] != 255 { labels[i] = bl; } }
        for i in 0..n {
            if labels[i] == bl && !reach[i] {
                let mut bi = labels[i]; let mut bd = f32::MAX;
                for (ci, c) in centers.iter().enumerate() { if ci as u8 == bl { continue; } let dd = d2(&labs[i], c); if dd < bd { bd = dd; bi = ci as u8; } }
                labels[i] = bi;
            }
        }
    }
    if let Some(dl) = drop_label { for l in labels.iter_mut() { if *l == dl { *l = 255; } } }
    (labels, centers, bg_label)
}

fn kmeans(sample: &[[f32; 3]], k: usize, bg: Option<[f32; 3]>) -> Vec<[f32; 3]> {
    if sample.is_empty() { return vec![]; }
    // deterministic k-means++: start with the color farthest from background (or the darkest)
    let mut centers: Vec<[f32; 3]> = Vec::new();
    let first = match bg {
        Some(b) => *sample.iter().max_by(|a, c| d2(a, &b).partial_cmp(&d2(c, &b)).unwrap()).unwrap(),
        None => *sample.iter().min_by(|a, c| a[0].partial_cmp(&c[0]).unwrap()).unwrap(),
    };
    centers.push(first);
    while centers.len() < k {
        let far = sample.iter().max_by(|a, c| {
            let da = centers.iter().map(|z| d2(a, z)).fold(f32::MAX, f32::min);
            let dc = centers.iter().map(|z| d2(c, z)).fold(f32::MAX, f32::min);
            da.partial_cmp(&dc).unwrap()
        }).unwrap();
        // ignore colors that are basically the same (fewer real colors than asked)
        let dmin = centers.iter().map(|z| d2(far, z)).fold(f32::MAX, f32::min);
        if dmin < 0.0009 { break; }
        centers.push(*far);
    }
    for _ in 0..14 {
        let mut acc = vec![[0f64; 4]; centers.len()];
        for s in sample {
            let mut bi = 0; let mut bd = f32::MAX;
            for (ci, c) in centers.iter().enumerate() { let dd = d2(s, c); if dd < bd { bd = dd; bi = ci; } }
            let a = &mut acc[bi]; for c in 0..3 { a[c] += s[c] as f64; } a[3] += 1.0;
        }
        for (ci, a) in acc.iter().enumerate() { if a[3] > 0.0 { centers[ci] = [(a[0] / a[3]) as f32, (a[1] / a[3]) as f32, (a[2] / a[3]) as f32]; } }
    }
    centers
}

/// Merge connected regions smaller than `min_area` into their most common neighbour label.
fn despeckle(labels: &mut [u8], w: usize, h: usize, min_area: usize) {
    if min_area <= 1 { return; }
    let n = w * h;
    let mut comp = vec![u32::MAX; n];
    let mut stack = Vec::new();
    let mut members = Vec::new();
    for start in 0..n {
        if comp[start] != u32::MAX { continue; }
        let lab = labels[start];
        comp[start] = start as u32; stack.push(start); members.clear();
        let mut neigh = [0usize; 256];
        while let Some(i) = stack.pop() {
            members.push(i);
            let (x, y) = (i % w, i / w);
            let mut visit = |j: usize| {
                if labels[j] == lab { if comp[j] == u32::MAX { comp[j] = start as u32; stack.push(j); } } else { neigh[labels[j] as usize] += 1; }
            };
            if x > 0 { visit(i - 1); } if x + 1 < w { visit(i + 1); } if y > 0 { visit(i - w); } if y + 1 < h { visit(i + w); }
        }
        if members.len() < min_area {
            if let Some((best, &cnt)) = neigh.iter().enumerate().max_by_key(|(_, c)| **c) {
                if cnt > 0 { for &m in &members { labels[m] = best as u8; } }
            }
        }
    }
}

/// 3x3 majority filter on the label map: rounds off pixel stair-steps and 1px spurs.
fn majority(labels: &mut Vec<u8>, w: usize, h: usize) {
    if w < 3 || h < 3 { return; }
    let src = labels.clone();
    for y in 1..h - 1 {
        for x in 1..w - 1 {
            let i = y * w + x;
            let mut cnt: [(u8, u8); 9] = [(0, 0); 9];
            let mut n = 0;
            for dy in 0..3 { for dx in 0..3 {
                let l = src[(y + dy - 1) * w + x + dx - 1];
                if let Some(e) = cnt[..n].iter_mut().find(|e| e.0 == l) { e.1 += 1; } else { cnt[n] = (l, 1); n += 1; }
            } }
            let best = cnt[..n].iter().max_by_key(|e| e.1).unwrap();
            if best.0 != src[i] && best.1 >= 5 { labels[i] = best.0; }
        }
    }
}

fn fmt_num(s: &mut String, v: f64) {
    let r = (v * 100.0).round() / 100.0;
    if r == r.trunc() { let _ = write!(s, "{}", r as i64); } else { let _ = write!(s, "{}", r); }
}
fn pt(s: &mut String, p: &PointF64, k: f64) { fmt_num(s, p.x * k); s.push(' '); fmt_num(s, p.y * k); }

/// Trace a prepared image. Output coordinates are scaled by `out_scale` (e.g. back to source pixels).
pub fn trace(p: &Prepared, params: &Params, out_scale: f64) -> Trace {
    let (w, h) = (p.width, p.height);
    let (mut labels, centers, bg_label) = quantize(p, params);
    dbg_labels("q", &labels, w, h);
    // noise slider is in source pixels; convert to working pixels
    let sp = (params.noise * p.scale).round() as usize;
    despeckle(&mut labels, w, h, (sp * sp).max(1));
    let passes = 1 + (params.smoothing / 34.0) as usize;
    dbg_labels("d", &labels, w, h);
    for _ in 0..passes { majority(&mut labels, w, h); }
    dbg_labels("m", &labels, w, h);

    let detail = params.detail.clamp(0.0, 100.0);
    let smooth = params.smoothing.clamp(0.0, 100.0);
    let corner = (135.0 - detail * 1.05).to_radians();        // 72 -> ~59°
    let seg_len = (3.5 + smooth * 0.09) * p.scale.max(1.0).sqrt(); // 35 -> ~6.7
    let splice = (25.0 + smooth * 0.55).to_radians();
    let max_iter = 10;
    let mode = if smooth < 1.0 && detail > 99.0 { PathSimplifyMode::Polygon } else { PathSimplifyMode::Spline };

    let mut layers = Vec::new();
    for (ci, c) in centers.iter().enumerate() {
        let is_bg = Some(ci as u8) == bg_label;
        if is_bg && !params.keep_background { continue; }
        let mut bin = BinaryImage::new_w_h(w, h);
        let mut area = 0;
        for i in 0..w * h { if labels[i] == ci as u8 { bin.set_pixel(i % w, i / w, true); area += 1; } }
        if area == 0 { continue; }
        let clusters = bin.to_clusters(false);
        let mut d = String::new();
        let mut nodes = 0;
        for k in 0..clusters.len() {
            let cl = clusters.get_cluster(k);
            if cl.size() == 0 { continue; }
            let cp = cl.to_compound_path(mode, corner, seg_len, max_iter, splice);
            for el in cp.paths.iter() {
                match el {
                    CompoundPathElement::Spline(s) => {
                        if s.points.len() < 4 { continue; }
                        d.push('M'); pt(&mut d, &s.points[0], out_scale); nodes += 1;
                        let mut i = 1;
                        while i + 2 < s.points.len() {
                            d.push('C'); pt(&mut d, &s.points[i], out_scale); d.push(' '); pt(&mut d, &s.points[i + 1], out_scale); d.push(' '); pt(&mut d, &s.points[i + 2], out_scale);
                            nodes += 1; i += 3;
                        }
                        d.push('Z'); nodes -= 1; // closing point duplicates the start
                    }
                    CompoundPathElement::PathF64(pf) => {
                        if pf.path.len() < 3 { continue; }
                        for (j, q) in pf.path.iter().enumerate() { d.push(if j == 0 { 'M' } else { 'L' }); pt(&mut d, q, out_scale); }
                        d.push('Z'); nodes += pf.path.len();
                    }
                    CompoundPathElement::PathI32(pi) => {
                        if pi.path.len() < 3 { continue; }
                        for (j, q) in pi.path.iter().enumerate() { d.push(if j == 0 { 'M' } else { 'L' }); pt(&mut d, &PointF64::new(q.x as f64, q.y as f64), out_scale); }
                        d.push('Z'); nodes += pi.path.len();
                    }
                }
            }
        }
        if d.is_empty() { continue; }
        let rgb = oklab_to_rgb(*c);
        layers.push(Layer { hex: format!("#{:02X}{:02X}{:02X}", rgb[0], rgb[1], rgb[2]), rgb, d, nodes, area, is_background: is_bg });
    }
    // background first (bottom), then biggest area first
    layers.sort_by(|a, b| b.is_background.cmp(&a.is_background).then(b.area.cmp(&a.area)));
    Trace { width: ((w as f64) * out_scale).round() as usize, height: ((h as f64) * out_scale).round() as usize, layers }
}

#[derive(Clone, Copy, PartialEq)]
pub enum Naming { Index, Hex }

/// Build the export SVG. Each color is one flat <path> inside a named <g>; no clip paths, no masks.
pub fn to_svg(t: &Trace, naming: Naming, custom: Option<&[String]>) -> String {
    let mut s = String::new();
    let _ = write!(s, "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 {} {}\" width=\"{}\" height=\"{}\">\n", t.width, t.height, t.width, t.height);
    let mut idx = 0;
    for l in t.layers.iter() {
        let id = if l.is_background { "background".to_string() } else {
            idx += 1;
            if let Some(names) = custom { names.get(idx - 1).cloned().unwrap_or(format!("color-{idx}")) }
            else if naming == Naming::Hex { format!("c-{}", &l.hex[1..].to_lowercase()) } else { format!("color-{idx}") }
        };
        let _ = write!(s, "  <g id=\"{}\" fill=\"{}\">\n    <path d=\"{}\"/>\n  </g>\n", xml_id(&id), l.hex, l.d);
    }
    s.push_str("</svg>\n");
    s
}

fn xml_id(s: &str) -> String {
    let mut o: String = s.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' }).collect();
    if o.is_empty() || o.chars().next().unwrap().is_ascii_digit() { o.insert_str(0, "c-"); }
    o
}

fn dbg_labels(tag: &str, l: &[u8], w: usize, h: usize) {
    if std::env::var("JV_DEBUG").is_err() { return; }
    let pal = [[16u8,76,92],[240,200,120],[250,240,230],[255,0,0]];
    let mut img = image::RgbImage::new(w as u32, h as u32);
    for i in 0..w*h { let c = match l[i] { 255 => [120,120,120], 254 => [255,0,255], k => pal[(k as usize).min(3)] }; img.put_pixel((i%w) as u32,(i/w) as u32,image::Rgb(c)); }
    let _ = img.save(format!("/tmp/dbg_{tag}.png"));
}
