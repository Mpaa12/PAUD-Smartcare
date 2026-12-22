// PAUD SmartCare — Backend Rust (Axum) untuk Portal Ekspor/Sinkronisasi RDM
// -----------------------------------------------------------------------------
// Token RDM tidak pernah dikirim ke browser. Frontend hanya mengirim JWT Supabase,
// lalu backend yang memanggil RPC/Storage Supabase dan API RDM.

use anyhow::Result;
use axum::{
    extract::State,
    http::{
        header::{AUTHORIZATION, CONTENT_TYPE},
        HeaderMap, HeaderName, Method, StatusCode,
    },
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use dotenvy::dotenv;
use reqwest::Url;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::{env, net::SocketAddr, sync::Arc, time::{SystemTime, UNIX_EPOCH}};
use tower_http::cors::{Any, CorsLayer};
use tracing::{info, warn};
use webpush::{check_response, Client as WebPushClient, Keys, Subscription as WebPushSubscription, VapidKey};

const KOLOM_TEMPLATE: [&str; 11] = [
    "SEMESTER",
    "KELAS",
    "NIS",
    "NAMA_SISWA",
    "PERSENTASE_KEHADIRAN",
    "BB",
    "MB",
    "BSH",
    "BSB",
    "PREDIKAT_DOMINAN",
    "JUMLAH_MINGGU",
];

#[derive(Clone)]
struct Config {
    supabase_url: String,
    anon_key: String,
    service_key: String,
    rdm_api_url: Option<String>,
    rdm_api_token: Option<String>,
    bucket: String,
    app_url: String,
    vapid_private_key: Option<String>,
    vapid_subject: String,
}

impl Config {
    fn from_env() -> Result<Self> {
        Ok(Self {
            supabase_url: env::var("SUPABASE_URL")?.trim_end_matches('/').to_string(),
            anon_key: env::var("SUPABASE_ANON_KEY")?,
            service_key: env::var("SUPABASE_SERVICE_ROLE_KEY")?,
            rdm_api_url: env::var("RDM_API_URL").ok().filter(|s| !s.is_empty()),
            rdm_api_token: env::var("RDM_API_TOKEN").ok().filter(|s| !s.is_empty()),
            bucket: env::var("STORAGE_BUCKET").unwrap_or_else(|_| "rdm-exports".into()),
            app_url: env::var("APP_URL")
                .unwrap_or_else(|_| "http://localhost:5173".into())
                .trim_end_matches('/')
                .to_string(),
            vapid_private_key: env::var("VAPID_PRIVATE_KEY")
                .ok()
                .filter(|s| !s.is_empty()),
            vapid_subject: env::var("VAPID_SUBJECT")
                .unwrap_or_else(|_| "mailto:admin@paud.com".into()),
        })
    }
}

struct AppState {
    http: reqwest::Client,
    cfg: Config,
    push_client: Option<WebPushClient>,
}

struct ApiError {
    status: StatusCode,
    message: String,
    detail: Value,
}

impl ApiError {
    fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
            detail: Value::Null,
        }
    }

    fn with_detail(status: StatusCode, message: impl Into<String>, detail: Value) -> Self {
        Self {
            status,
            message: message.into(),
            detail,
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (
            self.status,
            Json(json!({
                "ok": false,
                "message": self.message,
                "detail": self.detail,
            })),
        )
            .into_response()
    }
}

type ApiResult<T> = Result<T, ApiError>;

#[derive(Debug, Deserialize)]
struct Payload {
    aksi: String,
    semester: String,
    #[serde(default)]
    kelas: String,
    #[serde(default)]
    mode: String,
    #[serde(default)]
    rows: Vec<Value>,
    #[serde(default)]
    overrides: Map<String, Value>,
}

#[derive(Debug, Deserialize)]
struct NotifikasiPayload {
    anak_id: String,
    #[serde(default)]
    judul: String,
    #[serde(default)]
    isi: String,
    #[serde(default)]
    url: String,
    #[serde(default)]
    jenis: String,
    #[serde(default)]
    periode_mulai: String,
    #[serde(default)]
    periode_selesai: String,
}

