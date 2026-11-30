//! 自建应用发布服务（DownloadCenter）客户端灰度增量更新引擎。
//!
//! 协议完全对齐 DownloadCenter v0.2：
//! - 匿名确定性灰度分组：`cohort = u32::from_be_bytes(sha256("easy-md:" + uuid)[0..4]) % 100`
//! - 轻量检查：`GET /v1/check/easy-md/windows-x64/<channel>?current_version=<ver>&cohort=<0..99>`
//! - 块级增量更新：FastCDC（min=64KB, max=1MB, mask=0x3ffff, GEAR 表一致）本地复用未变分块，
//!   仅拉取缺失块 `GET /v1/blobs/<sha256>`，逐块+整文件 SHA-256 校验后原子替换并重启。
//! - 隐私与数据边界：匿名 UUID 与缓存仅存 `%APPDATA%/com.easymd.app/`，绝不写入 vault。

use crate::config;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::LazyLock;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

pub const APP_ID: &str = "easy-md";
pub const PLATFORM: &str = "windows-x64";
pub const DEFAULT_BASE_URL: &str = "https://www.clblog.online/dl";

const MIN_CHUNK: usize = 65_536;
const MAX_CHUNK: usize = 1024 * 1024;
const CDC_MASK: u64 = 0x3ffff;

static GEAR: LazyLock<[u64; 256]> = LazyLock::new(|| {
    let mut table = [0u64; 256];
    for i in 0..256usize {
        let d = Sha256::digest([i as u8]);
        table[i] = u64::from_be_bytes([d[0], d[1], d[2], d[3], d[4], d[5], d[6], d[7]]);
    }
    table
});

// ---------------- 数据结构 ----------------

#[derive(Serialize, Clone)]
pub struct UpdateClientInfo {
    pub current_version: String,
    pub app_id: String,
    pub platform: String,
    pub channel: String,
    pub cohort: u32,
    pub base_url: String,
    pub auto_check: bool,
}

#[derive(Serialize, Clone)]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub channel: String,
    pub cohort: u32,
    pub rollout_percent: u32,
    pub eligible: bool,
    pub has_update: bool,
    pub notes: String,
    pub published_at: String,
    pub total_size: u64,
    pub manifest_path: String,
    pub installer_url: Option<String>,
}

#[derive(Serialize, Clone)]
pub struct UpdateProgressPayload {
    /// scanning | downloading | verifying | applying
    pub phase: String,
    pub done: usize,
    pub total: usize,
    pub downloaded_bytes: u64,
    pub reused_bytes: u64,
    pub total_bytes: u64,
    pub percent: u8,
}

#[derive(Serialize, Clone)]
pub struct UpdateApplyResult {
    /// incremental_restart | manual_installer
    pub mode: String,
    pub version: String,
    pub downloaded_bytes: u64,
    pub reused_bytes: u64,
    pub total_bytes: u64,
    pub installer_url: Option<String>,
}

#[derive(Deserialize)]
struct ServerCheckResp {
    latest_version: String,
    #[serde(default = "default_rollout")]
    rollout_percent: u32,
    #[serde(default)]
    eligible: bool,
    #[serde(default)]
    has_update: bool,
    #[serde(default)]
    notes: String,
    #[serde(default)]
    published_at: String,
    #[serde(default)]
    total_size: u64,
    #[serde(default)]
    manifest_path: String,
    #[serde(default)]
    installer_path: Option<String>,
}

fn default_rollout() -> u32 {
    100
}

#[derive(Deserialize)]
struct ManifestChunk {
    sha256: String,
    size: u64,
}

#[derive(Deserialize)]
struct ManifestFile {
    path: String,
    size: u64,
    sha256: String,
    chunks: Vec<ManifestChunk>,
}

#[derive(Deserialize)]
struct ReleaseManifest {
    schema: u32,
    app: String,
    platform: String,
    channel: String,
    version: String,
    files: Vec<ManifestFile>,
}

