use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;

pub const MCP_SERVER_NAME: &str = "folium-notes";
pub const ALLOWED_MCP_TOOLS: [&str; 8] = [
    "list_notes",
    "search_notes",
    "read_note",
    "read_module_notes",
    "edit_note",
    "create_note",
    "create_module",
    "move_items",
];

pub type BoxMcpFuture<'a> = Pin<Box<dyn Future<Output = Result<Value, String>> + Send + 'a>>;

pub trait McpToolExecutor: Send + Sync {
    fn call_tool<'a>(&'a self, name: &'a str, arguments: Value) -> BoxMcpFuture<'a>;
}

pub struct McpPendingRegistry {
    pending: Mutex<HashMap<String, oneshot::Sender<Result<Value, String>>>>,
}

impl Default for McpPendingRegistry {
    fn default() -> Self {
        Self {
            pending: Mutex::new(HashMap::new()),
        }
    }
}

impl McpPendingRegistry {
    pub fn register(&self, request_id: String) -> oneshot::Receiver<Result<Value, String>> {
        let (tx, rx) = oneshot::channel();
        if let Ok(mut guard) = self.pending.lock() {
            guard.insert(request_id, tx);
        }
        rx
    }

    pub fn resolve(&self, request_id: &str, ok: bool, payload: Value) -> bool {
        let sender = self
            .pending
            .lock()
            .ok()
            .and_then(|mut g| g.remove(request_id));
        if let Some(tx) = sender {
            if ok {
                let _ = tx.send(Ok(payload));
            } else {
                let msg = payload
                    .as_str()
                    .map(|s| s.to_string())
                    .or_else(|| payload.get("error").and_then(|v| v.as_str()).map(|s| s.to_string()))
                    .unwrap_or_else(|| payload.to_string());
                let _ = tx.send(Err(msg));
            }
            true
        } else {
            false
        }
    }
}

pub fn generate_bearer_token() -> String {
    let mut bytes = [0u8; 32];
    if getrandom::fill(&mut bytes).is_err() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        for (i, b) in bytes.iter_mut().enumerate() {
            *b = ((nanos >> ((i % 16) * 8)) as u8) ^ (i as u8).wrapping_mul(37);
        }
    }
    hex::encode(bytes)
}

pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn verify_bearer_header(header_value: Option<&str>, expected_token: &str) -> bool {
    let Some(raw) = header_value else {
        return false;
    };
    let trimmed = raw.trim();
    let Some((scheme, token)) = trimmed.split_once(' ') else {
        return false;
    };
    if !scheme.eq_ignore_ascii_case("Bearer") {
        return false;
    }
    let provided = token.trim().as_bytes();
    let expected = expected_token.as_bytes();
    !expected.is_empty() && constant_time_eq(provided, expected)
}