fn str_field(v: Option<&Value>) -> String {
    match v {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::Bool(b)) => b.to_string(),
        _ => String::new(),
    }
}

fn num_field(v: Option<&Value>) -> Option<f64> {
    match v {
        Some(Value::Number(n)) => n.as_f64(),
        Some(Value::String(s)) => s.trim().parse::<f64>().ok(),
        _ => None,
    }
}

fn int_field(row: &Value, key: &str) -> i64 {
    num_field(row.get(key)).unwrap_or(0.0) as i64
}

fn csv_escape(s: &str) -> String {
    if s.contains(',') || s.contains('"') || s.contains('\n') || s.contains('\r') {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

fn is_kelas_b(kelas: &str) -> bool {
    let k = kelas.trim().to_ascii_lowercase();
    k == "kelompok b" || k == "kelas b"
}

fn ke_template(row: &Value, semester: &str, kelas: &str) -> Value {
    let nama = str_field(row.get("nama_siswa"));
    let mut predikat = str_field(row.get("predikat_dominan"));
    if !["BB", "MB", "BSH", "BSB"].contains(&predikat.as_str()) {
        predikat = "BB".into();
    }

    json!({
        "SEMESTER": semester,
        "KELAS": kelas,
        "NIS": str_field(row.get("nisn")),
        "NAMA_SISWA": nama.trim(),
        "PERSENTASE_KEHADIRAN": format!("{:.2}", num_field(row.get("persentase_kehadiran")).unwrap_or(0.0)),
        "BB": int_field(row, "bb"),
        "MB": int_field(row, "mb"),
        "BSH": int_field(row, "bsh"),
        "BSB": int_field(row, "bsb"),
        "PREDIKAT_DOMINAN": predikat,
        "JUMLAH_MINGGU": int_field(row, "jumlah_minggu_tercatat"),
    })
}

fn build_csv(records: &[Value]) -> String {
    let mut out = String::from("\u{FEFF}");
    out.push_str(&KOLOM_TEMPLATE.join(","));
    out.push('\n');
    for rec in records {
        let baris = KOLOM_TEMPLATE
            .iter()
            .map(|k| csv_escape(&str_field(rec.get(*k))))
            .collect::<Vec<_>>()
            .join(",");
        out.push_str(&baris);
        out.push('\n');
    }
    out
}

fn validasi(rows: &[Value], kelas: &str) -> (Vec<Value>, bool) {
    let mut issues: Vec<Value> = Vec::new();

    if rows.is_empty() {
        issues.push(json!({
            "level": "error",
            "pesan": "Tidak ada baris rekap untuk dikirim."
        }));
    }

    if is_kelas_b(kelas) && rows.len() != 19 {
        issues.push(json!({
            "level": "warning",
            "pesan": format!(
                "Jumlah siswa {} {}, seharusnya 19. Lanjutkan hanya jika data memang berbeda.",
                kelas,
                rows.len()
            )
        }));
    }

    for (i, row) in rows.iter().enumerate() {
        let baris = i + 1;
        let nama = str_field(row.get("nama_siswa"));

        if nama.trim().is_empty() {
            issues.push(json!({
                "level": "error",
                "pesan": format!("Baris {}: nama siswa kosong.", baris)
            }));
        }
        if str_field(row.get("nisn")).trim().is_empty() {
            issues.push(json!({
                "level": "warning",
                "pesan": format!("Baris {} ({}): NISN kosong.", baris, nama)
            }));
        }
        if num_field(row.get("persentase_kehadiran")).is_none() {
            issues.push(json!({
                "level": "error",
                "pesan": format!("Baris {}: persentase kehadiran kosong/tidak valid.", baris)
            }));
        }
        let predikat = str_field(row.get("predikat_dominan"));
        if !["BB", "MB", "BSH", "BSB"].contains(&predikat.as_str()) {
            issues.push(json!({
                "level": "error",
                "pesan": format!("Baris {}: predikat dominan tidak valid.", baris)
            }));
        }
        let total = int_field(row, "bb")
            + int_field(row, "mb")
            + int_field(row, "bsh")
            + int_field(row, "bsb");
        if total <= 0 {
            issues.push(json!({
                "level": "warning",
                "pesan": format!("Baris {} ({}): belum ada nilai aspek tercatat.", baris, nama)
            }));
        }
    }

    let ada_error = issues
        .iter()
        .any(|x| x.get("level").and_then(|v| v.as_str()) == Some("error"));
    (issues, ada_error)
}

async fn user_id_dari_token(st: &AppState, headers: &HeaderMap) -> ApiResult<String> {
    let auth = headers
        .get(AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let token = auth.strip_prefix("Bearer ").unwrap_or("").trim();
    if token.is_empty() {
        return Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "Authorization bearer token wajib.",
        ));
    }

    let resp = st
        .http
        .get(format!("{}/auth/v1/user", st.cfg.supabase_url))
        .header(AUTHORIZATION, format!("Bearer {}", token))
        .header("apikey", &st.cfg.anon_key)
        .send()
        .await
        .map_err(|e| {
            ApiError::new(
                StatusCode::BAD_GATEWAY,
                format!("Gagal memverifikasi sesi: {}", e),
            )
        })?;

    if !resp.status().is_success() {
        return Err(ApiError::new(StatusCode::UNAUTHORIZED, "Sesi tidak valid."));
    }

    let user: Value = resp.json().await.map_err(|e| {
        ApiError::new(
            StatusCode::BAD_GATEWAY,
            format!("Gagal membaca data user: {}", e),
        )
    })?;

    let id = str_field(user.get("id"));
    if id.is_empty() {
        return Err(ApiError::new(StatusCode::UNAUTHORIZED, "Sesi tidak valid."));
    }
    info!(
        "Akun yang terdeteksi backend: {} ({})",
        str_field(user.get("email")),
        id
    );
    Ok(id)
}

async fn punya_role(st: &AppState, tabel: &str, user_id: &str) -> ApiResult<bool> {
    let mut url = Url::parse(&format!("{}/rest/v1/{}", st.cfg.supabase_url, tabel))
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    url.query_pairs_mut()
        .append_pair("select", "id")
        .append_pair("user_id", &format!("eq.{}", user_id));

    let resp = st
        .http
        .get(url)
        .header("apikey", &st.cfg.service_key)
        .header(AUTHORIZATION, format!("Bearer {}", st.cfg.service_key))
        .send()
        .await
        .map_err(|e| {
            ApiError::new(
                StatusCode::BAD_GATEWAY,
                format!("Gagal cek role: {}", e),
            )
        })?;

    let status = resp.status();
    let teks = resp.text().await.unwrap_or_default();

    if !status.is_success() {
        tracing::warn!(
            "Cek role {} gagal: HTTP {} — {}",
            tabel,
            status,
            teks.chars().take(300).collect::<String>()
        );
        return Ok(false);
    }

    let rows: Value = serde_json::from_str(&teks).unwrap_or(json!([]));
    Ok(rows.as_array().map(|a| !a.is_empty()).unwrap_or(false))
}

async fn autorisasi(st: &AppState, headers: &HeaderMap) -> ApiResult<String> {
    let user_id = user_id_dari_token(st, headers).await?;
    info!("User login terdeteksi: {}", user_id);

    let admin = punya_role(st, "admin", &user_id).await?;
    let guru = punya_role(st, "guru", &user_id).await?;
    info!("Hasil cek role — admin: {}, guru: {}", admin, guru);

    if !admin && !guru {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "Akses hanya untuk admin/guru.",
        ));
    }
    Ok(user_id)
}

