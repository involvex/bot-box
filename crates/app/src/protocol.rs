//! Rust mirror of `packages/protocol` event shapes. Fixtures are shared JSON files.

use serde::Deserialize;

#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
#[allow(dead_code)] // mirrored for fixture parity with packages/protocol
pub enum BotBoxEvent {
    Delta {
        #[serde(rename = "sessionId")]
        session_id: String,
        #[serde(rename = "agentId")]
        agent_id: String,
        text: String,
    },
    ToolCall {
        #[serde(rename = "sessionId")]
        session_id: String,
        #[serde(rename = "agentId")]
        agent_id: String,
        #[serde(rename = "callId")]
        call_id: String,
        name: String,
        #[serde(rename = "argumentsJson")]
        arguments_json: String,
    },
    Done {
        #[serde(rename = "sessionId")]
        session_id: String,
        #[serde(rename = "agentId")]
        agent_id: String,
        #[serde(rename = "finishReason")]
        finish_reason: String,
    },
    Error {
        #[serde(rename = "sessionId")]
        session_id: Option<String>,
        #[serde(rename = "agentId")]
        agent_id: Option<String>,
        code: String,
        message: String,
    },
    QueueStatus {
        #[serde(rename = "taskId")]
        task_id: String,
        #[serde(rename = "agentId")]
        agent_id: String,
        status: String,
        detail: Option<String>,
    },
    AgentMsg {
        #[serde(rename = "fromAgentId")]
        from_agent_id: String,
        #[serde(rename = "toAgentId")]
        to_agent_id: String,
        #[serde(rename = "messageId")]
        message_id: String,
        body: String,
        #[serde(rename = "createdAt")]
        created_at: String,
    },
    FileMeta {
        #[serde(rename = "fileId")]
        file_id: String,
        #[serde(rename = "agentId")]
        agent_id: String,
        name: String,
        size: u64,
        sha256: String,
        owner: String,
    },
    FileChunk {
        #[serde(rename = "fileId")]
        file_id: String,
        #[serde(rename = "agentId")]
        agent_id: String,
        index: u32,
        #[serde(rename = "dataBase64")]
        data_base64: String,
        last: bool,
    },
    Workspace {
        #[serde(rename = "agentId")]
        agent_id: String,
        path: String,
        label: String,
    },
    RunnerStatus {
        #[serde(rename = "runnerId")]
        runner_id: String,
        status: String,
        detail: Option<String>,
    },
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    fn fixtures_dir() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../packages/protocol/fixtures")
    }

    #[test]
    fn every_shared_fixture_deserializes() {
        let dir = fixtures_dir();
        let entries = fs::read_dir(&dir).unwrap_or_else(|e| panic!("fixtures dir {:?}: {e}", dir));
        let mut count = 0usize;
        for entry in entries {
            let entry = entry.expect("dir entry");
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            let raw = fs::read_to_string(&path).expect("read fixture");
            let parsed: BotBoxEvent =
                serde_json::from_str(&raw).unwrap_or_else(|e| panic!("{:?}: {e}", path));
            match parsed {
                BotBoxEvent::Delta { .. }
                | BotBoxEvent::ToolCall { .. }
                | BotBoxEvent::Done { .. }
                | BotBoxEvent::Error { .. }
                | BotBoxEvent::QueueStatus { .. }
                | BotBoxEvent::AgentMsg { .. }
                | BotBoxEvent::FileMeta { .. }
                | BotBoxEvent::FileChunk { .. }
                | BotBoxEvent::Workspace { .. }
                | BotBoxEvent::RunnerStatus { .. } => {}
            }
            count += 1;
        }
        assert!(count >= 10, "expected at least 10 fixtures, got {count}");
    }
}