pub fn folium_mcp_tools_list() -> Value {
    json!({
        "tools": [
            {
                "name": "list_notes",
                "description": "List notes and modules within the active scope (either the open Module View subtree or All Notes if unscoped) with id, name, relative path, is_module, parent_id, and active/editable flags.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "module_id": {
                            "type": ["integer", "null"],
                            "description": "Optional module id to filter within active scope."
                        },
                        "module_path": {
                            "type": "string",
                            "description": "Optional workspace-relative module path (e.g. 'PSC Clerkship/English')."
                        }
                    }
                }
            },
            {
                "name": "search_notes",
                "description": "Search titles and contents across all sections (NOTES, QUESTIONS, RESOURCES, SUB TOPICS, OVERVIEW) within the active scope.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "query": {
                            "type": "string",
                            "description": "Text query to match."
                        },
                        "limit": {
                            "type": "integer",
                            "description": "Maximum results (default 12)."
                        },
                        "module_id": {
                            "type": ["integer", "null"],
                            "description": "Optional module id within active scope."
                        },
                        "module_path": {
                            "type": "string",
                            "description": "Optional workspace-relative module path within active scope."
                        }
                    },
                    "required": ["query"]
                }
            },
            {
                "name": "read_note",
                "description": "Read a note or module by numeric id OR workspace-relative path (e.g. 'PSC Clerkship/English/1.Verb_basic'). Set section to NOTES, QUESTIONS, RESOURCES, SUB TOPICS, OVERVIEW, SUBTOPICS, or ALL (all sections of a note/module at once).",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "id": {
                            "type": "integer",
                            "description": "Numeric topic id (optional if path is provided)."
                        },
                        "path": {
                            "type": "string",
                            "description": "Workspace-relative path copied from Folium Explorer (e.g. 'PSC Clerkship/English/1.Verb_basic')."
                        },
                        "section": {
                            "type": "string",
                            "description": "Section name: NOTES, QUESTIONS, RESOURCES, SUB TOPICS, OVERVIEW, SUBTOPICS, or ALL."
                        }
                    }
                }
            },
            {
                "name": "read_module_notes",
                "description": "Batch-read notes and submodules under a module (by id or relative path; defaults to active scope) in one call, including specified sections (NOTES, QUESTIONS, RESOURCES, SUB TOPICS, OVERVIEW).",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "module_id": {
                            "type": ["integer", "null"],
                            "description": "Module id within active scope."
                        },
                        "module_path": {
                            "type": "string",
                            "description": "Workspace-relative module path within active scope."
                        },
                        "section": {
                            "type": "string",
                            "description": "Section to read, or ALL for all non-empty note sections (NOTES, QUESTIONS, RESOURCES, SUB TOPICS) + module OVERVIEW."
                        },
                        "max_chars": {
                            "type": "integer",
                            "description": "Total character budget across returned items (default 48000)."
                        }
                    }
                }
            },
            {
                "name": "edit_note",
                "description": "Stage a surgical block-level edit proposal on an unlocked note (NOTES, QUESTIONS, RESOURCES, SUB TOPICS) or module OVERVIEW by id or workspace-relative path. Waits for user Accept/Reject. IMPORTANT: Never put actual study notes inside module OVERVIEW — use Note files for study content.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "id": {
                            "type": "integer",
                            "description": "Numeric id of the note or module (optional if path is provided)."
                        },
                        "path": {
                            "type": "string",
                            "description": "Workspace-relative path (e.g. 'PSC Clerkship/English/1.Verb_basic')."
                        },
                        "section": {
                            "type": "string",
                            "description": "Target section: NOTES (main notes), QUESTIONS (Q&A), RESOURCES (links/refs), SUB TOPICS, or OVERVIEW (modules only)."
                        },
                        "old_str": {
                            "type": "string",
                            "description": "Exact Markdown substring to replace (must occur once)."
                        },
                        "new_str": {
                            "type": "string",
                            "description": "Replacement Markdown (no raw HTML or remote images)."
                        },
                        "base_hash": {
                            "type": "string",
                            "description": "Exact base_hash returned by read_note or read_module_notes for that section."
                        },
                        "summary": {
                            "type": "string",
                            "description": "Short 1-line summary of the change."
                        }
                    },
                    "required": ["old_str", "new_str", "base_hash"]
                }
            },
            {
                "name": "create_note",
                "description": "Create a new Note inside the active scope and optionally populate its Main Notes (NOTES), Questions (QUESTIONS), Resources (RESOURCES), and Sub Topics (SUB TOPICS) sections.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "title": {
                            "type": "string",
                            "description": "Unique title among notes."
                        },
                        "markdown": {
                            "type": "string",
                            "description": "Main Notes (NOTES) Markdown content."
                        },
                        "questions_markdown": {
                            "type": "string",
                            "description": "Optional Questions (QUESTIONS) Markdown/Q&A content."
                        },
                        "resources_markdown": {
                            "type": "string",
                            "description": "Optional Resources (RESOURCES) Markdown content."
                        },
                        "subtopics_markdown": {
                            "type": "string",
                            "description": "Optional Sub Topics (SUB TOPICS) Markdown content."
                        },
                        "parent_id": {
                            "type": ["integer", "null"],
                            "description": "Optional parent module id (defaults to active scoped module)."
                        },
                        "parent_path": {
                            "type": "string",
                            "description": "Optional parent module relative path."
                        }
                    },
                    "required": ["title"]
                }
            },
            {
                "name": "create_module",
                "description": "Create a new Module (folder) inside the active scope with an optional brief OVERVIEW summary. Remember: module OVERVIEW is only a high-level summary/roadmap; put actual study notes inside child Note items.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "title": {
                            "type": "string",
                            "description": "Unique title among modules."
                        },
                        "parent_id": {
                            "type": ["integer", "null"],
                            "description": "Optional parent module id (defaults to active scoped module)."
                        },
                        "parent_path": {
                            "type": "string",
                            "description": "Optional parent module relative path."
                        },
                        "overview_markdown": {
                            "type": "string",
                            "description": "Optional brief module overview summary (OVERVIEW section only)."
                        }
                    },
                    "required": ["title"]
                }
            },
            {
                "name": "move_items",
                "description": "Move one or multiple notes and/or modules together to a target parent module (or workspace root null when in All Notes). Validates hierarchy cycles, name uniqueness, and active Module View scope.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "ids": {
                            "type": "array",
                            "items": { "type": "integer" },
                            "description": "Array of numeric note/module ids to move together."
                        },
                        "paths": {
                            "type": "array",
                            "items": { "type": "string" },
                            "description": "Array of workspace-relative paths to move together."
                        },
                        "target_parent_id": {
                            "type": ["integer", "null"],
                            "description": "Target parent module id (or null for root when in All Notes)."
                        },
                        "target_parent_path": {
                            "type": "string",
                            "description": "Target parent module workspace-relative path."
                        }
                    }
                }
            }
        ]
    })
}

