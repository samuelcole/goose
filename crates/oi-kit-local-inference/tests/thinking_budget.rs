//! Checks a thinking model's token budget end to end, with a real GGUF model
//! in the llama.cpp path.
//!
//! Needs a real model, so it is ignored by default. Run it with:
//!
//! ```sh
//! LOCAL_INFERENCE_THINKING_TEST_MODEL=<GGUF path or Hugging Face model id> \
//!   cargo test -p oi-kit-local-inference --test thinking_budget -- --ignored --nocapture
//! ```
//!
//! A Qwen-family model is expected: it opens thinking with `<think>` and its
//! chat template supports `enable_thinking`.
//!
//! Both checks run in one `#[tokio::test]` function, sharing one provider and
//! one `set_model_settings_resolver` call: the resolver is a process-wide
//! `OnceLock` (see `config_resolver.rs`), so a second test function in this
//! binary calling it again would be silently ignored and would really run
//! against the first test's settings.

use oi_kit_local_inference::config_resolver::set_model_settings_resolver;
use oi_kit_local_inference::model::ModelSettings;
use oi_kit_local_inference::LocalInferenceProvider;
use oi_kit_provider_types::base::Provider;
use oi_kit_provider_types::conversation::message::Message;
use oi_kit_provider_types::model::ModelConfig;
use oi_kit_provider_types::thinking::ThinkingEffort;
use std::time::Instant;

/// Qwen's own wording for a forced end of thinking (mirrors
/// `thinking_budget::FORCED_THINKING_MESSAGE`, which isn't visible outside
/// the crate).
const FORCED_THINKING_MESSAGE: &str =
    "Considering the limited time by the user, I have to give the solution based on the thinking directly now.";

/// A configured budget of 128 tokens. `thinking_effort_off_returns_no_thinking`
/// below relies on `thinking_effort: Off` turning thinking off regardless of
/// this budget, so one resolver serves both checks.
fn settings_with_budget_128(_model_id: &str) -> anyhow::Result<Option<ModelSettings>> {
    Ok(Some(ModelSettings {
        thinking_budget: Some(128),
        ..ModelSettings::default()
    }))
}

fn test_model() -> String {
    std::env::var("LOCAL_INFERENCE_THINKING_TEST_MODEL")
        .expect("set LOCAL_INFERENCE_THINKING_TEST_MODEL to a GGUF path or model id")
}

fn thinking_text(reply: &Message) -> String {
    reply
        .content
        .iter()
        .filter_map(|c| c.as_thinking())
        .map(|t| t.thinking.as_str())
        .collect::<Vec<_>>()
        .join("")
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a local model; set LOCAL_INFERENCE_THINKING_TEST_MODEL"]
async fn a_token_budget_forces_thinking_closed_and_thinking_effort_off_disables_it() {
    let model = test_model();
    set_model_settings_resolver(settings_with_budget_128);
    let provider = LocalInferenceProvider::from_env().await.unwrap();

    // (a) A 128-token budget on a multi-step question should force the
    // thinking block closed with goose's budget message, and the model
    // should still answer.
    let budgeted_config = ModelConfig::new(&model).with_max_tokens(Some(1500));
    let started = Instant::now();
    let (budgeted_reply, _usage) = provider
        .complete(
            &budgeted_config,
            "Be brief.",
            &[Message::user().with_text(
                "Work through, step by step, whether 8191 is a prime number, \
                 then give the answer.",
            )],
            &[],
        )
        .await
        .expect("turn failed");
    let elapsed = started.elapsed();

    let thinking = thinking_text(&budgeted_reply);
    let answer = budgeted_reply.as_concat_text();
    println!("(a) thinking ({} chars): {:?}", thinking.len(), thinking);
    println!("(a) answer: {:?}", answer);
    println!("(a) elapsed: {:.1}s", elapsed.as_secs_f64());

    assert!(
        !thinking.is_empty(),
        "expected the model to think before answering"
    );
    assert!(
        thinking.contains(FORCED_THINKING_MESSAGE),
        "a 128-token thinking budget on a multi-step question should force the \
         close with goose's budget message; thinking was: {thinking:?}"
    );
    assert!(
        !answer.trim().is_empty(),
        "the model must still answer after being forced out of thinking"
    );
    // Not a hard wall-clock assertion: a shared GPU can make any single run
    // slower without the budget being broken. The forced-message check above
    // is what proves the budget actually bit; this is just for the record.
    println!(
        "(a) took {elapsed:?} to answer a question the model would otherwise \
         have been free to think about unboundedly"
    );

    // (b) thinking_effort Off must turn thinking off entirely, regardless of
    // the 128-token budget configured on the model.
    let off_config = ModelConfig::new(&model)
        .with_max_tokens(Some(64))
        .with_thinking_effort(ThinkingEffort::Off);
    let (off_reply, _usage) = provider
        .complete(
            &off_config,
            "Be brief.",
            &[Message::user().with_text("Say hello in one short sentence.")],
            &[],
        )
        .await
        .expect("turn failed");

    let off_thinking = thinking_text(&off_reply);
    println!("(b) thinking with thinking_effort=Off: {off_thinking:?}");
    assert!(
        off_thinking.trim().is_empty(),
        "thinking_effort Off should turn thinking off entirely; got: {off_thinking:?}"
    );
    assert!(!off_reply.as_concat_text().trim().is_empty());
}
