use super::mcp::{ALLOWED_MCP_TOOLS, MCP_SERVER_NAME};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{oneshot, Mutex};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum PermissionDecision {
    Allow { tool_name: String },
    Reject { tool_name: String, reason: String },
}

pub fn extract_mcp_target(tool_call: &Value) -> (Option<String>, String) {
    let raw_name = tool_call
        .get("name")
        .and_then(|v| v.as_str())
        .or_else(|| tool_call.get("title").and_then(|v| v.as_str()))
        .unwrap_or("unknown");

    let input = tool_call
        .get("rawInput")
        .filter(|v| !v.is_null())
        .or_else(|| tool_call.get("args"));

    if raw_name == "call_mcp_tool" {
        if let Some(obj) = input {
            let server = obj
                .get("ServerName")
                .or_else(|| obj.get("serverName"))
                .or_else(|| obj.get("server_name"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let tool = obj
                .get("ToolName")
                .or_else(|| obj.get("toolName"))
                .or_else(|| obj.get("tool_name"))
                .and_then(|v| v.as_str())
                .unwrap_or(raw_name)
                .to_string();
            return (server, tool);
        }
    }

    // Also support mcp__<server>__<tool> or <server>:<tool>
    if let Some(rest) = raw_name.strip_prefix("mcp__") {
        if let Some((srv, tool)) = rest.split_once("__") {
            return (Some(srv.to_string()), tool.to_string());
        }
    }
    if let Some((srv, tool)) = raw_name.split_once(':') {
        return (Some(srv.to_string()), tool.to_string());
    }

    (None, raw_name.to_string())
}

pub fn evaluate_permission_request(
    tool_call: &Value,
    expected_server: &str,
) -> PermissionDecision {
    let (server_opt, tool_name) = extract_mcp_target(tool_call);
    if server_opt.as_deref() == Some(expected_server)
        && ALLOWED_MCP_TOOLS.contains(&tool_name.as_str())
    {
        PermissionDecision::Allow { tool_name }
    } else {
        let reason = match server_opt {
            Some(srv) => format!(
                "Blocked external tool '{}:{}' (only '{}' tools are permitted)",
                srv, tool_name, expected_server
            ),
            None => format!(
                "Blocked tool '{}' (only Folium note tools are permitted)",
                tool_name
            ),
        };
        PermissionDecision::Reject { tool_name, reason }
    }
}

pub fn select_permission_option_id(options: &[Value], allow: bool) -> Option<String> {
    if allow {
        options
            .iter()
            .find(|o| {
                o.get("kind")
                    .and_then(|k| k.as_str())
                    .map(|k| k.starts_with("allow"))
                    .unwrap_or(false)
            })
            .or_else(|| options.first())
            .and_then(|o| o.get("optionId").and_then(|v| v.as_str()))
            .map(|s| s.to_string())
    } else {
        options
            .iter()
            .find(|o| {
                o.get("kind")
                    .and_then(|k| k.as_str())
                    .map(|k| k.starts_with("reject"))
                    .unwrap_or(false)
            })
            .or_else(|| {
                options.iter().find(|o| {
                    o.get("optionId")
                        .and_then(|v| v.as_str())
                        .map(|id| id.contains("deny") || id.contains("reject"))
                        .unwrap_or(false)
                })
            })
            .and_then(|o| o.get("optionId").and_then(|v| v.as_str()))
            .map(|s| s.to_string())
    }
}

pub fn ensure_empty_acp_cwd(appdata_dir: &Path) -> Result<PathBuf, String> {
    let dir = appdata_dir.join("ai").join("acp_empty_cwd");
    if dir.exists() {
        if let Ok(entries) = fs::read_dir(&dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_dir() {
                    let _ = fs::remove_dir_all(p);
                } else {
                    let _ = fs::remove_file(p);
                }
            }
        }
    }
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create clean ACP CWD: {}", e))?;
    Ok(dir)
}

#[cfg(windows)]
mod win_job {
    use std::ffi::c_void;

    type Handle = *mut c_void;

    #[repr(C)]
    struct SecurityAttributes {
        n_length: u32,
        lp_security_descriptor: *mut c_void,
        b_inherit_handle: i32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct JobObjectBasicLimitInformation {
        per_process_user_time_limit: i64,
        per_job_user_time_limit: i64,
        limit_flags: u32,
        minimum_working_set_size: usize,
        maximum_working_set_size: usize,
        active_process_limit: u32,
        affinity: usize,
        priority_class: u32,
        scheduling_class: u32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct IoCounters {
        read_operation_count: u64,
        write_operation_count: u64,
        other_operation_count: u64,
        read_transfer_count: u64,
        write_transfer_count: u64,
        other_transfer_count: u64,
    }

    #[repr(C)]
    #[derive(Default)]
    struct JobObjectExtendedLimitInformation {
        basic_limit_information: JobObjectBasicLimitInformation,
        io_info: IoCounters,
        process_memory_limit: usize,
        job_memory_limit: usize,
        peak_process_memory_used: usize,
        peak_job_memory_used: usize,
    }

    const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS: i32 = 9;
    const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;
    const PROCESS_SET_QUOTA: u32 = 0x0100;
    const PROCESS_TERMINATE: u32 = 0x0001;

    extern "system" {
        fn CreateJobObjectW(
            lp_job_attributes: *const SecurityAttributes,
            lp_name: *const u16,
        ) -> Handle;
        fn SetInformationJobObject(
            h_job: Handle,
            job_object_information_class: i32,
            lp_job_object_information: *const c_void,
            cb_job_object_information_length: u32,
        ) -> i32;
        fn OpenProcess(dw_desired_access: u32, b_inherit_handle: i32, dw_process_id: u32) -> Handle;
        fn AssignProcessToJobObject(h_job: Handle, h_process: Handle) -> i32;
        fn CloseHandle(h_object: Handle) -> i32;
    }

    pub struct JobGuard(Handle);
    unsafe impl Send for JobGuard {}
    unsafe impl Sync for JobGuard {}

    impl JobGuard {
        pub fn attach_pid(pid: u32) -> Option<Self> {
            unsafe {
                let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if job.is_null() {
                    return None;
                }
                let mut info = JobObjectExtendedLimitInformation::default();
                info.basic_limit_information.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let ok_info = SetInformationJobObject(
                    job,
                    JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
                    &info as *const _ as *const c_void,
                    std::mem::size_of::<JobObjectExtendedLimitInformation>() as u32,
                );
                if ok_info == 0 {
                    CloseHandle(job);
                    return None;
                }
                let proc_h = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
                if proc_h.is_null() {
                    CloseHandle(job);
                    return None;
                }
                let ok_assign = AssignProcessToJobObject(job, proc_h);
                CloseHandle(proc_h);
                if ok_assign == 0 {
                    CloseHandle(job);
                    return None;
                }
                Some(Self(job))
            }
        }
    }

    impl Drop for JobGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    CloseHandle(self.0);
                }
            }
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpUiEvent {
    pub kind: String,
    pub session_id: Option<String>,
    pub text: Option<String>,
    pub tool_call_id: Option<String>,
    pub title: Option<String>,
    pub status: Option<String>,
    pub raw_input: Option<Value>,
    pub raw_output: Option<Value>,
    pub notice: Option<String>,
    pub tier_name: Option<String>,
    pub model_name: Option<String>,
}

pub type AcpEventCallback = Arc<dyn Fn(AcpUiEvent) + Send + Sync>;

pub struct AcpClient {
    child: Mutex<Option<Child>>,
    stdin: Mutex<Option<ChildStdin>>,
    #[cfg(windows)]
    _job: Mutex<Option<win_job::JobGuard>>,
    next_id: AtomicI64,
    pending_rpc: Arc<Mutex<HashMap<i64, oneshot::Sender<Value>>>>,
    alive: Arc<AtomicBool>,
    pub http_mcp_supported: AtomicBool,
    pub auth_url_seen: Arc<Mutex<Option<String>>>,
}

impl AcpClient {
    pub fn spawn(
        binary_path: &Path,
        empty_cwd: &Path,
        on_event: AcpEventCallback,
    ) -> Result<Arc<Self>, String> {
        let mut cmd = Command::new(binary_path);
        cmd.arg("acp")
            .arg("--stdio")
            .current_dir(empty_cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to start Antigravity ACP server: {}", e))?;

        #[cfg(windows)]
        let job_guard = child.id().and_then(win_job::JobGuard::attach_pid);

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Failed to acquire ACP stdin".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Failed to acquire ACP stdout".to_string())?;
        let stderr = child.stderr.take();

        let pending_rpc: Arc<Mutex<HashMap<i64, oneshot::Sender<Value>>>> =
            Arc::new(Mutex::new(HashMap::new()));
        let alive = Arc::new(AtomicBool::new(true));
        let auth_url_seen: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));

        let client = Arc::new(Self {
            child: Mutex::new(Some(child)),
            stdin: Mutex::new(Some(stdin)),
            #[cfg(windows)]
            _job: Mutex::new(job_guard),
            next_id: AtomicI64::new(1),
            pending_rpc: Arc::clone(&pending_rpc),
            alive: Arc::clone(&alive),
            http_mcp_supported: AtomicBool::new(true),
            auth_url_seen: Arc::clone(&auth_url_seen),
        });

        // Reader task for JSON-RPC stdout
        let client_weak = Arc::downgrade(&client);
        let on_ev_stdout = Arc::clone(&on_event);
        let auth_url_stdout = Arc::clone(&auth_url_seen);
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(msg) = serde_json::from_str::<Value>(trimmed) else {
                    continue;
                };

                // Case 1: JSON-RPC Response (has "id" and no "method")
                if msg.get("method").is_none() {
                    if let Some(id_num) = msg.get("id").and_then(|v| v.as_i64()) {
                        let tx = {
                            let mut guard = pending_rpc.lock().await;
                            guard.remove(&id_num)
                        };
                        if let Some(tx) = tx {
                            let _ = tx.send(msg);
                        }
                    }
                    continue;
                }

                let method = msg.get("method").and_then(|v| v.as_str()).unwrap_or("");

                // Case 2: Incoming Server -> Client JSON-RPC Request (e.g. session/request_permission)
                if let Some(req_id) = msg.get("id").cloned() {
                    let params = msg.get("params").cloned().unwrap_or(Value::Null);
                    if method == "session/request_permission" {
                        let tool_call = params.get("toolCall").cloned().unwrap_or(Value::Null);
                        let options = params
                            .get("options")
                            .and_then(|v| v.as_array())
                            .cloned()
                            .unwrap_or_default();
                        let decision = evaluate_permission_request(&tool_call, MCP_SERVER_NAME);
                        let response_payload = match decision {
                            PermissionDecision::Allow { .. } => {
                                if let Some(opt_id) = select_permission_option_id(&options, true) {
                                    json!({ "outcome": { "outcome": "selected", "optionId": opt_id } })
                                } else {
                                    json!({ "outcome": { "outcome": "cancelled" } })
                                }
                            }
                            PermissionDecision::Reject { tool_name, reason } => {
                                on_ev_stdout(AcpUiEvent {
                                    kind: "permission_rejected".into(),
                                    session_id: params
                                        .get("sessionId")
                                        .and_then(|v| v.as_str())
                                        .map(|s| s.to_string()),
                                    text: None,
                                    tool_call_id: tool_call
                                        .get("toolCallId")
                                        .and_then(|v| v.as_str())
                                        .map(|s| s.to_string()),
                                    title: Some(tool_name),
                                    status: Some("rejected".into()),
                                    raw_input: None,
                                    raw_output: None,
                                    notice: Some(reason),
                                    tier_name: None,
                                    model_name: None,
                                });
                                if let Some(opt_id) = select_permission_option_id(&options, false) {
                                    json!({ "outcome": { "outcome": "selected", "optionId": opt_id } })
                                } else {
                                    json!({ "outcome": { "outcome": "cancelled" } })
                                }
                            }
                        };

                        if let Some(c) = client_weak.upgrade() {
                            let reply = json!({
                                "jsonrpc": "2.0",
                                "id": req_id,
                                "result": response_payload,
                            });
                            let _ = c.send_raw(&reply).await;
                        }
                    } else if let Some(c) = client_weak.upgrade() {
                        let reply = json!({
                            "jsonrpc": "2.0",
                            "id": req_id,
                            "error": { "code": -32601, "message": format!("Unsupported client method: {}", method) },
                        });
                        let _ = c.send_raw(&reply).await;
                    }
                    continue;
                }

                // Case 3: Notification (`session/update` etc.)
                if method == "session/update" {
                    let params = msg.get("params").cloned().unwrap_or(Value::Null);
                    let session_id = params
                        .get("sessionId")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());
                    let update = params.get("update").cloned().unwrap_or(Value::Null);
                    let update_kind = update
                        .get("sessionUpdate")
                        .and_then(|v| v.as_str())
                        .unwrap_or("");

                    match update_kind {
                        "agent_message_chunk" => {
                            if let Some(txt) = update
                                .get("content")
                                .and_then(|c| c.get("text"))
                                .and_then(|t| t.as_str())
                            {
                                on_ev_stdout(AcpUiEvent {
                                    kind: "text_chunk".into(),
                                    session_id,
                                    text: Some(txt.to_string()),
                                    tool_call_id: None,
                                    title: None,
                                    status: None,
                                    raw_input: None,
                                    raw_output: None,
                                    notice: None,
                                    tier_name: None,
                                    model_name: None,
                                });
                            }
                        }
                        "agent_thought_chunk" => {
                            if let Some(txt) = update
                                .get("content")
                                .and_then(|c| c.get("text"))
                                .and_then(|t| t.as_str())
                            {
                                on_ev_stdout(AcpUiEvent {
                                    kind: "thought_chunk".into(),
                                    session_id,
                                    text: Some(txt.to_string()),
                                    tool_call_id: None,
                                    title: None,
                                    status: None,
                                    raw_input: None,
                                    raw_output: None,
                                    notice: None,
                                    tier_name: None,
                                    model_name: None,
                                });
                            }
                        }
                        "tool_call" | "tool_call_update" => {
                            let tc_id = update
                                .get("toolCallId")
                                .and_then(|v| v.as_str())
                                .map(|s| s.to_string());
                            let status = update
                                .get("status")
                                .and_then(|v| v.as_str())
                                .map(|s| s.to_string());
                            let (_, tool_label) = extract_mcp_target(&update);
                            let raw_title = update
                                .get("title")
                                .and_then(|v| v.as_str())
                                .unwrap_or(&tool_label)
                                .to_string();
                            let raw_input = update.get("rawInput").cloned().or_else(|| update.get("args").cloned());
                            let raw_output = update.get("rawOutput").cloned();
                            on_ev_stdout(AcpUiEvent {
                                kind: "tool_call".into(),
                                session_id,
                                text: Some(tool_label),
                                tool_call_id: tc_id,
                                title: Some(raw_title),
                                status,
                                raw_input,
                                raw_output,
                                notice: None,
                                tier_name: None,
                                model_name: None,
                            });
                        }
                        _ => {}
                    }
                } else if let Some(url) = find_https_auth_url(&msg) {
                    let mut guard = auth_url_stdout.lock().await;
                    *guard = Some(url);
                }
            }

            alive.store(false, Ordering::Release);
            let mut guard = pending_rpc.lock().await;
            for (_, tx) in guard.drain() {
                let _ = tx.send(json!({
                    "error": { "code": -32099, "message": "Antigravity ACP process exited unexpectedly" }
                }));
            }
            on_ev_stdout(AcpUiEvent {
                kind: "process_exited".into(),
                session_id: None,
                text: None,
                tool_call_id: None,
                title: None,
                status: None,
                raw_input: None,
                raw_output: None,
                notice: None,
                tier_name: None,
                model_name: None,
            });
        });

        // Stderr monitor task (detects OAuth URLs if printed by agy without cluttering stdout)
        if let Some(err_stream) = stderr {
            let auth_url_err = Arc::clone(&auth_url_seen);
            let on_ev_err = Arc::clone(&on_event);
            tokio::spawn(async move {
                let mut lines = BufReader::new(err_stream).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    if let Some(url) = extract_url_from_text(&line) {
                        if url.contains("accounts.google.com") || url.contains("oauth") {
                            {
                                let mut guard = auth_url_err.lock().await;
                                *guard = Some(url.clone());
                            }
                            on_ev_err(AcpUiEvent {
                                kind: "auth_url".into(),
                                session_id: None,
                                text: Some(url),
                                tool_call_id: None,
                                title: None,
                                status: None,
                                raw_input: None,
                                raw_output: None,
                                notice: None,
                                tier_name: None,
                                model_name: None,
                            });
                        }
                    }
                }
            });
        }

        Ok(client)
    }

    pub fn is_alive(&self) -> bool {
        self.alive.load(Ordering::Acquire)
    }

    async fn send_raw(&self, value: &Value) -> Result<(), String> {
        let mut line = serde_json::to_string(value).map_err(|e| e.to_string())?;
        line.push('\n');
        let mut guard = self.stdin.lock().await;
        let stdin = guard
            .as_mut()
            .ok_or_else(|| "ACP stdin is closed".to_string())?;
        stdin
            .write_all(line.as_bytes())
            .await
            .map_err(|e| format!("Failed writing to ACP process: {}", e))?;
        stdin
            .flush()
            .await
            .map_err(|e| format!("Failed flushing ACP stdin: {}", e))?;
        Ok(())
    }

    pub async fn request(&self, method: &str, params: Value) -> Result<Value, RpcError> {
        if !self.is_alive() {
            return Err(RpcError {
                code: -32099,
                message: "Antigravity ACP process is not running".into(),
            });
        }
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        {
            let mut guard = self.pending_rpc.lock().await;
            guard.insert(id, tx);
        }
        let req = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        if let Err(e) = self.send_raw(&req).await {
            let mut guard = self.pending_rpc.lock().await;
            guard.remove(&id);
            return Err(RpcError {
                code: -32099,
                message: e,
            });
        }

        let resp = rx.await.map_err(|_| RpcError {
            code: -32099,
            message: "ACP response channel closed".into(),
        })?;

        if let Some(err) = resp.get("error") {
            let code = err.get("code").and_then(|c| c.as_i64()).unwrap_or(-1);
            let message = err
                .get("message")
                .and_then(|m| m.as_str())
                .unwrap_or("Unknown ACP error")
                .to_string();
            return Err(RpcError { code, message });
        }

        Ok(resp.get("result").cloned().unwrap_or(Value::Null))
    }

    pub async fn notify(&self, method: &str, params: Value) -> Result<(), String> {
        let notif = json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        });
        self.send_raw(&notif).await
    }

    pub async fn initialize(&self) -> Result<Value, RpcError> {
        let result = self
            .request(
                "initialize",
                json!({
                    "protocolVersion": 1,
                    "clientInfo": {
                        "name": "Folium",
                        "version": env!("CARGO_PKG_VERSION"),
                    },
                    "clientCapabilities": {
                        "fs": {
                            "readTextFile": false,
                            "writeTextFile": false
                        },
                        "terminal": false
                    }
                }),
            )
            .await?;

        let http_ok = result
            .get("agentCapabilities")
            .and_then(|ac| {
                ac.get("mcpCapabilities")
                    .or_else(|| ac.get("mcp_capabilities"))
            })
            .and_then(|mc| mc.get("http"))
            .and_then(|b| b.as_bool())
            .unwrap_or(false);
        self.http_mcp_supported.store(http_ok, Ordering::Release);
        Ok(result)
    }

    pub async fn kill(&self) {
        self.alive.store(false, Ordering::Release);
        {
            let mut stdin_guard = self.stdin.lock().await;
            *stdin_guard = None;
        }
        if let Some(mut child) = self.child.lock().await.take() {
            let _ = child.kill().await;
            let _ = child.wait().await;
        }
        #[cfg(windows)]
        {
            let mut j = self._job.lock().await;
            *j = None;
        }
    }
}

