use std::time::Instant;
fn main(){
  let a: Vec<String> = std::env::args().collect();
  let bytes = std::fs::read(&a[1]).unwrap();
  let colors: usize = a.get(3).map(|s| s.parse().unwrap()).unwrap_or(3);
  let t0 = Instant::now();
  let src = jovector_core::decode(&bytes).unwrap();
  let full = jovector_core::prepare(&src, 1600);
  let p = jovector_core::Params{colors, ..Default::default()};
  let t1 = Instant::now();
  let tr = jovector_core::trace(&full, &p, 1.0/full.scale);
  let t2 = Instant::now();
  let proxy = jovector_core::prepare(&src, 512);
  let _ = jovector_core::trace(&proxy, &p, 1.0/proxy.scale);
  let t3 = Instant::now();
  std::fs::write(&a[2], jovector_core::to_svg(&tr, jovector_core::Naming::Index, None)).unwrap();
  eprintln!("{}x{} -> work {}x{} decode+prep {:?} trace {:?} proxy {:?}", src.width(), src.height(), full.width, full.height, t1-t0, t2-t1, t3-t2);
  for l in &tr.layers { eprintln!("  {} nodes {} area {} bg {}", l.hex, l.nodes, l.area, l.is_background); }
}