pub struct McpHttpServer {
    pub port: u16,
    pub bearer_token: String,
    pub url: String,
    shutdown_tx: Option<tokio::sync::watch::Sender<bool>>,
}

impl McpHttpServer {
    pub async fn start(executor: Arc<dyn McpToolExecutor>) -> Result<Self, String> {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|e| format!("Failed to bind localhost MCP server: {}", e))?;
        let port = listener
            .local_addr()
            .map_err(|e| e.to_string())?
            .port();
        let bearer_token = generate_bearer_token();
        let expected = bearer_token.clone();
        let url = format!("http://127.0.0.1:{}/mcp", port);
        let (shutdown_tx, mut shutdown_rx) = tokio::sync::watch::channel(false);

        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = shutdown_rx.changed() => {
                        if *shutdown_rx.borrow() {
                            break;
                        }
                    }
                    accepted = listener.accept() => {
                        let Ok((stream, _)) = accepted else { continue; };
                        let token = expected.clone();
                        let exec = Arc::clone(&executor);
                        tokio::spawn(async move {
                            let _ = handle_http_connection(stream, &token, exec).await;
                        });
                    }
                }
            }
        });

        Ok(Self {
            port,
            bearer_token,
            url,
            shutdown_tx: Some(shutdown_tx),
        })
    }

    pub fn stop(&mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(true);
        }
    }
}

impl Drop for McpHttpServer {
    fn drop(&mut self) {
        self.stop();
    }
}

#[derive(Deserialize)]
struct JsonRpcRequest {
    id: Option<Value>,
    method: String,
    #[serde(default)]
    params: Value,
}

