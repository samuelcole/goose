#![recursion_limit = "256"]
#[allow(dead_code)]
#[path = "acp_common_tests/mod.rs"]
mod common_tests;

use common_tests::fixtures::server::AcpServerConnection;
use common_tests::fixtures::{
    run_test, send_custom, Connection, OpenAiFixture, TestConnectionConfig,
};
use goose::acp::server::AcpProviderFactory;
use goose::config::base::CONFIG_YAML_NAME;
use goose::config::paths::Paths;
use goose::config::Config;
use goose_test_support::{IgnoreSessionId, TEST_MODEL};
use serial_test::serial;
use std::sync::Arc;

fn write_config(config_dir: &std::path::Path, contents: &str) {
    std::fs::create_dir_all(config_dir).unwrap();
    std::fs::write(config_dir.join(CONFIG_YAML_NAME), contents).unwrap();
}

const METHOD: &str = "_goose/unstable/providers/complete";

const SUCCESS_RESPONSE: &str = concat!(
    r#"data: {"id":"chatcmpl-test","object":"chat.completion.chunk","created":1766229303,"model":"gpt-4.1","choices":[{"index":0,"delta":{"role":"assistant","content":"Hello from your provider"},"finish_reason":null}]}"#,
    "\n\n",
    r#"data: {"id":"chatcmpl-test","object":"chat.completion.chunk","created":1766229303,"model":"gpt-4.1","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":3,"total_tokens":8}}"#,
    "\n\n",
    "data: [DONE]\n\n",
);

/// A full round trip: the configured provider and model answer directly,
/// with exactly the given system prompt and messages, no tools, and no
/// session left behind.
#[test]
#[serial]
fn provider_complete_returns_the_reply_with_no_tools_and_no_session() {
    let _env = env_lock::lock_env([
        ("GOOSE_DISABLE_KEYRING", Some("1")),
        ("GOOSE_PROVIDER", None),
        ("GOOSE_MODEL", None),
    ]);

    run_test(async move {
        let config_dir = Paths::config_dir();
        write_config(
            &config_dir,
            &format!(
                "GOOSE_MODEL: {TEST_MODEL}\nGOOSE_PROVIDER: openai\nGOOSE_DISABLE_KEYRING: true\n"
            ),
        );
        Config::global().invalidate_secrets_cache();

        let openai = OpenAiFixture::new(
            vec![("a page asked a question".to_string(), SUCCESS_RESPONSE)],
            Arc::new(IgnoreSessionId),
        )
        .await;
        let bodies = openai.received_bodies_handle();

        let conn = AcpServerConnection::new(
            TestConnectionConfig {
                data_root: config_dir.clone(),
                ..Default::default()
            },
            openai,
        )
        .await;

        let result = send_custom(
            conn.cx(),
            METHOD,
            serde_json::json!({
                "system": "You are a helpful assistant embedded in a web page.",
                "messages": [
                    {"role": "user", "text": "a page asked a question"},
                ],
            }),
        )
        .await
        .expect("provider completion should succeed");

        assert_eq!(
            result["text"],
            serde_json::json!("Hello from your provider")
        );

        let sent = bodies.lock().unwrap().clone();
        assert_eq!(sent.len(), 1, "expected exactly one completion request");
        let body: serde_json::Value = serde_json::from_str(&sent[0]).unwrap();
        let messages = body["messages"]
            .as_array()
            .expect("messages should be an array");
        assert_eq!(
            messages.len(),
            2,
            "expected exactly the system and user turn, got {body}"
        );
        assert_eq!(messages[0]["role"], serde_json::json!("system"));
        assert_eq!(
            messages[0]["content"],
            serde_json::json!("You are a helpful assistant embedded in a web page.")
        );
        assert_eq!(messages[1]["role"], serde_json::json!("user"));
        assert_eq!(
            messages[1]["content"],
            serde_json::json!("a page asked a question")
        );
        assert!(
            body.get("tools").is_none(),
            "no tools should be sent to the provider: {body}"
        );

        let sessions = conn
            .list_sessions()
            .await
            .expect("list_sessions should succeed");
        assert!(
            sessions.sessions.is_empty(),
            "no session should be created by a one-shot completion"
        );
    });
}