/// Interactive login child (`agy acp --login`) managed completely via stdio.
pub struct AcpLoginProcess {
    child: Mutex<Option<Child>>,
    stdin: Mutex<Option<ChildStdin>>,
    #[cfg(windows)]
    _job: Mutex<Option<win_job::JobGuard>>,
    output_lines: Arc<Mutex<Vec<String>>>,
}

pub struct AcpLoginStart {
    pub process: Arc<AcpLoginProcess>,
    pub auth_url: Option<String>,
    pub already_unified_active: bool,
    pub early_error: Option<String>,
}

impl AcpLoginProcess {
    /// Spawns official `agy acp --login` in an empty working directory and waits briefly
    /// for it to emit the official Google OAuth URL (or an early status/error).
    pub async fn start(binary_path: &Path, empty_cwd: &Path) -> Result<AcpLoginStart, String> {
        let mut cmd = Command::new(binary_path);
        cmd.arg("acp")
            .arg("--login")
            .current_dir(empty_cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to start Antigravity login helper: {}", e))?;

        #[cfg(windows)]
        let job_guard = child.id().and_then(win_job::JobGuard::attach_pid);

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Failed to acquire login stdin".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Failed to acquire login stdout".to_string())?;
        let stderr = child.stderr.take();

        let output_lines: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<String>();

        let lines_out = Arc::clone(&output_lines);
        let tx_out = tx.clone();
        tokio::spawn(async move {
            let mut reader = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = reader.next_line().await {
                lines_out.lock().await.push(line.clone());
                let _ = tx_out.send(line);
            }
        });

        if let Some(err_stream) = stderr {
            let lines_err = Arc::clone(&output_lines);
            let tx_err = tx.clone();
            tokio::spawn(async move {
                let mut reader = BufReader::new(err_stream).lines();
                while let Ok(Some(line)) = reader.next_line().await {
                    lines_err.lock().await.push(line.clone());
                    let _ = tx_err.send(line);
                }
            });
        }
        drop(tx);

        let proc_arc = Arc::new(Self {
            child: Mutex::new(Some(child)),
            stdin: Mutex::new(Some(stdin)),
            #[cfg(windows)]
            _job: Mutex::new(job_guard),
            output_lines,
        });

        let mut auth_url: Option<String> = None;
        let mut already_unified = false;
        let mut collected: Vec<String> = Vec::new();
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(10);

        loop {
            let remain = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remain.is_zero() {
                break;
            }
            match tokio::time::timeout(remain, rx.recv()).await {
                Ok(Some(line)) => {
                    let lower = line.to_ascii_lowercase();
                    if lower.contains("unified google session is active")
                        || lower.contains("already signed in")
                    {
                        already_unified = true;
                        break;
                    }
                    if auth_url.is_none() {
                        if let Some(url) = extract_google_oauth_url(&line) {
                            auth_url = Some(url);
                        }
                    }
                    if auth_url.is_some()
                        && (lower.contains("paste the authorization code")
                            || lower.contains("press enter"))
                    {
                        break;
                    }
                    collected.push(line);
                }
                Ok(None) => {
                    // Process output closed early
                    break;
                }
                Err(_) => break,
            }
        }

        if already_unified {
            proc_arc.kill().await;
            return Ok(AcpLoginStart {
                process: proc_arc,
                auth_url: None,
                already_unified_active: true,
                early_error: None,
            });
        }

        if auth_url.is_some() {
            return Ok(AcpLoginStart {
                process: proc_arc,
                auth_url,
                already_unified_active: false,
                early_error: None,
            });
        }

        // Wait briefly in case exit code + stderr explain why no URL appeared
        let status_msg = proc_arc.finish_and_summarize().await;
        let combined = if !collected.is_empty() {
            collected.join(" ").trim().to_string()
        } else {
            status_msg.unwrap_or_else(|| "Antigravity sign-in could not start".into())
        };
        Ok(AcpLoginStart {
            process: proc_arc,
            auth_url: None,
            already_unified_active: false,
            early_error: Some(combined),
        })
    }