async fn refresh_agregat(st: &AppState, semester: &str) -> ApiResult<i64> {
    let resp = st
        .http
        .post(format!(
            "{}/rest/v1/rpc/rdm_refresh_rekap",
            st.cfg.supabase_url
        ))
        .header("apikey", &st.cfg.service_key)
        .header(AUTHORIZATION, format!("Bearer {}", st.cfg.service_key))
        .header(CONTENT_TYPE, "application/json")
        .json(&json!({ "p_semester": semester }))
        .send()
        .await
        .map_err(|e| {
            ApiError::new(
                StatusCode::BAD_GATEWAY,
                format!("Gagal refresh agregat: {}", e),
            )
        })?;

    if !resp.status().is_success() {
        let detail = resp.text().await.unwrap_or_default();
        return Err(ApiError::with_detail(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Gagal refresh agregat.",
            json!({ "respons": detail.chars().take(500).collect::<String>() }),
        ));
    }

    let hasil: Value = resp.json().await.unwrap_or(json!(0));
    Ok(hasil.as_i64().unwrap_or(0))
}

async fn ambil_rekap(st: &AppState, semester: &str, kelas: &str) -> ApiResult<Vec<Value>> {
    let mut url = Url::parse(&format!(
        "{}/rest/v1/rdm_rekap_semester",
        st.cfg.supabase_url
    ))
    .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    {
        let mut q = url.query_pairs_mut();
        q.append_pair("semester", &format!("eq.{}", semester));
        if !kelas.is_empty() {
            q.append_pair("kelas", &format!("eq.{}", kelas));
        }
        q.append_pair("select", "*");
        q.append_pair("order", "nama_siswa.asc");
    }

    let resp = st
        .http
        .get(url)
        .header("apikey", &st.cfg.service_key)
        .header(AUTHORIZATION, format!("Bearer {}", st.cfg.service_key))
        .send()
        .await
        .map_err(|e| {
            ApiError::new(
                StatusCode::BAD_GATEWAY,
                format!("Gagal ambil rekap: {}", e),
            )
        })?;

    if !resp.status().is_success() {
        let detail = resp.text().await.unwrap_or_default();
        return Err(ApiError::with_detail(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Gagal ambil rekap.",
            json!({ "respons": detail.chars().take(500).collect::<String>() }),
        ));
    }

    let rows: Value = resp.json().await.unwrap_or(json!([]));
    Ok(rows.as_array().cloned().unwrap_or_default())
}