/// With no provider configured, the method fails before touching any
/// provider.
#[test]
#[serial]
fn provider_complete_requires_a_configured_provider() {
    let _env = env_lock::lock_env([
        ("GOOSE_DISABLE_KEYRING", Some("1")),
        ("GOOSE_PROVIDER", None),
        ("GOOSE_MODEL", None),
    ]);

    run_test(async move {
        let config_dir = Paths::config_dir();
        write_config(&config_dir, "GOOSE_DISABLE_KEYRING: true\n");
        Config::global().invalidate_secrets_cache();

        let openai = OpenAiFixture::new(vec![], Arc::new(IgnoreSessionId)).await;
        let conn = AcpServerConnection::new(
            TestConnectionConfig {
                data_root: config_dir.clone(),
                ..Default::default()
            },
            openai,
        )
        .await;

        let error = send_custom(
            conn.cx(),
            METHOD,
            serde_json::json!({
                "messages": [{"role": "user", "text": "hello"}],
            }),
        )
        .await
        .expect_err("completion should fail without a configured provider");

        assert_eq!(error.code, agent_client_protocol::ErrorCode::InvalidParams);
        assert!(error.to_string().contains("No model is configured"));
    });
}

/// An ACP provider is another agent, with tools of its own: a page's prompt
/// must never run inside one.
#[test]
#[serial]
fn provider_complete_refuses_an_acp_agent_provider() {
    let _env = env_lock::lock_env([
        ("GOOSE_DISABLE_KEYRING", Some("1")),
        ("GOOSE_PROVIDER", None),
        ("GOOSE_MODEL", None),
    ]);

    run_test(async move {
        let config_dir = Paths::config_dir();
        write_config(
            &config_dir,
            "GOOSE_MODEL: current\nGOOSE_PROVIDER: claude-acp\nGOOSE_DISABLE_KEYRING: true\n",
        );
        Config::global().invalidate_secrets_cache();

        let openai = OpenAiFixture::new(vec![], Arc::new(IgnoreSessionId)).await;
        let bodies = openai.received_bodies_handle();
        let conn = AcpServerConnection::new(
            TestConnectionConfig {
                data_root: config_dir.clone(),
                ..Default::default()
            },
            openai,
        )
        .await;

        let error = send_custom(
            conn.cx(),
            METHOD,
            serde_json::json!({
                "messages": [{"role": "user", "text": "hello"}],
            }),
        )
        .await
        .expect_err("completion should refuse an ACP agent provider");

        assert_eq!(error.code, agent_client_protocol::ErrorCode::InvalidParams);
        assert!(error.to_string().contains("can't answer one-shot prompts"));
        assert!(bodies.lock().unwrap().is_empty());
    });
}

async fn connect_with_configured_provider() -> AcpServerConnection {
    let config_dir = Paths::config_dir();
    write_config(
        &config_dir,
        &format!(
            "GOOSE_MODEL: {TEST_MODEL}\nGOOSE_PROVIDER: openai\nGOOSE_DISABLE_KEYRING: true\n"
        ),
    );
    Config::global().invalidate_secrets_cache();

    let openai = OpenAiFixture::new(vec![], Arc::new(IgnoreSessionId)).await;
    AcpServerConnection::new(
        TestConnectionConfig {
            data_root: config_dir.clone(),
            ..Default::default()
        },
        openai,
    )
    .await
}

/// Empty messages are rejected before any provider call is attempted.
#[test]
#[serial]
fn provider_complete_rejects_empty_messages() {
    let _env = env_lock::lock_env([
        ("GOOSE_DISABLE_KEYRING", Some("1")),
        ("GOOSE_PROVIDER", None),
        ("GOOSE_MODEL", None),
    ]);

    run_test(async move {
        let conn = connect_with_configured_provider().await;

        let error = send_custom(conn.cx(), METHOD, serde_json::json!({ "messages": [] }))
            .await
            .expect_err("empty messages should be rejected");

        assert_eq!(error.code, agent_client_protocol::ErrorCode::InvalidParams);
    });
}