// ---------------- 核心纯函数（与 DownloadCenter protocol.py 字节级对齐） ----------------

pub fn sha256_hex(data: &[u8]) -> String {
    let d = Sha256::digest(data);
    let mut s = String::with_capacity(64);
    for b in d {
        use std::fmt::Write;
        let _ = write!(&mut s, "{:02x}", b);
    }
    s
}

/// 确定性匿名灰度分组（0..99），与 downloadcenter.protocol.cohort_bucket 完全一致
pub fn cohort_bucket(app: &str, client_id: &str) -> u32 {
    let input = format!("{}:{}", app, client_id);
    let raw = Sha256::digest(input.as_bytes());
    let num = u32::from_be_bytes([raw[0], raw[1], raw[2], raw[3]]);
    num % 100
}

/// FastCDC 内容定义分块，与 downloadcenter.protocol.chunks 切分点逐字节一致
pub fn fastcdc_chunks<R: Read>(mut reader: R, mut on_chunk: impl FnMut(&[u8])) -> std::io::Result<()> {
    let gear = &*GEAR;
    let mut read_buf = vec![0u8; MAX_CHUNK];
    let mut chunk_buf: Vec<u8> = Vec::with_capacity(MAX_CHUNK);
    let mut rolling: u64 = 0;

    loop {
        let n = reader.read(&mut read_buf)?;
        if n == 0 {
            break;
        }
        for &byte in &read_buf[..n] {
            chunk_buf.push(byte);
            rolling = rolling.wrapping_shl(1).wrapping_add(gear[byte as usize]);
            if chunk_buf.len() >= MIN_CHUNK && ((rolling & CDC_MASK) == 0 || chunk_buf.len() >= MAX_CHUNK) {
                on_chunk(&chunk_buf);
                chunk_buf.clear();
                rolling = 0;
            }
        }
    }
    if !chunk_buf.is_empty() {
        on_chunk(&chunk_buf);
    }
    Ok(())
}

fn is_valid_hex_sha256(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn normalize_channel(raw: &str) -> &'static str {
    match raw.trim().to_lowercase().as_str() {
        "beta" => "beta",
        "alpha" => "alpha",
        _ => "stable",
    }
}

fn validated_base_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    let url = if trimmed.is_empty() {
        DEFAULT_BASE_URL
    } else {
        trimmed
    };
    let is_https = url.starts_with("https://");
    let is_loopback = url.starts_with("http://127.0.0.1:") || url.starts_with("http://localhost:");
    if !is_https && !is_loopback {
        return Err("更新服务地址必须使用 HTTPS".into());
    }
    Ok(url.to_string())
}

fn validate_safe_rel_path(rel: &str) -> Result<(), String> {
    if rel.is_empty() || rel.len() > 240 || rel.contains('\\') {
        return Err(format!("非法清单路径：{}", rel));
    }
    let p = Path::new(rel);
    if p.is_absolute() {
        return Err(format!("禁止绝对路径：{}", rel));
    }
    for c in p.components() {
        match c {
            Component::Normal(seg) => {
                let s = seg.to_string_lossy();
                if s.starts_with(".update-") || s.ends_with(' ') || s.ends_with('.') {
                    return Err(format!("保留或非法路径段：{}", rel));
                }
            }
            _ => return Err(format!("路径越界：{}", rel)),
        }
    }
    Ok(())
}

