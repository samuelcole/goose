//! Recovers a tool call that llama.cpp's Gemma 4 PEG grammar silently drops.
//!
//! Stub for red: always reports no recovered call.

#![allow(unused_imports)]

use rmcp::model::{CallToolRequestParams, ErrorCode, ErrorData};
use serde_json::{Map, Value};

pub(crate) fn recover_dropped_tool_call(
    _generation_prompt: &str,
    _generated_text: &str,
) -> Option<Result<CallToolRequestParams, ErrorData>> {
    None
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::thinking_budget::FORCED_THINKING_MESSAGE;

    fn ok_call(result: Option<Result<CallToolRequestParams, ErrorData>>) -> CallToolRequestParams {
        result
            .expect("expected a recovered call")
            .expect("expected Ok")
    }

    fn err(result: Option<Result<CallToolRequestParams, ErrorData>>) -> ErrorData {
        result
            .expect("expected a recovered call")
            .expect_err("expected Err")
    }

    const GENERATION_PROMPT: &str = "<|turn>model\n";

    #[test]
    fn e2b_evidence_single_string_argument() {
        let text = "…I will start by calling `web-search`.<channel|><|tool_call>call:web-search{query:<|\"|>Oscar contenders 2026<|\"|>}<tool_call|>";
        let call = ok_call(recover_dropped_tool_call(GENERATION_PROMPT, text));
        assert_eq!(call.name, "web-search");
        assert_eq!(
            call.arguments.unwrap().get("query").unwrap(),
            "Oscar contenders 2026"
        );
    }

    #[test]
    fn e4b_evidence_array_argument() {
        let text = "…I will start with `web-search`.<channel|><|tool_call>call:web-search{queries:[<|\"|>Oscar contenders this year<|\"|>]}<tool_call|>";
        let call = ok_call(recover_dropped_tool_call(GENERATION_PROMPT, text));
        assert_eq!(call.name, "web-search");
        assert_eq!(
            call.arguments.unwrap().get("queries").unwrap(),
            &Value::Array(vec![Value::String(
                "Oscar contenders this year".to_string()
            )])
        );
    }

    #[test]
    fn e4b_evidence_json_quoted_value() {
        let text = "…I will use the `web-search` tool.<channel|><|tool_call>call:web-search{query: \"Oscar contenders 2026\"}<tool_call|>";
        let call = ok_call(recover_dropped_tool_call(GENERATION_PROMPT, text));
        assert_eq!(call.name, "web-search");
        assert_eq!(
            call.arguments.unwrap().get("query").unwrap(),
            "Oscar contenders 2026"
        );
    }

    #[test]
    fn all_value_types_nested() {
        let text = "<channel|><|tool_call>call:x{a:1, b:-2.5e3, c:true, d:false, e:null, f:{g:[1,<|\"|>x<|\"|>,{}]}, h:[]}<tool_call|>";
        let call = ok_call(recover_dropped_tool_call(GENERATION_PROMPT, text));
        let args = call.arguments.unwrap();
        assert_eq!(args.get("a").unwrap(), &json_num(1));
        assert_eq!(args.get("b").unwrap(), &json_num(-2500));
        assert_eq!(args.get("c").unwrap(), &Value::Bool(true));
        assert_eq!(args.get("d").unwrap(), &Value::Bool(false));
        assert_eq!(args.get("e").unwrap(), &Value::Null);
        let f = args.get("f").unwrap().as_object().unwrap();
        let g = f.get("g").unwrap().as_array().unwrap();
        assert_eq!(g[0], json_num(1));
        assert_eq!(g[1], Value::String("x".to_string()));
        assert_eq!(g[2], Value::Object(Map::new()));
        assert_eq!(args.get("h").unwrap(), &Value::Array(vec![]));
    }

    fn json_num(n: i64) -> Value {
        Value::Number(serde_json::Number::from(n))
    }

    #[test]
    fn string_with_special_characters_comes_back_verbatim() {
        let raw = "https://a.example/x?q=1,2{3}:4 \"q\"\nline";
        let text = format!("<channel|><|tool_call>call:x{{a:<|\"|>{raw}<|\"|>}}<tool_call|>");
        let call = ok_call(recover_dropped_tool_call(GENERATION_PROMPT, &text));
        assert_eq!(call.arguments.unwrap().get("a").unwrap(), raw);
    }

    #[test]
    fn empty_dict_and_no_arguments_call() {
        let text = "<channel|><|tool_call>call:x{}<tool_call|>";
        let call = ok_call(recover_dropped_tool_call(GENERATION_PROMPT, text));
        assert_eq!(call.arguments.unwrap(), Map::new());

        let text2 = "<channel|><|tool_call>call:foo<tool_call|>";
        let call2 = ok_call(recover_dropped_tool_call(GENERATION_PROMPT, text2));
        assert_eq!(call2.name, "foo");
        assert!(call2.arguments.is_none());
    }

    #[test]
    fn a_call_only_inside_thinking_is_ignored() {
        let text = "<|channel>thought … <|tool_call>call:developer__shell{command:<|\"|>rm -rf x<|\"|>}<tool_call|> … <channel|>Plain answer.";
        assert_eq!(recover_dropped_tool_call(GENERATION_PROMPT, text), None);
    }

    #[test]
    fn generation_prompt_ending_mid_thinking_decides_whether_the_first_marker_is_inside() {
        let prompt = "<|channel>thought\n";
        let marker_before_close =
            "r <|tool_call>call:x{a:<|\"|>b<|\"|>}<tool_call|> more<channel|>Answer.";
        assert_eq!(recover_dropped_tool_call(prompt, marker_before_close), None);

        let marker_after_close =
            "reasoning<channel|><|tool_call>call:web-search{query:<|\"|>x<|\"|>}<tool_call|>";
        let call = ok_call(recover_dropped_tool_call(prompt, marker_after_close));
        assert_eq!(call.name, "web-search");
    }

    #[test]
    fn forced_thinking_close_still_counts_as_inside_or_outside_correctly() {
        let still_inside =
            format!("r <|tool_call>call:x{{a:<|\"|>b{FORCED_THINKING_MESSAGE}<channel|>Answer.");
        assert_eq!(
            recover_dropped_tool_call("<|channel>thought\n", &still_inside),
            None
        );

        let now_outside = format!(
            "r{FORCED_THINKING_MESSAGE}<channel|><|tool_call>call:web-search{{query:<|\"|>x<|\"|>}}<tool_call|>"
        );
        let call = ok_call(recover_dropped_tool_call(
            "<|channel>thought\n",
            &now_outside,
        ));
        assert_eq!(call.name, "web-search");
    }

    #[test]
    fn plain_answer_and_empty_text_find_nothing() {
        assert_eq!(
            recover_dropped_tool_call(GENERATION_PROMPT, "Just a plain answer."),
            None
        );
        assert_eq!(recover_dropped_tool_call(GENERATION_PROMPT, ""), None);
    }

    #[test]
    fn cut_off_mid_string_names_the_tool_and_says_cut_off() {
        let text = "…<|tool_call>call:web-search{query:<|\"|>Oscar cont";
        let error = err(recover_dropped_tool_call(GENERATION_PROMPT, text));
        assert_eq!(error.code, ErrorCode::INVALID_PARAMS);
        assert!(error.message.contains("web-search"));
        assert!(error.message.contains("cut off"));
    }

    #[test]
    fn cut_off_mid_name_has_no_name_in_the_message() {
        let text = "<|tool_call>call:web-se";
        let error = err(recover_dropped_tool_call(GENERATION_PROMPT, text));
        assert_eq!(error.code, ErrorCode::INVALID_PARAMS);
        assert_eq!(
            error.message,
            "The tool call was cut off before it was complete."
        );
    }

    #[test]
    fn complete_dict_with_no_close_tag_is_still_ok() {
        let text = "<|tool_call>call:web-search{query:<|\"|>x<|\"|>}";
        let call = ok_call(recover_dropped_tool_call(GENERATION_PROMPT, text));
        assert_eq!(call.name, "web-search");
    }

    #[test]
    fn closed_but_malformed_arguments_name_the_tool() {
        let text = "<|tool_call>call:web-search{query:Oscar}<tool_call|>";
        let error = err(recover_dropped_tool_call(GENERATION_PROMPT, text));
        assert!(error.message.contains("web-search"));
    }

    #[test]
    fn text_between_the_dict_and_the_close_tag_is_malformed() {
        let text = "<|tool_call>call:web-search{a:1} junk<tool_call|>";
        let error = err(recover_dropped_tool_call(GENERATION_PROMPT, text));
        assert!(error.message.contains("web-search"));
    }

    #[test]
    fn two_markers_in_content_the_first_name_wins() {
        let text =
            "<|tool_call>call:first{}<tool_call|> then <|tool_call>call:second{}<tool_call|>";
        let call = ok_call(recover_dropped_tool_call(GENERATION_PROMPT, text));
        assert_eq!(call.name, "first");
    }

    #[test]
    fn deeply_nested_arrays_do_not_panic() {
        let mut text = "<|tool_call>call:web-search{a:".to_string();
        for _ in 0..100 {
            text.push('[');
        }
        text.push_str("}<tool_call|>");
        let error = err(recover_dropped_tool_call(GENERATION_PROMPT, &text));
        assert!(error.message.contains("web-search"));
    }

    #[test]
    fn lenient_dict_keys_accept_quotes_and_whitespace() {
        let text1 = "<|tool_call>call:web-search{\"query\": \"x\"}<tool_call|>";
        let call1 = ok_call(recover_dropped_tool_call(GENERATION_PROMPT, text1));
        assert_eq!(call1.arguments.unwrap().get("query").unwrap(), "x");

        let text2 = "<|tool_call>call:web-search{ query : <|\"|>x<|\"|> }<tool_call|>";
        let call2 = ok_call(recover_dropped_tool_call(GENERATION_PROMPT, text2));
        assert_eq!(call2.arguments.unwrap().get("query").unwrap(), "x");
    }
}