async fn tulis_log(st: &AppState, body: Value) {
    if let Err(e) = st
        .http
        .post(format!("{}/rest/v1/rdm_sync_log", st.cfg.supabase_url))
        .header("apikey", &st.cfg.service_key)
        .header(AUTHORIZATION, format!("Bearer {}", st.cfg.service_key))
        .header("Content-Type", "application/json")
        .header("Prefer", "return=minimal")
        .json(&body)
        .send()
        .await
    {
        tracing::warn!("Gagal menulis rdm_sync_log: {}", e);
    }
}

async fn buat_file_csv(
    st: &AppState,
    semester: &str,
    kelas: &str,
    csv: &str,
) -> ApiResult<(String, String)> {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    let nama_file = format!(
        "rdm-{}-{}-{}.csv",
        semester,
        kelas.replace(char::is_whitespace, "-"),
        ms
    );
    let path = format!("{}/{}", semester, nama_file);
    let base = &st.cfg.supabase_url;
    let bucket = &st.cfg.bucket;

    let upload = st
        .http
        .post(format!(
            "{}/storage/v1/object/{}/{}",
            base, bucket, path
        ))
        .header("apikey", &st.cfg.service_key)
        .header(AUTHORIZATION, format!("Bearer {}", st.cfg.service_key))
        .header(CONTENT_TYPE, "text/csv; charset=utf-8")
        .header("x-upsert", "false")
        .body(csv.to_string())
        .send()
        .await
        .map_err(|e| {
            ApiError::new(
                StatusCode::BAD_GATEWAY,
                format!("Gagal simpan CSV: {}", e),
            )
        })?;

    if !upload.status().is_success() {
        let detail = upload.text().await.unwrap_or_default();
        return Err(ApiError::with_detail(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Gagal simpan CSV ke Storage.",
            json!({ "respons": detail.chars().take(500).collect::<String>() }),
        ));
    }

    let tanda_tangan = st
        .http
        .post(format!(
            "{}/storage/v1/object/sign/{}/{}",
            base, bucket, path
        ))
        .header("apikey", &st.cfg.service_key)
        .header(AUTHORIZATION, format!("Bearer {}", st.cfg.service_key))
        .header(CONTENT_TYPE, "application/json")
        .json(&json!({ "expiresIn": 3600 }))
        .send()
        .await
        .map_err(|e| {
            ApiError::new(
                StatusCode::BAD_GATEWAY,
                format!("Gagal buat URL unduh: {}", e),
            )
        })?;

    if !tanda_tangan.status().is_success() {
        return Err(ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Gagal buat URL unduh.",
        ));
    }

    let hasil: Value = tanda_tangan.json().await.unwrap_or(json!({}));
    let signed = str_field(hasil.get("signedURL"));
    let url = if signed.starts_with("http") {
        signed
    } else {
        format!("{}/storage/v1{}", base, signed)
    };

    Ok((nama_file, url))
}