async fn handle_http_connection(
    stream: TcpStream,
    expected_token: &str,
    executor: Arc<dyn McpToolExecutor>,
) -> Result<(), String> {
    let (read_half, mut write_half) = stream.into_split();
    let mut reader = BufReader::new(read_half);

    loop {
        let mut request_line = String::new();
        let n = reader
            .read_line(&mut request_line)
            .await
            .map_err(|e| e.to_string())?;
        if n == 0 {
            return Ok(());
        }
        let req_parts: Vec<&str> = request_line.trim().split_whitespace().collect();
        if req_parts.len() < 2 {
            write_http_response(&mut write_half, 400, "Bad Request", None, b"{\"error\":\"Bad Request\"}")
                .await?;
            return Ok(());
        }
        let method = req_parts[0];
        let path = req_parts[1];

        let mut headers: HashMap<String, String> = HashMap::new();
        let mut content_length: usize = 0;
        let mut is_chunked = false;
        loop {
            let mut line = String::new();
            let hn = reader.read_line(&mut line).await.map_err(|e| e.to_string())?;
            if hn == 0 || line == "\r\n" || line == "\n" {
                break;
            }
            if let Some((k, v)) = line.split_once(':') {
                let key = k.trim().to_ascii_lowercase();
                let val = v.trim().to_string();
                if key == "content-length" {
                    content_length = val.parse().unwrap_or(0);
                } else if key == "transfer-encoding" && val.to_ascii_lowercase().contains("chunked") {
                    is_chunked = true;
                }
                headers.insert(key, val);
            }
        }

        let body = if is_chunked {
            read_chunked_body(&mut reader).await?
        } else if content_length > 0 {
            if content_length > 16 * 1024 * 1024 {
                write_http_response(&mut write_half, 413, "Payload Too Large", None, b"")
                    .await?;
                return Ok(());
            }
            let mut buf = vec![0u8; content_length];
            reader
                .read_exact(&mut buf)
                .await
                .map_err(|e| e.to_string())?;
            buf
        } else {
            Vec::new()
        };

        if method.eq_ignore_ascii_case("OPTIONS") {
            write_http_response(&mut write_half, 204, "No Content", None, b"").await?;
            continue;
        }

        let auth_header = headers.get("authorization").map(|s| s.as_str());
        if !verify_bearer_header(auth_header, expected_token) {
            let err_body = json!({
                "jsonrpc": "2.0",
                "error": { "code": -32001, "message": "Unauthorized: valid Bearer token required" }
            })
            .to_string();
            write_http_response(&mut write_half, 401, "Unauthorized", None, err_body.as_bytes())
                .await?;
            continue;
        }

        if !path.starts_with("/mcp") {
            write_http_response(&mut write_half, 404, "Not Found", None, b"{\"error\":\"Not Found\"}")
                .await?;
            continue;
        }

        if method.eq_ignore_ascii_case("DELETE") {
            write_http_response(&mut write_half, 204, "No Content", None, b"").await?;
            continue;
        }

        if !method.eq_ignore_ascii_case("POST") {
            write_http_response(&mut write_half, 405, "Method Not Allowed", None, b"").await?;
            continue;
        }

        let parsed: Value = match serde_json::from_slice(&body) {
            Ok(v) => v,
            Err(e) => {
                let err_body = json!({
                    "jsonrpc": "2.0",
                    "id": Value::Null,
                    "error": { "code": -32700, "message": format!("Parse error: {}", e) }
                })
                .to_string();
                write_http_response(&mut write_half, 400, "Bad Request", None, err_body.as_bytes())
                    .await?;
                continue;
            }
        };

        let (resp_opt, session_hdr) = process_mcp_jsonrpc(parsed, executor.as_ref()).await;
        match resp_opt {
            Some(resp_val) => {
                let serialized = serde_json::to_vec(&resp_val).unwrap_or_default();
                write_http_response(
                    &mut write_half,
                    200,
                    "OK",
                    session_hdr.as_deref(),
                    &serialized,
                )
                .await?;
            }
            None => {
                write_http_response(&mut write_half, 202, "Accepted", session_hdr.as_deref(), b"")
                    .await?;
            }
        }

        if headers
            .get("connection")
            .map(|c| c.eq_ignore_ascii_case("close"))
            .unwrap_or(false)
        {
            return Ok(());
        }
    }
}

async fn read_chunked_body<R: AsyncBufReadExt + AsyncReadExt + Unpin>(
    reader: &mut R,
) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    loop {
        let mut size_line = String::new();
        let n = reader
            .read_line(&mut size_line)
            .await
            .map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        let hex_len = size_line.split(';').next().unwrap_or("").trim();
        let chunk_len = usize::from_str_radix(hex_len, 16).unwrap_or(0);
        if chunk_len == 0 {
            let mut trailer = String::new();
            let _ = reader.read_line(&mut trailer).await;
            break;
        }
        let mut buf = vec![0u8; chunk_len];
        reader
            .read_exact(&mut buf)
            .await
            .map_err(|e| e.to_string())?;
        out.extend_from_slice(&buf);
        let mut crlf = [0u8; 2];
        let _ = reader.read_exact(&mut crlf).await;
    }
    Ok(out)
}