    pub async fn submit_code(&self, code_or_url: &str) -> Result<Option<String>, String> {
        let trimmed = code_or_url.trim();
        if trimmed.is_empty() {
            return Err("Please paste the authorization code or callback URL first.".into());
        }
        {
            let mut stdin_guard = self.stdin.lock().await;
            let Some(ref mut stdin) = *stdin_guard else {
                return Err("Sign-in session is no longer active. Please try Sign in again.".into());
            };
            stdin
                .write_all(format!("{}\n", trimmed).as_bytes())
                .await
                .map_err(|e| format!("Failed sending authorization code: {}", e))?;
            stdin
                .flush()
                .await
                .map_err(|e| format!("Failed flushing authorization code: {}", e))?;
            // Close stdin after sending the single line so scanner reaches EOF if needed
            *stdin_guard = None;
        }

        let mut child = {
            let mut guard = self.child.lock().await;
            guard.take()
        };
        let Some(ref mut ch) = child else {
            return Err("Sign-in process already exited. Please try Sign in again.".into());
        };

        let status = match tokio::time::timeout(std::time::Duration::from_secs(30), ch.wait()).await
        {
            Ok(Ok(s)) => s,
            Ok(Err(e)) => {
                #[cfg(windows)]
                {
                    *self._job.lock().await = None;
                }
                return Err(format!("Sign-in process error: {}", e));
            }
            Err(_) => {
                let _ = ch.kill().await;
                let _ = ch.wait().await;
                #[cfg(windows)]
                {
                    *self._job.lock().await = None;
                }
                return Err("Timed out verifying Google authorization code with Antigravity.".into());
            }
        };

        // Allow reader tasks a brief moment to drain final lines
        tokio::time::sleep(std::time::Duration::from_millis(80)).await;
        let lines = self.output_lines.lock().await.clone();

        #[cfg(windows)]
        {
            *self._job.lock().await = None;
        }

        if status.success() {
            Ok(extract_logged_in_email(&lines))
        } else {
            let detail = summarize_login_error(&lines)
                .unwrap_or_else(|| "Google sign-in failed. Please check the code/URL and try again.".into());
            Err(detail)
        }
    }

