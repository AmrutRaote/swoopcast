//! Uploads straight to storage with signed URLs from the share server. Each
//! part is retried by itself, so a dropped connection only costs that part.
use crate::store::{err, Res};
use serde_json::{json, Value};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering::SeqCst};
use std::sync::Mutex;
use std::time::Duration;

const ATTEMPTS: u32 = 6;

enum Fail {
    /// The request itself is wrong, so trying again won't help.
    Final(String),
    Retry(String),
}

fn check(response: Result<ureq::http::Response<ureq::Body>, ureq::Error>, step: &str) -> Result<ureq::http::Response<ureq::Body>, Fail> {
    let mut r = response.map_err(|e| Fail::Retry(err(e)))?;
    match r.status().as_u16() {
        200..=299 => Ok(r),
        401 => Err(Fail::Final("The share server rejected the access token. Check it in Settings.".into())),
        413 => Err(Fail::Final("This video is larger than the share server allows.".into())),
        code => {
            let detail: String = r.body_mut().read_to_string().unwrap_or_default().chars().take(300).collect();
            let message = format!("{step} failed ({code}). {detail}");
            Err(if matches!(code, 408 | 429 | 500..) { Fail::Retry(message) } else { Fail::Final(message) })
        }
    }
}

fn retry<T>(progress: &(impl Fn(Value) + Sync), mut work: impl FnMut() -> Result<T, Fail>) -> Res<T> {
    for attempt in 1.. {
        match work() {
            Ok(v) => return Ok(v),
            Err(Fail::Final(m)) => return Err(m),
            Err(Fail::Retry(m)) if attempt >= ATTEMPTS => return Err(m),
            Err(Fail::Retry(reason)) => {
                progress(json!({"phase": "retrying", "attempt": attempt, "reason": reason}));
                std::thread::sleep(Duration::from_millis((600u64 << attempt).min(20_000)));
            }
        }
    }
    unreachable!()
}

pub fn upload(file: &Path, mut meta: Value, server: &str, token: &str, progress: impl Fn(Value) + Sync) -> Res<String> {
    let base = server.trim_end_matches('/');
    let auth = format!("Bearer {token}");
    let size = file.metadata().map_err(err)?.len();
    meta["size"] = size.into();
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .http_status_as_error(false)
        .timeout_global(Some(Duration::from_secs(300)))
        .tls_config(ureq::tls::TlsConfig::builder().provider(ureq::tls::TlsProvider::NativeTls).build())
        .build()
        .into();

    let plan: Value = retry(&progress, || {
        let sent = agent.post(format!("{base}/api/videos")).header("authorization", &auth).send_json(&meta);
        check(sent, "Starting the upload")?.body_mut().read_json().map_err(|e| Fail::Retry(err(e)))
    })?;
    let bad = "The share server sent an answer this version doesn’t understand.";
    let urls: Vec<&str> = plan["partUrls"].as_array().ok_or(bad)?.iter().filter_map(Value::as_str).collect();
    let part = plan["partSize"].as_u64().filter(|p| *p > 0).ok_or(bad)?;
    let (id, view) = (plan["id"].as_str().ok_or(bad)?, plan["viewUrl"].as_str().ok_or(bad)?);

    let (next, sent) = (AtomicUsize::new(0), AtomicU64::new(0));
    let etags = Mutex::new(vec![String::new(); urls.len()]);
    let worker = || -> Res {
        let mut source = File::open(file).map_err(err)?;
        loop {
            let i = next.fetch_add(1, SeqCst);
            let Some(url) = urls.get(i) else { return Ok(()) };
            let mut data = Vec::new();
            source.seek(SeekFrom::Start(i as u64 * part)).map_err(err)?;
            (&mut source).take(part).read_to_end(&mut data).map_err(err)?;
            let sent_part = retry(&progress, || {
                // Enough time for a part at 20 KB/s, or a slow connection would never finish one.
                let limit = Duration::from_secs(60 + data.len() as u64 / 20_000);
                let request = agent.put(*url).config().timeout_global(Some(limit)).build();
                let r = check(request.send(&data[..]), &format!("Uploading part {}", i + 1))?;
                let tag = r.headers().get("etag").and_then(|t| t.to_str().ok()).map(String::from);
                tag.ok_or_else(|| Fail::Final("Storage didn’t return an ETag.".into()))
            });
            // One part that can't be sent ends the upload, so the others needn't carry on.
            etags.lock().unwrap()[i] = sent_part.inspect_err(|_| next.store(urls.len(), SeqCst))?;
            let done = sent.fetch_add(data.len() as u64, SeqCst) + data.len() as u64;
            progress(json!({"phase": "uploading", "fraction": done as f64 / size as f64}));
        }
    };
    std::thread::scope(|s| {
        let workers: Vec<_> = (0..3).map(|_| s.spawn(&worker)).collect();
        workers.into_iter().try_for_each(|w| w.join().map_err(|_| "The upload crashed.".to_string())?)
    })?;

    let parts: Vec<Value> = etags.into_inner().unwrap().iter().enumerate().map(|(i, e)| json!({"partNumber": i + 1, "etag": e})).collect();
    retry(&progress, || {
        let sent = agent.post(format!("{base}/api/videos/{id}/complete")).header("authorization", &auth).send_json(json!({"parts": parts}));
        check(sent, "Finishing the upload").map(|_| ())
    })?;
    Ok(view.into())
}
