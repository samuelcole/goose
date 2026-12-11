//! Measures whether a follow-up turn reuses the work done on the shared start
//! of the prompt (the system prompt and earlier messages).
//!
//! Needs a real model, so it is ignored by default. Run it with:
//!
//! ```sh
//! LOCAL_INFERENCE_PREFIX_TEST_MODEL=<GGUF path or Hugging Face model id> \
//!   cargo test -p oi-kit-local-inference --test prompt_prefix_reuse -- --ignored --nocapture
//! ```

use oi_kit_local_inference::config_resolver::set_model_settings_resolver;
use oi_kit_local_inference::model::{ModelSettings, SamplingConfig};
use oi_kit_local_inference::{evict_model, LocalInferenceProvider};
use oi_kit_provider_types::base::Provider;
use oi_kit_provider_types::conversation::message::Message;
use oi_kit_provider_types::model::ModelConfig;
use std::collections::HashMap;
use std::time::{Duration, Instant};

fn long_system_prompt() -> String {
    let mut prompt = String::from(
        "You are a helpful assistant. Answer in one short sentence. \
         The reference notes below describe tools you will not need today.\n\n",
    );
    for i in 0..300 {
        prompt.push_str(&format!(
            "Tool note {i}: the tool named helper_{i} takes a path and a count, \
             reads up to count lines from the file at path, and returns them with \
             their line numbers. It fails when the file is missing or unreadable.\n"
        ));
    }
    prompt
}

/// Greedy sampling, so a reused context and a fresh one must give the same reply.
fn greedy_settings(_model_id: &str) -> anyhow::Result<Option<ModelSettings>> {
    Ok(Some(ModelSettings {
        sampling: SamplingConfig::Greedy,
        ..ModelSettings::default()
    }))
}

async fn timed_turn(
    provider: &LocalInferenceProvider,
    config: &ModelConfig,
    system: &str,
    messages: &[Message],
) -> (Message, Duration) {
    let started = Instant::now();
    let (reply, _usage) = provider
        .complete(config, system, messages, &[])
        .await
        .expect("turn failed");
    (reply, started.elapsed())
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a local model; set LOCAL_INFERENCE_PREFIX_TEST_MODEL"]
async fn follow_up_turn_reuses_the_shared_prompt_prefix() {
    let model = std::env::var("LOCAL_INFERENCE_PREFIX_TEST_MODEL")
        .expect("set LOCAL_INFERENCE_PREFIX_TEST_MODEL to a GGUF path or model id");
    set_model_settings_resolver(greedy_settings);
    let provider = LocalInferenceProvider::from_env().await.unwrap();
    let mut config = ModelConfig::new(&model).with_max_tokens(Some(16));
    config.request_params = Some(HashMap::from([(
        "enable_thinking".to_string(),
        serde_json::json!(false),
    )]));
    let system = long_system_prompt();

    // Warm-up loads the model, so the timed turns measure prompt work only.
    let warm_up = [Message::user().with_text("Say hello.")];
    timed_turn(&provider, &config, "Be brief.", &warm_up).await;

    let first = vec![Message::user().with_text("What's 17 times 23?")];
    let (first_reply, first_time) = timed_turn(&provider, &config, &system, &first).await;

    let mut second = first.clone();
    second.push(first_reply);
    second.push(Message::user().with_text("What's the capital of Australia?"));
    let (second_reply, second_time) = timed_turn(&provider, &config, &system, &second).await;

    // The same follow-up from a fresh context must read the same.
    evict_model(&model).await.unwrap();
    let (fresh_reply, _) = timed_turn(&provider, &config, &system, &second).await;
    assert_eq!(
        second_reply.as_concat_text(),
        fresh_reply.as_concat_text(),
        "a reused context must answer exactly as a fresh one does"
    );
    println!("follow-up reply: {:?}", second_reply.as_concat_text());

    println!(
        "first turn: {:.2}s, follow-up turn: {:.2}s",
        first_time.as_secs_f64(),
        second_time.as_secs_f64()
    );
    assert!(
        second_time < first_time / 2,
        "the follow-up turn ({second_time:?}) should take well under half the first turn \
         ({first_time:?}), since only its new end needs processing"
    );
}
