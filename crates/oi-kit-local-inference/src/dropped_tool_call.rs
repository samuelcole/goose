//! Recovers a tool call that llama.cpp's Gemma 4 PEG grammar silently drops.
//!
//! The grammar only accepts tool names from the offered list, and the call
//! repeat has `min = 0`, so a call to a name the model invented (for example
//! calling a *skill* like `web-search` as if it were a tool) parses as zero
//! calls: the whole `<|tool_call>…<tool_call|>` span reaches no delta, and
//! the turn ends with nothing for the agent to answer.
//!
//! This module looks at the raw generated text goose's own streaming parser
//! already discarded, to hand back a [`CallToolRequestParams`] (or a parse
//! error) for whatever the model actually asked to call.

use rmcp::model::{CallToolRequestParams, ErrorCode, ErrorData};
use serde_json::{Map, Value};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ArgsError {
    Incomplete,
    Invalid,
}

/// An argument parser's result: the parsed object, and how many bytes of its
/// input it consumed.
type ArgsResult = Result<(Map<String, Value>, usize), ArgsError>;

struct ToolCallFormat {
    call_start: &'static str,
    call_end: &'static str,
    thinking_start: &'static str,
    thinking_end: &'static str,
    parse_arguments: fn(&str) -> ArgsResult,
}

const FORMATS: &[ToolCallFormat] = &[ToolCallFormat {
    call_start: "<|tool_call>call:",
    call_end: "<tool_call|>",
    thinking_start: "<|channel>",
    thinking_end: "<channel|>",
    parse_arguments: parse_gemma4_arguments,
}];

/// Looks at `generated_text` for a tool call none of `FORMATS`' owning model
/// actually parsed, because its name wasn't one of the tools on offer.
/// `generation_prompt` is the rendered prefix the model's turn started from,
/// needed to tell whether generation started already inside a thinking
/// block. Returns `None` when no format finds a call outside thinking.
pub(crate) fn recover_dropped_tool_call(
    generation_prompt: &str,
    generated_text: &str,
) -> Option<Result<CallToolRequestParams, ErrorData>> {
    FORMATS
        .iter()
        .find_map(|format| format.recover(generation_prompt, generated_text))
}

fn truncated(name: Option<&str>) -> ErrorData {
    let message = match name {
        Some(name) => {
            format!("The call to tool '{name}' was cut off before its arguments were complete.")
        }
        None => "The tool call was cut off before it was complete.".to_string(),
    };
    ErrorData::new(ErrorCode::INVALID_PARAMS, message, None)
}

fn malformed(name: Option<&str>) -> ErrorData {
    let message = match name {
        Some(name) => format!("The arguments of the call to tool '{name}' could not be read."),
        None => "The tool call has no tool name.".to_string(),
    };
    ErrorData::new(ErrorCode::INVALID_PARAMS, message, None)
}

impl ToolCallFormat {
    /// Finds this format's first call marker in `text`, outside any
    /// thinking block, and returns the text that follows it. `generation_prompt`
    /// decides whether the very start of `text` is already inside thinking:
    /// the model's turn starts already there when the rendered prompt it
    /// continues from ends with an unclosed thinking-start tag.
    #[allow(clippy::string_slice)] // Every bound comes from find() on an ASCII marker, or that marker's own byte length; both are char boundaries.
    fn call_in_content<'a>(&self, generation_prompt: &str, text: &'a str) -> Option<&'a str> {
        let starts_inside_thinking = {
            let last_start = generation_prompt.rfind(self.thinking_start);
            let last_end = generation_prompt.rfind(self.thinking_end);
            match (last_start, last_end) {
                (Some(start), end) => end.is_none_or(|end| start > end),
                (None, _) => false,
            }
        };

        let mut rest = text;
        let mut inside_thinking = starts_inside_thinking;
        loop {
            if inside_thinking {
                let end = rest.find(self.thinking_end)?;
                rest = &rest[end + self.thinking_end.len()..];
                inside_thinking = false;
                continue;
            }

            let next_call = rest.find(self.call_start);
            let next_thinking = rest.find(self.thinking_start);
            match (next_call, next_thinking) {
                (Some(call), Some(thinking)) if thinking < call => {
                    rest = &rest[thinking + self.thinking_start.len()..];
                    inside_thinking = true;
                }
                (Some(call), _) => return Some(&rest[call + self.call_start.len()..]),
                (None, Some(thinking)) => {
                    rest = &rest[thinking + self.thinking_start.len()..];
                    inside_thinking = true;
                }
                (None, None) => return None,
            }
        }
    }

    #[allow(clippy::string_slice)] // Every bound comes from find() on an ASCII marker/char, or a parser's own consumed-byte count; both are char boundaries.
    fn recover(
        &self,
        generation_prompt: &str,
        text: &str,
    ) -> Option<Result<CallToolRequestParams, ErrorData>> {
        let after = self.call_in_content(generation_prompt, text)?;

        let close = after.find(self.call_end);
        let brace = after.find('{');

        let brace_first = match (brace, close) {
            (Some(brace), Some(close)) => brace < close,
            (Some(_), None) => true,
            (None, _) => false,
        };

        if brace_first {
            let brace = brace.expect("brace_first implies brace is Some");
            let name = after[..brace].trim();
            if name.is_empty() {
                return Some(Err(malformed(None)));
            }

            return Some(match (self.parse_arguments)(&after[brace..]) {
                Ok((args, consumed)) => {
                    let trailing = after[brace + consumed..].trim_start();
                    let trailing = trailing.strip_prefix(self.call_end).unwrap_or(trailing);
                    if trailing.trim().is_empty() {
                        Ok(CallToolRequestParams::new(name.to_string()).with_arguments(args))
                    } else {
                        Err(malformed(Some(name)))
                    }
                }
                Err(ArgsError::Incomplete) => Err(truncated(Some(name))),
                Err(ArgsError::Invalid) => Err(malformed(Some(name))),
            });
        }

        if let Some(close) = close {
            let name = after[..close].trim();
            return Some(if name.is_empty() {
                Err(malformed(None))
            } else {
                Ok(CallToolRequestParams::new(name.to_string()))
            });
        }

        Some(Err(truncated(None)))
    }
}

