// Some OpenAI-compatible gateways (Otari 0.54, for one) give every streamed
// chunk a fresh `id`. One chat-completions stream is still one response, so
// everything it yields must belong to one message, or the reply renders as
// one message per token.
use futures::StreamExt;
use oi_kit_provider_types::conversation::message::Message;
use oi_kit_provider_types::formats::openai::response_to_streaming_message;

fn chunk(id: &str, delta: &str, finish: Option<&str>) -> String {
    let finish = finish.map_or("null".to_string(), |reason| format!("\"{reason}\""));
    format!(
        r#"data: {{"id":"{id}","object":"chat.completion.chunk","model":"m","choices":[{{"index":0,"delta":{delta},"finish_reason":{finish}}}]}}"#
    )
}

async fn streamed_messages(lines: Vec<String>) -> Vec<Message> {
    let lines: Vec<anyhow::Result<String>> = lines.into_iter().map(Ok).collect();
    response_to_streaming_message(futures::stream::iter(lines))
        .collect::<Vec<_>>()
        .await
        .into_iter()
        .filter_map(|result| result.expect("stream item").0)
        .collect()
}

#[tokio::test]
async fn text_chunks_with_changing_ids_stay_one_message() {
    let messages = streamed_messages(vec![
        chunk(
            "chatcmpl-a",
            r#"{"role":"assistant","content":"hello"}"#,
            None,
        ),
        chunk("chatcmpl-b", r#"{"content":" from"}"#, None),
        chunk("chatcmpl-c", r#"{"content":" Otari"}"#, Some("stop")),
        "data: [DONE]".to_string(),
    ])
    .await;

    assert_eq!(messages.len(), 3);
    assert!(
        messages
            .iter()
            .all(|m| m.id.as_deref() == Some("chatcmpl-a")),
        "every part of one stream must carry the stream's first id: {:?}",
        messages.iter().map(|m| &m.id).collect::<Vec<_>>()
    );
}

#[tokio::test]
async fn tool_call_after_text_with_changing_ids_stays_one_message() {
    let messages = streamed_messages(vec![
        chunk("chatcmpl-a", r#"{"role":"assistant","content":"Let me check."}"#, None),
        chunk(
            "chatcmpl-b",
            r#"{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"get_time","arguments":""}}]}"#,
            None,
        ),
        chunk(
            "chatcmpl-c",
            r#"{"tool_calls":[{"index":0,"function":{"arguments":"{}"}}]}"#,
            Some("tool_calls"),
        ),
        "data: [DONE]".to_string(),
    ])
    .await;

    assert!(messages.len() >= 2);
    assert!(
        messages
            .iter()
            .all(|m| m.id.as_deref() == Some("chatcmpl-a")),
        "ids: {:?}",
        messages.iter().map(|m| &m.id).collect::<Vec<_>>()
    );
}

#[tokio::test]
async fn a_steady_id_is_kept_as_it_was() {
    let messages = streamed_messages(vec![
        chunk(
            "chatcmpl-x",
            r#"{"role":"assistant","content":"one"}"#,
            None,
        ),
        chunk("chatcmpl-x", r#"{"content":" two"}"#, Some("stop")),
        "data: [DONE]".to_string(),
    ])
    .await;

    assert!(messages
        .iter()
        .all(|m| m.id.as_deref() == Some("chatcmpl-x")));
}