fn validate_manifest(m: &ReleaseManifest, expected_channel: &str) -> Result<HashMap<String, u64>, String> {
    if m.schema != 1 {
        return Err(format!("不支持的更新清单版本：{}", m.schema));
    }
    if m.app != APP_ID || m.platform != PLATFORM || m.channel != expected_channel {
        return Err("更新清单与当前应用/平台/通道不匹配".into());
    }
    if m.files.is_empty() || m.files.len() > 10_000 {
        return Err("更新清单文件列表异常".into());
    }
    let mut refs: HashMap<String, u64> = HashMap::new();
    let mut seen: HashSet<String> = HashSet::new();
    for f in &m.files {
        validate_safe_rel_path(&f.path)?;
        if !seen.insert(f.path.to_lowercase()) {
            return Err(format!("清单存在重复路径：{}", f.path));
        }
        if !is_valid_hex_sha256(&f.sha256) {
            return Err(format!("清单文件哈希无效：{}", f.path));
        }
        let mut sum: u64 = 0;
        for ch in &f.chunks {
            if !is_valid_hex_sha256(&ch.sha256) || ch.size == 0 || ch.size > MAX_CHUNK as u64 {
                return Err("清单分块元数据无效".into());
            }
            if let Some(&prev) = refs.get(&ch.sha256) {
                if prev != ch.size {
                    return Err("清单同哈希分块大小冲突".into());
                }
            } else {
                refs.insert(ch.sha256.clone(), ch.size);
            }
            sum = sum.saturating_add(ch.size);
        }
        if sum != f.size {
            return Err(format!("清单文件大小与分块总和不一致：{}", f.path));
        }
    }
    Ok(refs)
}

/// 获取或持久化当前设备的匿名随机 UUID（仅用于确定性灰度分桶，不上传设备指纹）
fn get_or_create_client_id(app: &AppHandle) -> String {
    let path = config::config_dir(app).join("updater_client_id");
    if let Ok(existing) = std::fs::read_to_string(&path) {
        let trimmed = existing.trim();
        if trimmed.len() >= 16 && trimmed.len() <= 64 {
            return trimmed.to_string();
        }
    }
    let id = uuid::Uuid::new_v4().to_string();
    let _ = std::fs::write(&path, &id);
    id
}