const MAX_DEPTH: usize = 32;
const STRING_DELIM: &str = "<|\"|>";

fn skip_ws(s: &str) -> &str {
    s.trim_start()
}

#[allow(clippy::string_slice)] // Every bound comes from find()/char_indices() on an ASCII marker/char or a matched literal's own byte length; all are char boundaries.
fn parse_value(s: &str, depth: usize) -> Result<(Value, usize), ArgsError> {
    let original_len = s.len();
    let trimmed = skip_ws(s);
    let consumed_ws = original_len - trimmed.len();

    if trimmed.is_empty() {
        return Err(ArgsError::Incomplete);
    }

    if let Some(rest) = trimmed.strip_prefix(STRING_DELIM) {
        return match rest.find(STRING_DELIM) {
            Some(end) => {
                let content = &rest[..end];
                Ok((
                    Value::String(content.to_string()),
                    consumed_ws + STRING_DELIM.len() + end + STRING_DELIM.len(),
                ))
            }
            None => Err(ArgsError::Incomplete),
        };
    }
    if !trimmed.is_empty() && STRING_DELIM.starts_with(trimmed) {
        return Err(ArgsError::Incomplete);
    }

    if let Some(rest) = trimmed.strip_prefix('"') {
        let mut escaped = false;
        for (i, c) in rest.char_indices() {
            if escaped {
                escaped = false;
                continue;
            }
            match c {
                '\\' => escaped = true,
                '"' => {
                    let literal = &trimmed[..i + 1 + 1];
                    return match serde_json::from_str::<String>(literal) {
                        Ok(value) => Ok((Value::String(value), consumed_ws + literal.len())),
                        Err(_) => Err(ArgsError::Invalid),
                    };
                }
                _ => {}
            }
        }
        return Err(ArgsError::Incomplete);
    }

    if let Some(rest) = trimmed.strip_prefix('{') {
        let (map, consumed) = parse_dict_body(rest, depth + 1)?;
        return Ok((Value::Object(map), consumed_ws + 1 + consumed));
    }
    if let Some(rest) = trimmed.strip_prefix('[') {
        let (items, consumed) = parse_array_body(rest, depth + 1)?;
        return Ok((Value::Array(items), consumed_ws + 1 + consumed));
    }

    for (literal, value) in [
        ("true", Value::Bool(true)),
        ("false", Value::Bool(false)),
        ("null", Value::Null),
    ] {
        if trimmed.starts_with(literal) {
            return Ok((value, consumed_ws + literal.len()));
        }
        if literal.starts_with(trimmed) {
            return Err(ArgsError::Incomplete);
        }
    }

    if trimmed.starts_with(|c: char| c.is_ascii_digit() || c == '-') {
        let run_len = trimmed
            .find(|c: char| !matches!(c, '0'..='9' | '+' | '-' | '.' | 'e' | 'E'))
            .unwrap_or(trimmed.len());
        if run_len == trimmed.len() {
            return Err(ArgsError::Incomplete);
        }
        let run = &trimmed[..run_len];
        return match serde_json::from_str::<serde_json::Number>(run) {
            Ok(number) => Ok((Value::Number(number), consumed_ws + run_len)),
            Err(_) => Err(ArgsError::Invalid),
        };
    }

    Err(ArgsError::Invalid)
}

