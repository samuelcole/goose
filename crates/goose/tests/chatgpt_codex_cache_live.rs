//! Live check of prompt-cache reuse on the ChatGPT Codex backend.
//!
//! Ignored by default: it signs in with a real ChatGPT account and spends a little of
//! its allowance. Run it with a throwaway `GOOSE_PATH_ROOT` whose
//! `config/chatgpt_codex/tokens.json` holds a sign-in:
//!
//! ```sh
//! GOOSE_PATH_ROOT=<dir> CODEX_CACHE_MODEL=gpt-6.3-astra \
//!   cargo test -p goose --test chatgpt_codex_cache_live -- --ignored --nocapture
//! ```
//!
//! Each arm replays the same growing conversation with its own fresh prefix, and prints
//! every request's input and cached tokens.

use goose::conversation::message::Message;
use goose::providers::create;
use goose::session_context::with_session_id;
use oi_kit_providers::model::ModelConfig;
use rmcp::model::Tool;
use rmcp::object;
use std::collections::HashMap;
use std::sync::Arc;

const STEPS: usize = 6;

fn sys_chars() -> usize {
    std::env::var("CODEX_CACHE_SYSTEM_CHARS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(60_000)
}

fn filler(seed: u64, chars: usize) -> String {
    const WORDS: &[&str] = &[
        "film",
        "critic",
        "drummer",
        "tempo",
        "teacher",
        "practice",
        "audience",
        "score",
        "review",
        "rhythm",
        "ambition",
        "cost",
        "studio",
        "scene",
        "editor",
        "cut",
        "light",
        "frame",
        "story",
        "craft",
        "integrity",
        "school",
        "jazz",
        "band",
        "solo",
        "night",
    ];
    let mut state = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
    let mut out = String::with_capacity(chars + 16);
    while out.len() < chars {
        state = state
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        out.push_str(WORDS[(state >> 33) as usize % WORDS.len()]);
        out.push(' ');
    }
    out
}

fn tool(name: &str) -> Tool {
    Tool::new(
        name.to_string(),
        format!("Reads {name} from the open page."),
        object!({ "type": "object", "properties": { "q": { "type": "string" } } }),
    )
}

struct Arm {
    name: &'static str,
    session: bool,
    tools_change_at: Option<usize>,
}

async fn run_arm(
    provider: Arc<dyn goose::providers::base::Provider>,
    model: &ModelConfig,
    arm: &Arm,
) {
    let nonce = uuid::Uuid::new_v4().to_string();
    let system = format!("Probe {nonce}. {}", filler(1, sys_chars()));
    let mut tools = vec![tool("webpane_open"), tool("webpane_read")];
    let mut messages =
        vec![Message::user().with_text(format!("{}\nReply with one word.", filler(2, 2_000)))];
    for step in 0..STEPS {
        if arm.tools_change_at == Some(step) {
            tools.insert(0, tool("example_com_page__get_scores"));
        }
        let call = provider.complete(model, &system, &messages, &tools);
        let started = std::time::Instant::now();
        let (reply, usage) = if arm.session {
            with_session_id(Some(format!("probe-{nonce}")), call).await
        } else {
            call.await
        }
        .expect("completion");
        println!(
            "PROBE arm={} step={} input={} cached={} elapsed_ms={}",
            arm.name,
            step,
            usage.usage.input_tokens.unwrap_or(-1),
            usage.usage.cache_read_input_tokens.unwrap_or(-1),
            started.elapsed().as_millis()
        );
        messages.push(reply);
        messages.push(Message::user().with_text(format!(
            "Page text:\n{}\nReply with one word.",
            filler(10 + step as u64, 4_000)
        )));
    }
}

#[tokio::test]
#[ignore]
async fn codex_prompt_cache_reuse() {
    let model_name =
        std::env::var("CODEX_CACHE_MODEL").unwrap_or_else(|_| "gpt-6.3-astra".to_string());
    let model = ModelConfig::new(model_name).with_merged_request_params(HashMap::from([(
        "thinking_effort".to_string(),
        serde_json::json!("low"),
    )]));
    let provider = create("chatgpt_codex", Vec::new()).await.expect("provider");
    let only = std::env::var("CODEX_CACHE_ARMS").unwrap_or_default();
    let arms = [
        Arm {
            name: "no_key",
            session: false,
            tools_change_at: None,
        },
        Arm {
            name: "key",
            session: true,
            tools_change_at: None,
        },
        Arm {
            name: "key_tools_change",
            session: true,
            tools_change_at: Some(3),
        },
    ];
    let arms = arms
        .iter()
        .filter(|arm| only.is_empty() || only.split(',').any(|n| n == arm.name));
    for arm in arms {
        run_arm(provider.clone(), &model, arm).await;
    }
}