fn build_http_client(timeout_secs: u64) -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .redirect(reqwest::redirect::Policy::none())
        .user_agent(format!("EasyMD/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| format!("初始化网络客户端失败：{}", e))
}

fn dir_is_writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".emd-upd-probe-{}.tmp", uuid::Uuid::new_v4().simple()));
    match std::fs::write(&probe, b"ok") {
        Ok(()) => {
            let _ = std::fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

fn emit_progress(app: &AppHandle, p: UpdateProgressPayload) {
    let _ = app.emit("update-progress", p);
}

// ---------------- Tauri 命令 ----------------

/// 返回本地更新身份与配置（离线、零网络耗时）
#[tauri::command]
pub fn get_update_client_info(app: AppHandle) -> UpdateClientInfo {
    let st = config::load_settings(&app);
    let client_id = get_or_create_client_id(&app);
    let cohort = cohort_bucket(APP_ID, &client_id);
    let channel = normalize_channel(&st.update_channel).to_string();
    let base_url = validated_base_url(&st.update_base_url).unwrap_or_else(|_| DEFAULT_BASE_URL.into());
    UpdateClientInfo {
        current_version: app.package_info().version.to_string(),
        app_id: APP_ID.into(),
        platform: PLATFORM.into(),
        channel,
        cohort,
        base_url,
        auto_check: st.auto_check_update,
    }
}

/// 向自建发布服务检查灰度更新（异步线程执行，不阻塞 UI）
#[tauri::command]
pub async fn check_app_update(
    app: AppHandle,
    channel: Option<String>,
) -> Result<UpdateCheckResult, String> {
    let st = config::load_settings(&app);
    let ch = normalize_channel(channel.as_deref().unwrap_or(&st.update_channel)).to_string();
    let base_url = validated_base_url(&st.update_base_url)?;
    let current_version = app.package_info().version.to_string();
    let client_id = get_or_create_client_id(&app);
    let cohort = cohort_bucket(APP_ID, &client_id);

    tauri::async_runtime::spawn_blocking(move || {
        let client = build_http_client(20)?;
        let url = format!(
            "{}/v1/check/{}/{}/{}?current_version={}&cohort={}",
            base_url, APP_ID, PLATFORM, ch, current_version, cohort
        );
        let resp = client
            .get(&url)
            .header("Accept", "application/json")
            .send()
            .map_err(|e| format!("检查更新失败：{}", e))?;

        // 某通道尚未发布过任何版本（如 beta 为空）时视为暂无更新，而非错误
        if resp.status().as_u16() == 404 {
            return Ok(UpdateCheckResult {
                current_version: current_version.clone(),
                latest_version: current_version,
                channel: ch,
                cohort,
                rollout_percent: 0,
                eligible: false,
                has_update: false,
                notes: String::new(),
                published_at: String::new(),
                total_size: 0,
                manifest_path: String::new(),
                installer_url: Some(format!("{}/v1/installer/{}/{}/latest", base_url, APP_ID, PLATFORM)),
            });
        }
        if !resp.status().is_success() {
            return Err(format!("检查更新失败：HTTP {}", resp.status().as_u16()));
        }
        let body: ServerCheckResp = resp
            .json()
            .map_err(|e| format!("解析更新响应失败：{}", e))?;

        let installer_url = body
            .installer_path
            .map(|p| format!("{}{}", base_url, p));

        Ok(UpdateCheckResult {
            current_version,
            latest_version: body.latest_version,
            channel: ch,
            cohort,
            rollout_percent: body.rollout_percent,
            eligible: body.eligible,
            has_update: body.has_update,
            notes: body.notes,
            published_at: body.published_at,
            total_size: body.total_size,
            manifest_path: body.manifest_path,
            installer_url,
        })
    })
    .await
    .map_err(|e| format!("检查更新任务异常：{}", e))?
}

/// 执行 FastCDC 块级增量下载、整文件校验与 Windows 原子替换重启
#[tauri::command]
pub async fn apply_app_update(
    app: AppHandle,
    channel: Option<String>,
) -> Result<UpdateApplyResult, String> {
    let st = config::load_settings(&app);
    let ch = normalize_channel(channel.as_deref().unwrap_or(&st.update_channel)).to_string();
    let base_url = validated_base_url(&st.update_base_url)?;
    let cfg_dir = config::config_dir(&app);
    let app_handle = app.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let client = build_http_client(180)?;
        let manifest_url = format!("{}/v1/releases/{}/{}/{}/latest", base_url, APP_ID, PLATFORM, ch);
        let resp = client
            .get(&manifest_url)
            .header("Accept", "application/json")
            .send()
            .map_err(|e| format!("拉取更新清单失败：{}", e))?;
        if !resp.status().is_success() {
            return Err(format!("拉取更新清单失败：HTTP {}", resp.status().as_u16()));
        }
        let manifest: ReleaseManifest = resp
            .json()
            .map_err(|e| format!("解析更新清单失败：{}", e))?;
        let refs = validate_manifest(&manifest, &ch)?;
        let total_bytes: u64 = manifest.files.iter().map(|f| f.size).sum();
        let total_chunks = refs.len();
        let fallback_installer = Some(format!("{}/v1/installer/{}/{}/latest", base_url, APP_ID, PLATFORM));

        let current_exe = std::env::current_exe()
            .map_err(|e| format!("无法定位当前程序路径：{}", e))?;
        let install_dir = current_exe
            .parent()
            .ok_or_else(|| "无法定位程序安装目录".to_string())?
            .to_path_buf();

        // 若安装目录不可写（例如用户手动移到只读 Program Files），退回安装包直链
        if !dir_is_writable(&install_dir) {
            return Ok(UpdateApplyResult {
                mode: "manual_installer".into(),
                version: manifest.version,
                downloaded_bytes: 0,
                reused_bytes: 0,
                total_bytes,
                installer_url: fallback_installer,
            });
        }

        // 1) 扫描本地已有程序做 FastCDC 块复用（存入 app 配置目录内的 update_cache，不污染安装目录与 vault）
        emit_progress(
            &app_handle,
            UpdateProgressPayload {
                phase: "scanning".into(),
                done: 0,
                total: total_chunks,
                downloaded_bytes: 0,
                reused_bytes: 0,
                total_bytes,
                percent: 5,
            },
        );
        let cache_dir = cfg_dir.join("update_cache");
        std::fs::create_dir_all(&cache_dir).map_err(|e| format!("创建更新缓存目录失败：{}", e))?;

        let mut scan_sources: Vec<PathBuf> = vec![current_exe.clone()];
        for f in &manifest.files {
            let candidate = install_dir.join(f.path.replace('/', std::path::MAIN_SEPARATOR_STR));
            if candidate.is_file() && candidate != current_exe {
                scan_sources.push(candidate);
            }
        }
        for src in scan_sources {
            if let Ok(file) = std::fs::File::open(&src) {
                let _ = fastcdc_chunks(file, |chunk| {
                    let h = sha256_hex(chunk);
                    if let Some(&expected_size) = refs.get(&h) {
                        if chunk.len() as u64 == expected_size {
                            let dest = cache_dir.join(&h);
                            if !dest.is_file() {
                                let _ = std::fs::write(&dest, chunk);
                            }
                        }
                    }
                });
            }
        }

        // 2) 仅下载本地未命中的差异分块，每块严格校验大小与 SHA-256
        let mut downloaded_bytes: u64 = 0;
        let mut reused_bytes: u64 = 0;
        let mut done_chunks: usize = 0;
        let mut sorted_hashes: Vec<(&String, &u64)> = refs.iter().collect();
        sorted_hashes.sort_by(|a, b| a.0.cmp(b.0));

        for (hash, &expected_size) in sorted_hashes {
            let cached_path = cache_dir.join(hash);
            let mut hit = false;
            if let Ok(bytes) = std::fs::read(&cached_path) {
                if bytes.len() as u64 == expected_size && sha256_hex(&bytes) == *hash {
                    reused_bytes = reused_bytes.saturating_add(expected_size);
                    hit = true;
                }
            }
            if !hit {
                let blob_url = format!("{}/v1/blobs/{}", base_url, hash);
                let bresp = client
                    .get(&blob_url)
                    .send()
                    .map_err(|e| format!("下载增量分块失败：{}", e))?;
                if !bresp.status().is_success() {
                    return Err(format!("下载增量分块失败：HTTP {}", bresp.status().as_u16()));
                }
                let data = bresp
                    .bytes()
                    .map_err(|e| format!("读取分块数据失败：{}", e))?;
                if data.len() as u64 != expected_size || sha256_hex(&data) != *hash {
                    return Err("增量分块 SHA-256 校验失败，已中止更新".into());
                }
                std::fs::write(&cached_path, &data)
                    .map_err(|e| format!("写入分块缓存失败：{}", e))?;
                downloaded_bytes = downloaded_bytes.saturating_add(expected_size);
            }
            done_chunks += 1;
            let pct = if total_chunks == 0 {
                85
            } else {
                (10 + (done_chunks * 75) / total_chunks).min(85) as u8
            };
            emit_progress(
                &app_handle,
                UpdateProgressPayload {
                    phase: "downloading".into(),
                    done: done_chunks,
                    total: total_chunks,
                    downloaded_bytes,
                    reused_bytes,
                    total_bytes,
                    percent: pct,
                },
            );
        }

        // 3) 组装并整文件 SHA-256 校验到暂存目录
        emit_progress(
            &app_handle,
            UpdateProgressPayload {
                phase: "verifying".into(),
                done: total_chunks,
                total: total_chunks,
                downloaded_bytes,
                reused_bytes,
                total_bytes,
                percent: 90,
            },
        );
        let stage_dir = cfg_dir
            .join("update_stage")
            .join(format!("{}-{}", manifest.version, uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&stage_dir)
            .map_err(|e| format!("创建暂存目录失败：{}", e))?;

        let single_exe_mode = manifest.files.len() == 1
            && manifest.files[0].path.to_lowercase().ends_with(".exe");
        let mut swap_pairs: Vec<(PathBuf, PathBuf)> = Vec::new();

        for f in &manifest.files {
            let staged_file = stage_dir.join(f.path.replace('/', std::path::MAIN_SEPARATOR_STR));
            if let Some(parent) = staged_file.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("创建暂存子目录失败：{}", e))?;
            }
            let mut out = std::fs::File::create(&staged_file)
                .map_err(|e| format!("创建暂存文件失败：{}", e))?;
            let mut hasher = Sha256::new();
            let mut written: u64 = 0;
            for part in &f.chunks {
                let bytes = std::fs::read(cache_dir.join(&part.sha256))
                    .map_err(|e| format!("读取分块失败：{}", e))?;
                std::io::Write::write_all(&mut out, &bytes)
                    .map_err(|e| format!("写入暂存文件失败：{}", e))?;
                hasher.update(&bytes);
                written += bytes.len() as u64;
            }
            let actual_hash: String = hasher.finalize().iter().map(|b| format!("{:02x}", b)).collect();
            if written != f.size || actual_hash != f.sha256 {
                let _ = std::fs::remove_dir_all(&stage_dir);
                return Err(format!("文件 {} 完整 SHA-256 校验失败，已回滚", f.path));
            }
            // 单 exe 发行包直接替换当前运行的 exe（兼容便携版被用户重命名的场景）
            let target_file = if single_exe_mode {
                current_exe.clone()
            } else {
                install_dir.join(f.path.replace('/', std::path::MAIN_SEPARATOR_STR))
            };
            swap_pairs.push((staged_file, target_file));
        }

        // 4) 写入自清理原子替换脚本（带备份回滚）并在后台拉起，等待主进程退出后替换并重启
        emit_progress(
            &app_handle,
            UpdateProgressPayload {
                phase: "applying".into(),
                done: total_chunks,
                total: total_chunks,
                downloaded_bytes,
                reused_bytes,
                total_bytes,
                percent: 98,
            },
        );
        spawn_windows_apply_helper(&current_exe, &stage_dir, &cache_dir, &swap_pairs)?;

        Ok(UpdateApplyResult {
            mode: "incremental_restart".into(),
            version: manifest.version,
            downloaded_bytes,
            reused_bytes,
            total_bytes,
            installer_url: fallback_installer,
        })
    })
    .await
    .map_err(|e| format!("增量更新任务异常：{}", e))?
}