async fn rdm_sync(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(payload): Json<Payload>,
) -> ApiResult<Json<Value>> {
    let user_id = autorisasi(&st, &headers).await?;

    if payload.aksi == "refresh" || payload.aksi == "preview" {
        if payload.aksi == "refresh" {
            refresh_agregat(&st, &payload.semester).await?;
        }
        let rows = ambil_rekap(&st, &payload.semester, &payload.kelas).await?;
        return Ok(Json(json!({
            "ok": true,
            "aksi": payload.aksi,
            "jumlah": rows.len(),
            "rows": rows,
        })));
    }

    if payload.aksi != "kirim" {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "Aksi tidak dikenal."));
    }
    if payload.kelas.trim().is_empty() {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Field `kelas` wajib untuk kirim.",
        ));
    }

    let mut final_rows = payload.rows.clone();
    for row in &mut final_rows {
        let id = str_field(row.get("id_siswa"));
        if let Some(data_override) = payload.overrides.get(&id) {
            if let (Some(rmap), Some(omap)) = (row.as_object_mut(), data_override.as_object()) {
                for (k, v) in omap {
                    rmap.insert(k.clone(), v.clone());
                }
            }
        }
    }

    let (issues, ada_error) = validasi(&final_rows, &payload.kelas);
    let mode = if payload.mode == "api" { "api" } else { "file" };

    if ada_error {
        tulis_log(
            &st,
            json!({
                "semester": payload.semester,
                "kelas": payload.kelas,
                "mode": mode,
                "status": "gagal",
                "jumlah_siswa": final_rows.len(),
                "dibuat_oleh": user_id,
                "detail": { "issues": issues },
            }),
        )
        .await;
        return Err(ApiError::with_detail(
            StatusCode::UNPROCESSABLE_ENTITY,
            "Validasi gagal, lanjutkan di portal untuk perbaikan.",
            json!(issues),
        ));
    }

    let records: Vec<Value> = final_rows
        .iter()
        .map(|r| ke_template(r, &payload.semester, &payload.kelas))
        .collect();

    if mode == "api" {
        let (Some(api_url), Some(api_token)) =
            (&st.cfg.rdm_api_url, &st.cfg.rdm_api_token)
        else {
            tulis_log(
                &st,
                json!({
                    "semester": payload.semester,
                    "kelas": payload.kelas,
                    "mode": mode,
                    "status": "gagal",
                    "jumlah_siswa": records.len(),
                    "dibuat_oleh": user_id,
                    "detail": { "alasan": "RDM_API_URL / RDM_API_TOKEN belum diset" },
                }),
            )
            .await;
            return Err(ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "Kredensial RDM belum dikonfigurasi di server.",
            ));
        };

        let resp = st
            .http
            .post(api_url.as_str())
            .header(AUTHORIZATION, format!("Bearer {}", api_token))
            .header(CONTENT_TYPE, "application/json")
            .json(&json!({
                "semester": payload.semester,
                "kelas": payload.kelas,
                "records": records,
            }))
            .send()
            .await
            .map_err(|e| {
                ApiError::new(
                    StatusCode::BAD_GATEWAY,
                    format!("Gagal mengirim ke RDM: {}", e),
                )
            })?;

        let status = resp.status();
        let teks = resp.text().await.unwrap_or_default();
        if !status.is_success() {
            tulis_log(
                &st,
                json!({
                    "semester": payload.semester,
                    "kelas": payload.kelas,
                    "mode": mode,
                    "status": "gagal",
                    "jumlah_siswa": records.len(),
                    "dibuat_oleh": user_id,
                    "detail": {
                        "http_status": status.as_u16(),
                        "respons": teks.chars().take(500).collect::<String>()
                    },
                }),
            )
            .await;
            return Err(ApiError::with_detail(
                StatusCode::BAD_GATEWAY,
                "RDM menolak payload.",
                json!({ "status": status.as_u16(), "respons": teks.chars().take(500).collect::<String>() }),
            ));
        }

        tulis_log(
            &st,
            json!({
                "semester": payload.semester,
                "kelas": payload.kelas,
                "mode": mode,
                "status": "berhasil",
                "jumlah_siswa": records.len(),
                "dibuat_oleh": user_id,
                "detail": { "http_status": status.as_u16(), "warnings": issues },
            }),
        )
        .await;

        return Ok(Json(json!({
            "ok": true,
            "mode": "api",
            "jumlah": records.len(),
            "warnings": issues,
            "respons_rdm": teks.chars().take(500).collect::<String>(),
        })));
    }

    let csv = build_csv(&records);
    let (file, url) = buat_file_csv(&st, &payload.semester, &payload.kelas, &csv).await?;

    tulis_log(
        &st,
        json!({
            "semester": payload.semester,
            "kelas": payload.kelas,
            "mode": mode,
            "status": "berhasil",
            "jumlah_siswa": records.len(),
            "dibuat_oleh": user_id,
            "detail": { "path": format!("{}/{}", payload.semester, file), "warnings": issues },
        }),
    )
    .await;

    Ok(Json(json!({
        "ok": true,
        "mode": "file",
        "jumlah": records.len(),
        "warnings": issues,
        "file": file,
        "url": url,
        "expired_in": 3600,
    })))
}