async fn write_http_response(
    writer: &mut tokio::net::tcp::OwnedWriteHalf,
    status: u16,
    reason: &str,
    session_id: Option<&str>,
    body: &[u8],
) -> Result<(), String> {
    let mut hdr = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: keep-alive\r\n",
        status,
        reason,
        body.len()
    );
    if let Some(sid) = session_id {
        hdr.push_str(&format!("Mcp-Session-Id: {}\r\n", sid));
    }
    hdr.push_str("\r\n");
    writer
        .write_all(hdr.as_bytes())
        .await
        .map_err(|e| e.to_string())?;
    if !body.is_empty() {
        writer.write_all(body).await.map_err(|e| e.to_string())?;
    }
    writer.flush().await.map_err(|e| e.to_string())
}

async fn process_mcp_jsonrpc(
    payload: Value,
    executor: &dyn McpToolExecutor,
) -> (Option<Value>, Option<String>) {
    let req: JsonRpcRequest = match serde_json::from_value(payload) {
        Ok(r) => r,
        Err(e) => {
            return (
                Some(json!({
                    "jsonrpc": "2.0",
                    "id": Value::Null,
                    "error": { "code": -32600, "message": format!("Invalid JSON-RPC request: {}", e) }
                })),
                None,
            );
        }
    };

    let Some(id) = req.id else {
        return (None, None);
    };

    match req.method.as_str() {
        "server/discover" | "initialize" => {
            let proto = req
                .params
                .get("protocolVersion")
                .and_then(|v| v.as_str())
                .unwrap_or("2025-11-25");
            let result = json!({
                "protocolVersion": proto,
                "capabilities": { "tools": {} },
                "serverInfo": {
                    "name": MCP_SERVER_NAME,
                    "version": env!("CARGO_PKG_VERSION")
                }
            });
            (
                Some(json!({ "jsonrpc": "2.0", "id": id, "result": result })),
                Some("folium-session-1".to_string()),
            )
        }
        "ping" => (
            Some(json!({ "jsonrpc": "2.0", "id": id, "result": {} })),
            None,
        ),
        "tools/list" => (
            Some(json!({ "jsonrpc": "2.0", "id": id, "result": folium_mcp_tools_list() })),
            None,
        ),
        "tools/call" => {
            let tool_name = req
                .params
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let args = req
                .params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));

            if !ALLOWED_MCP_TOOLS.contains(&tool_name) {
                return (
                    Some(json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "content": [{ "type": "text", "text": format!("Unknown Folium tool: {}", tool_name) }],
                            "isError": true
                        }
                    })),
                    None,
                );
            }

            match executor.call_tool(tool_name, args).await {
                Ok(val) => {
                    let text = if let Some(s) = val.as_str() {
                        s.to_string()
                    } else {
                        serde_json::to_string_pretty(&val).unwrap_or_else(|_| val.to_string())
                    };
                    (
                        Some(json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "result": {
                                "content": [{ "type": "text", "text": text }],
                                "isError": false
                            }
                        })),
                        None,
                    )
                }
                Err(err) => (
                    Some(json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "result": {
                            "content": [{ "type": "text", "text": err }],
                            "isError": true
                        }
                    })),
                    None,
                ),
            }
        }
        other => (
            Some(json!({
                "jsonrpc": "2.0",
                "id": id,
                "error": { "code": -32601, "message": format!("Method not found: {}", other) }
            })),
            None,
        ),
    }
}