fn ps_quote(p: &Path) -> String {
    format!("'{}'", p.to_string_lossy().replace('\'', "''"))
}

#[cfg(target_os = "windows")]
fn spawn_windows_apply_helper(
    current_exe: &Path,
    stage_dir: &Path,
    cache_dir: &Path,
    pairs: &[(PathBuf, PathBuf)],
) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let pid = std::process::id();
    let script_path = std::env::temp_dir().join(format!(
        "easymd-apply-{}.ps1",
        uuid::Uuid::new_v4().simple()
    ));

    let mut swap_lines = String::new();
    for (src, dst) in pairs {
        swap_lines.push_str(&format!(
            "  @{{ Src = {}; Dst = {} }}\n",
            ps_quote(src),
            ps_quote(dst)
        ));
    }

    let script = format!(
        r#"$ErrorActionPreference = 'Stop'
$targetPid = {pid}
for ($i = 0; $i -lt 80; $i++) {{
  if (-not (Get-Process -Id $targetPid -ErrorAction SilentlyContinue)) {{ break }}
  Start-Sleep -Milliseconds 250
}}
Start-Sleep -Milliseconds 300
$pairs = @(
{swap_lines})
$backups = @()
try {{
  foreach ($p in $pairs) {{
    $parent = Split-Path -Parent $p.Dst
    if ($parent -and -not (Test-Path $parent)) {{ New-Item -ItemType Directory -Force -Path $parent | Out-Null }}
    if (Test-Path $p.Dst) {{
      $bak = "$($p.Dst).emd-bak"
      if (Test-Path $bak) {{ Remove-Item -Force $bak }}
      Move-Item -Force -Path $p.Dst -Destination $bak
      $backups += @{{ Bak = $bak; Dst = $p.Dst }}
    }}
    Move-Item -Force -Path $p.Src -Destination $p.Dst
  }}
  foreach ($b in $backups) {{
    if (Test-Path $b.Bak) {{ Remove-Item -Force $b.Bak -ErrorAction SilentlyContinue }}
  }}
}} catch {{
  foreach ($b in $backups) {{
    if (Test-Path $b.Bak) {{ Move-Item -Force -Path $b.Bak -Destination $b.Dst -ErrorAction SilentlyContinue }}
  }}
}}
Remove-Item -Recurse -Force {stage} -ErrorAction SilentlyContinue
Remove-Item -Recurse -Force {cache} -ErrorAction SilentlyContinue
Start-Process -FilePath {exe}
Remove-Item -Force $MyInvocation.MyCommand.Path -ErrorAction SilentlyContinue
"#,
        pid = pid,
        swap_lines = swap_lines,
        stage = ps_quote(stage_dir),
        cache = ps_quote(cache_dir),
        exe = ps_quote(current_exe),
    );

    // UTF-8 BOM 保证 Windows PowerShell 5.1 正确解析中文路径
    let mut bytes = vec![0xEF, 0xBB, 0xBF];
    bytes.extend_from_slice(script.as_bytes());
    std::fs::write(&script_path, bytes).map_err(|e| format!("写入更新脚本失败：{}", e))?;

    std::process::Command::new("powershell")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            &script_path.to_string_lossy(),
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("启动更新应用进程失败：{}", e))?;
    Ok(())
}