// ---------------------------------------------------------------------------
// WEB PUSH — notifikasi laporan perkembangan ke orang tua
// ---------------------------------------------------------------------------
async fn ambil_json_tabel(
    st: &AppState,
    tabel: &str,
    query: Vec<(&str, String)>,
) -> ApiResult<Vec<Value>> {
    let mut url = Url::parse(&format!("{}/rest/v1/{}", st.cfg.supabase_url, tabel))
        .map_err(|e| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    {
        let mut pairs = url.query_pairs_mut();
        for (k, v) in query {
            pairs.append_pair(k, &v);
        }
    }

    let resp = st
        .http
        .get(url)
        .header("apikey", &st.cfg.service_key)
        .header(AUTHORIZATION, format!("Bearer {}", st.cfg.service_key))
        .send()
        .await
        .map_err(|e| ApiError::new(StatusCode::BAD_GATEWAY, e.to_string()))?;

    let status = resp.status();
    let teks = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        warn!("Gagal membaca {}: HTTP {} — {}", tabel, status, teks.chars().take(200).collect::<String>());
        return Err(ApiError::with_detail(
            StatusCode::BAD_GATEWAY,
            format!("Gagal membaca {}", tabel),
            json!({ "status": status.to_string() }),
        ));
    }

    serde_json::from_str(&teks)
        .map_err(|e| ApiError::new(StatusCode::BAD_GATEWAY, e.to_string()))
}

async fn hapus_subscription(st: &AppState, endpoint: &str) {
    let mut url = match Url::parse(&format!(
        "{}/rest/v1/notifikasi_subscription",
        st.cfg.supabase_url
    )) {
        Ok(u) => u,
        Err(_) => return,
    };
    url.query_pairs_mut()
        .append_pair("endpoint", &format!("eq.{}", endpoint));

    let _ = st
        .http
        .delete(url)
        .header("apikey", &st.cfg.service_key)
        .header(AUTHORIZATION, format!("Bearer {}", st.cfg.service_key))
        .send()
        .await;
}

