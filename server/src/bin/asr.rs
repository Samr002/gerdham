// Speech-to-text worker for meeting notes: gerdham-asr <model.tzf> <silero_vad.onnx> <lang> <audio.f32le (16 kHz mono)> [beam]
// Prints one JSON object per line: {"s":start_seconds,"e":end_seconds,"t":"text"}. Run as its own process so the API stays small,
// the worker can be niced and its memory is returned after each file. Engine: tinyasr (Apache-2.0).
use tinyasr::{Models, Transcription};

fn main() {
    let a: Vec<String> = std::env::args().collect();
    if a.len() < 5 { eprintln!("usage: gerdham-asr <model.tzf> <vad.onnx> <lang> <audio.f32le> [beam]"); std::process::exit(2); }
    let m = match Models::load_file(&a[1], &a[2]) { Ok(m) => m, Err(e) => { eprintln!("model: {e}"); std::process::exit(3); } };
    let beam: usize = a.get(5).and_then(|s| s.parse().ok()).unwrap_or(4);
    let raw = match std::fs::read(&a[4]) { Ok(r) => r, Err(e) => { eprintln!("audio: {e}"); std::process::exit(4); } };
    let mut tr = match Transcription::new(&m, &a[3], beam) { Ok(t) => t, Err(e) => { eprintln!("lang: {e}"); std::process::exit(5); } };
    for c in raw.chunks(4 * 16000) {
        let pcm: Vec<f32> = c.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
        tr.push(&pcm);
    }
    tr.finish();
    for words in tr.by_ref() {
        let (Some(f), Some(l)) = (words.first(), words.last()) else { continue };
        let mut text = String::new();
        for (i, w) in words.iter().enumerate() {
            if i > 0 && !w.join { text.push(' '); }
            text.push_str(&w.text);
        }
        println!("{}", serde_json::json!({ "s": f.start, "e": l.end, "t": text }));
    }
}