#[cfg(not(target_os = "windows"))]
fn spawn_windows_apply_helper(
    _current_exe: &Path,
    _stage_dir: &Path,
    _cache_dir: &Path,
    _pairs: &[(PathBuf, PathBuf)],
) -> Result<(), String> {
    Err("当前平台暂请使用安装包手动更新".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 与 downloadcenter/protocol.py 交叉验证：cohort_bucket 确定性分组完全一致
    #[test]
    fn cohort_bucket_matches_python_reference() {
        assert_eq!(
            cohort_bucket("easy-md", "00000000-0000-4000-8000-000000000001"),
            98
        );
        assert_eq!(GEAR[0], 0x6e340b9cffb37a98);
        assert_eq!(GEAR[255], 0xa8100ae6aa1940d0);
    }

    /// 与 downloadcenter/protocol.py 交叉验证：800KB 多块 FastCDC 切分点与哈希完全一致
    #[test]
    fn fastcdc_chunks_match_python_reference() {
        let mut data = Vec::with_capacity(25_000 * 32);
        for i in 0..25_000u32 {
            data.extend_from_slice(&Sha256::digest(i.to_string().as_bytes()));
        }
        let mut out: Vec<(usize, String)> = Vec::new();
        fastcdc_chunks(&data[..], |c| {
            out.push((c.len(), sha256_hex(c)[..16].to_string()));
        })
        .unwrap();
        assert_eq!(
            out,
            vec![
                (147_493, "0d3591be5d96774b".to_string()),
                (107_024, "30e3b3480c732e49".to_string()),
                (545_483, "6957e9fdfbf905b4".to_string()),
            ]
        );
    }

    #[test]
    fn base_url_and_path_safety() {
        assert!(validated_base_url("https://www.clblog.online/dl/").is_ok());
        assert!(validated_base_url("http://127.0.0.1:9444").is_ok());
        assert!(validated_base_url("http://example.com/dl").is_err());
        assert!(validate_safe_rel_path("EasyMD.exe").is_ok());
        assert!(validate_safe_rel_path("../evil.exe").is_err());
        assert!(validate_safe_rel_path(".update-state.json").is_err());
    }
}