async fn tulis_log_notifikasi(st: &AppState, baris: Vec<Value>) {
    let _ = st
        .http
        .post(format!(
            "{}/rest/v1/notifikasi_log",
            st.cfg.supabase_url
        ))
        .header("apikey", &st.cfg.service_key)
        .header(AUTHORIZATION, format!("Bearer {}", st.cfg.service_key))
        .header(CONTENT_TYPE, "application/json")
        .header("Prefer", "return=minimal")
        .json(&baris)
        .send()
        .await;
}

async fn notifikasi_laporan(
    State(st): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<NotifikasiPayload>,
) -> ApiResult<Json<Value>> {
    let dibuat_oleh = autorisasi(&st, &headers).await?;

    if body.anak_id.trim().is_empty() {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "anak_id wajib diisi."));
    }

    let push = match st.push_client.as_ref() {
        Some(c) => c,
        None => {
            return Err(ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "Web Push belum aktif. Periksa VAPID_PRIVATE_KEY di .env backend.",
            ))
        }
    };

    let ortu = ambil_json_tabel(
        &st,
        "ortu_anak",
        vec![
            ("select", "profile_id".to_string()),
            ("anak_id", format!("eq.{}", body.anak_id)),
        ],
    )
    .await?;

    let profile_ids: Vec<String> = ortu
        .iter()
        .map(|r| str_field(r.get("profile_id")))
        .filter(|s| !s.is_empty())
        .collect::<std::collections::HashSet<_>>()
        .into_iter()
        .collect();

    if profile_ids.is_empty() {
        return Ok(Json(json!({
            "ok": true,
            "jumlah_ortu": 0,
            "terkirim": 0,
            "pesan": "Tidak ada akun orang tua yang terhubung dengan anak ini."
        })));
    }

    let subscriptions = ambil_json_tabel(
        &st,
        "notifikasi_subscription",
        vec![
            ("select", "endpoint,p256dh,auth,profile_id".to_string()),
            ("profile_id", format!("in.({})", profile_ids.join(","))),
        ],
    )
    .await?;

    let judul = if body.judul.trim().is_empty() {
        "Laporan perkembangan baru"
    } else {
        body.judul.trim()
    };
    let isi = if body.isi.trim().is_empty() {
        "Guru telah mengirim laporan perkembangan anak. Buka aplikasi untuk melihatnya."
    } else {
        body.isi.trim()
    };
    let url = if body.url.trim().is_empty() {
        format!("{}/?tab=perkembangan", st.cfg.app_url)
    } else {
        body.url.trim().to_string()
    };

    let payload = json!({
        "title": judul,
        "body": isi,
        "icon": "/icon-animasi/icon-laporan.png",
        "badge": "/icon-animasi/icon-laporan.png",
        "tag": format!("laporan-{}", body.anak_id),
        "url": url,
        "data": { "url": url, "anak_id": body.anak_id }
    })
    .to_string();

    let mut terkirim = 0usize;
    let mut gagal = 0usize;
    let mut dihapus = 0usize;

    for row in &subscriptions {
        let endpoint = str_field(row.get("endpoint"));
        let p256dh = str_field(row.get("p256dh"));
        let auth = str_field(row.get("auth"));
        if endpoint.is_empty() || p256dh.is_empty() || auth.is_empty() {
            continue;
        }

        let sub = WebPushSubscription {
            endpoint: endpoint.clone(),
            keys: Keys { p256dh, auth },
        };
        if let Err(e) = sub.validate() {
            warn!("Subscription tidak valid, dilewati: {}", e);
            continue;
        }

        let request = match push.request(&sub, payload.as_bytes()) {
            Ok(r) => r,
            Err(e) => {
                warn!("Gagal menyiapkan push: {}", e);
                gagal += 1;
                continue;
            }
        };

        let request: reqwest::Request = match request.try_into() {
            Ok(r) => r,
            Err(e) => {
                warn!("Gagal membuat request push: {}", e.without_url());
                gagal += 1;
                continue;
            }
        };

        let resp = match st.http.execute(request).await {
            Ok(r) => r,
            Err(e) => {
                warn!("Gagal mengirim push: {}", e.without_url());
                gagal += 1;
                continue;
            }
        };

        let status = resp.status();
        let bytes = resp.bytes().await.unwrap_or_default();
        match check_response(status, &bytes) {
            Ok(()) => terkirim += 1,
            Err(e) => {
                warn!("Push ditolak: {}", e);
                if e.is_permanent() {
                    hapus_subscription(&st, &endpoint).await;
                    dihapus += 1;
                } else {
                    gagal += 1;
                }
            }
        }
    }

    let log_baris = profile_ids
        .iter()
        .map(|profile_id| {
            json!({
                "anak_id": body.anak_id,
                "profile_id": profile_id,
                "judul": judul,
                "isi": isi,
                "status": "terkirim",
                "dibuat_oleh": dibuat_oleh,
                "jenis": body.jenis,
                "periode_mulai": if body.periode_mulai.is_empty() { Value::Null } else { json!(body.periode_mulai) },
                "periode_selesai": if body.periode_selesai.is_empty() { Value::Null } else { json!(body.periode_selesai) },
                "jumlah_perangkat": subscriptions.len()
            })
        })
        .collect();
    tulis_log_notifikasi(&st, log_baris).await;

    info!(
        "Notifikasi laporan anak {} — terkirim {}, gagal {}, subscription dihapus {}",
        body.anak_id, terkirim, gagal, dihapus
    );

    Ok(Json(json!({
        "ok": true,
        "jumlah_ortu": profile_ids.len(),
        "jumlah_perangkat": subscriptions.len(),
        "terkirim": terkirim,
        "gagal": gagal,
        "dihapus": dihapus
    })))
}