    async fn finish_and_summarize(&self) -> Option<String> {
        if let Some(mut child) = self.child.lock().await.take() {
            let _ = tokio::time::timeout(std::time::Duration::from_secs(2), child.wait()).await;
            let _ = child.kill().await;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        let lines = self.output_lines.lock().await;
        summarize_login_error(&lines)
    }

    pub async fn kill(&self) {
        {
            let mut stdin_guard = self.stdin.lock().await;
            *stdin_guard = None;
        }
        if let Some(mut child) = self.child.lock().await.take() {
            let _ = child.kill().await;
            let _ = child.wait().await;
        }
        #[cfg(windows)]
        {
            let mut j = self._job.lock().await;
            *j = None;
        }
    }
}

pub fn extract_google_oauth_url(line: &str) -> Option<String> {
    let url = extract_url_from_text(line)?;
    if url.contains("accounts.google.com") {
        Some(url)
    } else {
        None
    }
}

pub fn extract_logged_in_email(lines: &[String]) -> Option<String> {
    for line in lines.iter().rev() {
        let trimmed = line.trim();
        for prefix in ["Logged in as ", "Signed in as "] {
            if let Some(rest) = trimmed.strip_prefix(prefix) {
                let candidate = rest.trim().trim_end_matches('.');
                let candidate = candidate
                    .split(" (")
                    .next()
                    .unwrap_or(candidate)
                    .trim();
                if candidate.contains('@') {
                    return Some(candidate.to_string());
                }
            }
        }
    }
    None
}

fn summarize_login_error(lines: &[String]) -> Option<String> {
    for line in lines.iter().rev() {
        let t = line.trim();
        if t.is_empty()
            || t.starts_with("Open this link")
            || t.starts_with("https://accounts.google.com")
            || t.starts_with("Then paste")
        {
            continue;
        }
        return Some(t.to_string());
    }
    None
}

#[derive(Debug, Clone)]
pub struct RpcError {
    pub code: i64,
    pub message: String,
}

impl RpcError {
    pub fn is_auth_required(&self) -> bool {
        let lower = self.message.to_ascii_lowercase();
        self.code == -32000
            || lower.contains("authentication required")
            || lower.contains("not signed in")
            || lower.contains("unauthenticated")
    }