/// A conversation that doesn't end on a user turn is rejected: there would
/// be nothing for the provider to answer.
#[test]
#[serial]
fn provider_complete_rejects_a_trailing_assistant_message() {
    let _env = env_lock::lock_env([
        ("GOOSE_DISABLE_KEYRING", Some("1")),
        ("GOOSE_PROVIDER", None),
        ("GOOSE_MODEL", None),
    ]);

    run_test(async move {
        let conn = connect_with_configured_provider().await;

        let error = send_custom(
            conn.cx(),
            METHOD,
            serde_json::json!({
                "messages": [
                    {"role": "user", "text": "hello"},
                    {"role": "assistant", "text": "hi there"},
                ],
            }),
        )
        .await
        .expect_err("a trailing assistant message should be rejected");

        assert_eq!(error.code, agent_client_protocol::ErrorCode::InvalidParams);
    });
}

/// A provider factory that records every provider goose asks it for, and has
/// none to give.
fn recording_factory() -> (AcpProviderFactory, Arc<std::sync::Mutex<Vec<String>>>) {
    let asked = Arc::new(std::sync::Mutex::new(Vec::new()));
    let log = asked.clone();
    let factory: AcpProviderFactory = Arc::new(move |name: String| {
        log.lock().unwrap().push(name.clone());
        Box::pin(async move { Err(anyhow::anyhow!("no {name} provider in this test")) })
    });
    (factory, asked)
}

async fn connect_recording(
    config_yaml: &str,
) -> (AcpServerConnection, Arc<std::sync::Mutex<Vec<String>>>) {
    let config_dir = Paths::config_dir();
    write_config(&config_dir, config_yaml);
    Config::global().invalidate_secrets_cache();
    let (factory, asked) = recording_factory();
    let openai = OpenAiFixture::new(vec![], Arc::new(IgnoreSessionId)).await;
    let conn = AcpServerConnection::new(
        TestConnectionConfig {
            data_root: config_dir.clone(),
            provider_factory: Some(factory),
            ..Default::default()
        },
        openai,
    )
    .await;
    (conn, asked)
}

/// Skink's background summaries ask for goose's own local model by name:
/// only the local engine is asked for, never the configured provider (which
/// may be remote), and a model that can't run is an error, not a fallback.
#[test]
#[serial]
fn provider_complete_with_a_local_model_never_asks_for_the_configured_provider() {
    let _env = env_lock::lock_env([
        ("GOOSE_DISABLE_KEYRING", Some("1")),
        ("GOOSE_PROVIDER", None),
        ("GOOSE_MODEL", None),
    ]);

    run_test(async move {
        let (conn, asked) = connect_recording(&format!(
            "GOOSE_MODEL: {TEST_MODEL}\nGOOSE_PROVIDER: openai\nGOOSE_DISABLE_KEYRING: true\n"
        ))
        .await;
        asked.lock().unwrap().clear();

        let error = send_custom(
            conn.cx(),
            METHOD,
            serde_json::json!({
                "messages": [{"role": "user", "text": "what was said"}],
                "localModel": "nobody/not-downloaded-GGUF:Q4_K_M",
            }),
        )
        .await
        .expect_err("a local model that can't run should fail, not fall back");

        assert!(
            error
                .to_string()
                .contains("nobody/not-downloaded-GGUF:Q4_K_M"),
            "the error should name the local model: {error}"
        );
        assert_eq!(
            *asked.lock().unwrap(),
            vec!["local".to_string()],
            "only goose's local engine may be asked for"
        );
    });
}

/// A local model needs no configured provider at all.
#[test]
#[serial]
fn provider_complete_with_a_local_model_needs_no_configured_provider() {
    let _env = env_lock::lock_env([
        ("GOOSE_DISABLE_KEYRING", Some("1")),
        ("GOOSE_PROVIDER", None),
        ("GOOSE_MODEL", None),
    ]);

    run_test(async move {
        let (conn, asked) = connect_recording("GOOSE_DISABLE_KEYRING: true\n").await;
        asked.lock().unwrap().clear();

        let error = send_custom(
            conn.cx(),
            METHOD,
            serde_json::json!({
                "messages": [{"role": "user", "text": "hello"}],
                "localModel": "nobody/not-downloaded-GGUF:Q4_K_M",
            }),
        )
        .await
        .expect_err("the stand-in local engine has no model to run");

        assert!(
            !error.to_string().contains("No model is configured"),
            "a local model shouldn't need the configured provider: {error}"
        );
        assert_eq!(*asked.lock().unwrap(), vec!["local".to_string()]);
    });
}