/// Parses a dict's contents starting just after its opening `{`. Returns the
/// map and how many bytes of `s` (after the `{`) were consumed, up to and
/// including the closing `}`.
#[allow(clippy::string_slice)] // pos only ever advances by skip_ws()'s own trimmed-byte count or an ASCII delimiter's 1-byte width; both land on char boundaries.
fn parse_dict_body(s: &str, depth: usize) -> ArgsResult {
    if depth > MAX_DEPTH {
        return Err(ArgsError::Invalid);
    }

    let mut map = Map::new();
    let mut pos = 0;

    let after_ws = skip_ws(&s[pos..]);
    pos += s[pos..].len() - after_ws.len();
    if let Some(rest) = s[pos..].strip_prefix('}') {
        let _ = rest;
        return Ok((map, pos + 1));
    }

    loop {
        let remaining = &s[pos..];
        let key_end = remaining.find([':', '}']);
        let Some(key_end) = key_end else {
            return Err(ArgsError::Incomplete);
        };
        if remaining.as_bytes()[key_end] == b'}' {
            return Err(ArgsError::Invalid);
        }

        let raw_key = remaining[..key_end].trim();
        let key = if let Some(inner) = raw_key.strip_prefix('"').and_then(|r| r.strip_suffix('"')) {
            let _ = inner;
            match serde_json::from_str::<String>(raw_key) {
                Ok(key) => key,
                Err(_) => return Err(ArgsError::Invalid),
            }
        } else {
            raw_key.to_string()
        };
        if key.is_empty() {
            return Err(ArgsError::Invalid);
        }
        pos += key_end + 1; // consume through ':'

        let (value, value_consumed) = parse_value(&s[pos..], depth)?;
        pos += value_consumed;
        map.insert(key, value);

        let after_ws = skip_ws(&s[pos..]);
        pos += s[pos..].len() - after_ws.len();

        if s[pos..].is_empty() {
            return Err(ArgsError::Incomplete);
        }
        if let Some(rest) = s[pos..].strip_prefix(',') {
            let _ = rest;
            pos += 1;
            continue;
        }
        if let Some(rest) = s[pos..].strip_prefix('}') {
            let _ = rest;
            pos += 1;
            return Ok((map, pos));
        }
        return Err(ArgsError::Invalid);
    }
}

#[allow(clippy::string_slice)] // pos only ever advances by skip_ws()'s own trimmed-byte count or an ASCII delimiter's 1-byte width; both land on char boundaries.
fn parse_array_body(s: &str, depth: usize) -> Result<(Vec<Value>, usize), ArgsError> {
    if depth > MAX_DEPTH {
        return Err(ArgsError::Invalid);
    }

    let mut items = Vec::new();
    let mut pos = 0;

    let after_ws = skip_ws(&s[pos..]);
    pos += s[pos..].len() - after_ws.len();
    if let Some(rest) = s[pos..].strip_prefix(']') {
        let _ = rest;
        return Ok((items, pos + 1));
    }

    loop {
        let (value, value_consumed) = parse_value(&s[pos..], depth)?;
        pos += value_consumed;
        items.push(value);

        let after_ws = skip_ws(&s[pos..]);
        pos += s[pos..].len() - after_ws.len();

        if s[pos..].is_empty() {
            return Err(ArgsError::Incomplete);
        }
        if let Some(rest) = s[pos..].strip_prefix(',') {
            let _ = rest;
            pos += 1;
            continue;
        }
        if let Some(rest) = s[pos..].strip_prefix(']') {
            let _ = rest;
            pos += 1;
            return Ok((items, pos));
        }
        return Err(ArgsError::Invalid);
    }
}

fn parse_gemma4_arguments(s: &str) -> ArgsResult {
    let rest = s.strip_prefix('{').ok_or(ArgsError::Invalid)?;
    let (map, consumed) = parse_dict_body(rest, 1)?;
    Ok((map, 1 + consumed))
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
        assert_eq!(args.get("b").unwrap().as_f64(), Some(-2500.0));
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
        // Only the first call is ever looked at, so trailing text — even a
        // second, well-formed call — makes the first one malformed rather
        // than being skipped in favor of the second.
        let text =
            "<|tool_call>call:first{}<tool_call|> then <|tool_call>call:second{}<tool_call|>";
        let error = err(recover_dropped_tool_call(GENERATION_PROMPT, text));
        assert!(error.message.contains("first"));
        assert!(!error.message.contains("second"));
    }

    #[test]
    fn deeply_nested_arrays_do_not_panic() {
        // Deep enough that unbounded recursion would overflow the test
        // thread's stack; the depth cap must turn it away long before that.
        let mut text = "<|tool_call>call:web-search{a:".to_string();
        for _ in 0..1_000_000 {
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