#[tokio::main]
async fn main() -> Result<()> {
    dotenv().ok();
    tracing_subscriber::fmt::init();

    let cfg = Config::from_env()?;

    let tipe_service = if cfg.service_key.starts_with("sb_secret_") {
        "sb_secret (benar)"
    } else if cfg.service_key.starts_with("sb_publishable_") {
        "sb_publishable (SALAH — ini key anon/publishable)"
    } else {
        "service_role/legacy"
    };
    info!("Tipe SUPABASE_SERVICE_ROLE_KEY: {}", tipe_service);
    if cfg.service_key.starts_with("sb_publishable_") {
        tracing::warn!(
            "SUPABASE_SERVICE_ROLE_KEY terlihat seperti publishable key. Role check akan selalu gagal."
        );
    }

    let push_client = cfg.vapid_private_key.as_ref().and_then(|k| {
        match k.parse::<VapidKey>() {
            Ok(key) => match WebPushClient::new(key, cfg.vapid_subject.clone()) {
                Ok(client) => {
                    info!("Web Push VAPID aktif.");
                    Some(client)
                }
                Err(e) => {
                    warn!("Gagal inisialisasi Web Push: {}", e);
                    None
                }
            },
            Err(e) => {
                warn!("VAPID_PRIVATE_KEY tidak valid: {}", e);
                None
            }
        }
    });

    let state = Arc::new(AppState {
        http: reqwest::Client::new(),
        cfg,
        push_client,
    });

    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods([Method::POST, Method::OPTIONS])
        .allow_headers([
            AUTHORIZATION,
            CONTENT_TYPE,
            HeaderName::from_static("apikey"),
            HeaderName::from_static("x-client-info"),
        ]);

    let app = Router::new()
        .route("/healthz", get(|| async { "ok" }))
        .route("/rdm-sync", post(rdm_sync))
        .route("/notifikasi-laporan", post(notifikasi_laporan))
        .with_state(state)
        .layer(cors);

    let port: u16 = env::var("PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(8080);
    let addr = SocketAddr::from(([0, 0, 0, 0], port));
    let listener = tokio::net::TcpListener::bind(addr).await?;

    info!("RDM Rust backend siap di http://{}", addr);
    axum::serve(listener, app).await?;
    Ok(())
}