    pub fn is_quota_exhausted(&self) -> bool {
        let lower = self.message.to_ascii_lowercase();
        lower.contains("quota")
            || lower.contains("rate limit")
            || lower.contains("resource_exhausted")
            || lower.contains("credits")
    }
}

fn find_https_auth_url(v: &Value) -> Option<String> {
    if let Some(s) = v.as_str() {
        return extract_url_from_text(s);
    }
    if let Some(arr) = v.as_array() {
        for item in arr {
            if let Some(found) = find_https_auth_url(item) {
                return Some(found);
            }
        }
    } else if let Some(obj) = v.as_object() {
        for val in obj.values() {
            if let Some(found) = find_https_auth_url(val) {
                return Some(found);
            }
        }
    }
    None
}

fn extract_url_from_text(s: &str) -> Option<String> {
    let idx = s.find("https://")?;
    let sub = &s[idx..];
    let end = sub
        .find(|c: char| c.is_whitespace() || c == '"' || c == '\'' || c == '>' || c == ')')
        .unwrap_or(sub.len());
    Some(sub[..end].to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permission_policy_allows_only_folium_mcp_tools_and_rejects_everything_else() {
        // Allowed: call_mcp_tool targeting folium-notes + allowed tool
        let allow_read = json!({
            "name": "call_mcp_tool",
            "args": { "ServerName": "folium-notes", "ToolName": "read_note", "Arguments": { "id": 1 } }
        });
        assert_eq!(
            evaluate_permission_request(&allow_read, MCP_SERVER_NAME),
            PermissionDecision::Allow { tool_name: "read_note".into() }
        );

        let allow_edit = json!({
            "name": "call_mcp_tool",
            "rawInput": { "ServerName": "folium-notes", "ToolName": "edit_note" }
        });
        assert_eq!(
            evaluate_permission_request(&allow_edit, MCP_SERVER_NAME),
            PermissionDecision::Allow { tool_name: "edit_note".into() }
        );

        // Allowed: legacy mcp__folium-notes__list_notes form
        let allow_prefixed = json!({ "name": "mcp__folium-notes__list_notes" });
        assert_eq!(
            evaluate_permission_request(&allow_prefixed, MCP_SERVER_NAME),
            PermissionDecision::Allow { tool_name: "list_notes".into() }
        );

        // Rejected: terminal / shell command
        let reject_cmd = json!({ "name": "run_command", "args": { "CommandLine": "rm -rf /" } });
        assert!(matches!(
            evaluate_permission_request(&reject_cmd, MCP_SERVER_NAME),
            PermissionDecision::Reject { .. }
        ));

        // Rejected: built-in file write/read
        let reject_write = json!({ "name": "write_to_file", "args": { "TargetFile": "foo.txt" } });
        assert!(matches!(
            evaluate_permission_request(&reject_write, MCP_SERVER_NAME),
            PermissionDecision::Reject { .. }
        ));

        // Rejected: web search / external MCP server
        let reject_other_mcp = json!({
            "name": "call_mcp_tool",
            "args": { "ServerName": "other-server", "ToolName": "read_note" }
        });
        assert!(matches!(
            evaluate_permission_request(&reject_other_mcp, MCP_SERVER_NAME),
            PermissionDecision::Reject { .. }
        ));

        // Rejected: unknown tool even with folium-notes server
        let reject_unknown = json!({
            "name": "call_mcp_tool",
            "args": { "ServerName": "folium-notes", "ToolName": "delete_everything" }
        });
        assert!(matches!(
            evaluate_permission_request(&reject_unknown, MCP_SERVER_NAME),
            PermissionDecision::Reject { .. }
        ));
    }

    #[test]
    fn login_helpers_extract_google_oauth_url_and_email() {
        let line = "  https://accounts.google.com/o/oauth2/auth?access_type=offline&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=abc123  ";
        assert_eq!(
            extract_google_oauth_url(line).as_deref(),
            Some("https://accounts.google.com/o/oauth2/auth?access_type=offline&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=abc123")
        );
        assert_eq!(
            extract_google_oauth_url("http://127.0.0.1:64427/onboarding?login=true"),
            None
        );

        let lines = vec![
            "Open this link in a browser to log in with Google:".to_string(),
            "Logged in as test.student@gmail.com.".to_string(),
        ];
        assert_eq!(
            extract_logged_in_email(&lines).as_deref(),
            Some("test.student@gmail.com")
        );
    }
}