/// Stdio fallback helper (`Folium --folium-mcp-stdio`) used only if an ACP agent
/// does not advertise `mcpCapabilities.http: true`.
pub fn run_stdio_mcp_bridge() -> i32 {
    use std::io::{BufRead, BufReader as StdBufReader, Read as _, Write as _};

    let Ok(url) = std::env::var("FOLIUM_MCP_URL") else {
        eprintln!("FOLIUM_MCP_URL is not set");
        return 1;
    };
    let Ok(token) = std::env::var("FOLIUM_MCP_TOKEN") else {
        eprintln!("FOLIUM_MCP_TOKEN is not set");
        return 1;
    };

    let addr = url
        .trim_start_matches("http://")
        .split('/')
        .next()
        .unwrap_or("")
        .to_string();
    let path = format!(
        "/{}",
        url.trim_start_matches("http://")
            .split_once('/')
            .map(|(_, p)| p)
            .unwrap_or("mcp")
    );

    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout();
    for line_res in StdBufReader::new(stdin.lock()).lines() {
        let Ok(line) = line_res else { break };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(mut sock) = std::net::TcpStream::connect(&addr) else {
            continue;
        };
        let http_req = format!(
            "POST {} HTTP/1.1\r\nHost: {}\r\nAuthorization: Bearer {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            path,
            addr,
            token,
            trimmed.len(),
            trimmed
        );
        if sock.write_all(http_req.as_bytes()).is_err() {
            continue;
        }
        let mut raw = Vec::new();
        let _ = sock.read_to_end(&mut raw);
        let text = String::from_utf8_lossy(&raw);
        if let Some((_, body)) = text.split_once("\r\n\r\n") {
            let clean = body.trim();
            if !clean.is_empty() {
                let _ = writeln!(stdout, "{}", clean);
                let _ = stdout.flush();
            }
        }
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    struct MockExec;
    impl McpToolExecutor for MockExec {
        fn call_tool<'a>(&'a self, name: &'a str, arguments: Value) -> BoxMcpFuture<'a> {
            Box::pin(async move {
                Ok(json!({ "echo_tool": name, "args": arguments }))
            })
        }
    }

    async fn send_raw_http(port: u16, req: &str) -> (u16, String) {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        stream.write_all(req.as_bytes()).await.unwrap();
        stream.shutdown().await.unwrap();
        let mut resp = Vec::new();
        stream.read_to_end(&mut resp).await.unwrap();
        let text = String::from_utf8_lossy(&resp).to_string();
        let (head, body) = text.split_once("\r\n\r\n").unwrap();
        let status: u16 = head
            .lines()
            .next()
            .unwrap()
            .split_whitespace()
            .nth(1)
            .unwrap()
            .parse()
            .unwrap();
        (status, body.to_string())
    }

    #[tokio::test]
    async fn mcp_server_enforces_bearer_auth_and_serves_tools() {
        let mut srv = McpHttpServer::start(Arc::new(MockExec)).await.unwrap();
        let port = srv.port;
        let token = srv.bearer_token.clone();

        let body = json!({"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}).to_string();

        // 1. Missing Authorization header -> 401
        let no_auth = format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            port, body.len(), body
        );
        let (s1, _) = send_raw_http(port, &no_auth).await;
        assert_eq!(s1, 401);

        // 2. Wrong Bearer token -> 401
        let bad_auth = format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer wrongtoken\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            port, body.len(), body
        );
        let (s2, _) = send_raw_http(port, &bad_auth).await;
        assert_eq!(s2, 401);

        // 3. Valid Bearer token -> 200 and lists all 6 tools including read_module_notes
        let good_auth = format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            port, token, body.len(), body
        );
        let (s3, b3) = send_raw_http(port, &good_auth).await;
        assert_eq!(s3, 200);
        let v3: Value = serde_json::from_str(&b3).unwrap();
        let tools = v3["result"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 8);
        assert!(tools
            .iter()
            .any(|t| t["name"].as_str() == Some("read_module_notes")));
        assert!(tools
            .iter()
            .any(|t| t["name"].as_str() == Some("create_module")));
        assert!(tools
            .iter()
            .any(|t| t["name"].as_str() == Some("move_items")));

        // 4. Valid tools/call routes to executor
        let call_body = json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": { "name": "read_note", "arguments": { "id": 42 } }
        })
        .to_string();
        let call_req = format!(
            "POST /mcp HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            port, token, call_body.len(), call_body
        );
        let (s4, b4) = send_raw_http(port, &call_req).await;
        assert_eq!(s4, 200);
        let v4: Value = serde_json::from_str(&b4).unwrap();
        assert_eq!(v4["result"]["isError"], false);
        assert!(v4["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("read_note"));

        srv.stop();
    }
}
