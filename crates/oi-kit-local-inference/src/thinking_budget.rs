//! Tracks a thinking model's token budget for the llama.cpp generation loop.
//!
//! This is a pure tracker over decoded text and token counts: it doesn't
//! touch llama.cpp itself. `generation_loop` (in `llamacpp/inference_engine.rs`)
//! asks it, after each generated piece, whether the model has used up its
//! thinking budget, and forces the close when it has.
//!
//! Three thinking-tag conventions are recognized, covering the models goose's
//! local engine ships or recommends:
//! - `<think>` / `</think>` (Qwen, DeepSeek-distilled models)
//! - `<|channel>thought` / `<channel|>` (Gemma 4)
//! - `[THINK]` / `[/THINK]` (Mistral)

/// Qwen's published wording for a forced end of thinking, used verbatim so
/// the model's own training recognizes the pattern.
pub(crate) const FORCED_THINKING_MESSAGE: &str =
    "Considering the limited time by the user, I have to give the solution based on the thinking directly now.";

struct TagPair {
    start: &'static str,
    end: &'static str,
}

const TAG_PAIRS: &[TagPair] = &[
    TagPair {
        start: "<think>",
        end: "</think>",
    },
    TagPair {
        start: "<|channel>thought",
        end: "<channel|>",
    },
    TagPair {
        start: "[THINK]",
        end: "[/THINK]",
    },
];

/// How much of the trailing generated text to keep around for matching a tag
/// that lands across a token boundary. Comfortably larger than the longest
/// tag above.
const TAIL_WINDOW: usize = 32;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum State {
    /// Nothing but whitespace or part of a start tag generated yet.
    Idle,
    /// Inside a thinking block; watching for a natural end tag or the budget
    /// running out.
    Counting,
    /// Either the block closed naturally, it was forced closed, or no budget
    /// was set: never forces again.
    Done,
}

/// Tracks one generation's thinking budget. Disabled (never forces) when
/// constructed with `budget: None`.
pub(crate) struct ThinkingBudgetTracker {
    budget: Option<u32>,
    state: State,
    remaining: u32,
    tail: String,
    active_end_tag: Option<&'static str>,
}

impl ThinkingBudgetTracker {
    /// Builds a tracker for one generation. `generation_prompt` is the
    /// rendered prefix the model's turn starts from (for example Qwen's
    /// `...<think>\n`); when it ends with a start tag, the tracker starts
    /// already counting, as the model's reasoning block is already open.
    pub(crate) fn new(budget: Option<u32>, generation_prompt: &str) -> Self {
        let mut tracker = Self {
            budget,
            state: State::Idle,
            remaining: 0,
            tail: String::new(),
            active_end_tag: None,
        };

        if budget.is_none() {
            tracker.state = State::Done;
            return tracker;
        }

        let trimmed = generation_prompt.trim_end();
        if let Some(pair) = TAG_PAIRS.iter().find(|pair| trimmed.ends_with(pair.start)) {
            tracker.enter_counting(pair);
        }

        tracker
    }

    fn enter_counting(&mut self, pair: &'static TagPair) {
        self.remaining = self.budget.unwrap_or(0);
        self.state = State::Counting;
        self.active_end_tag = Some(pair.end);
        self.tail.clear();
    }

    /// Feed one generated token's decoded, non-empty piece to the tracker.
    pub(crate) fn observe(&mut self, piece: &str) {
        match self.state {
            State::Done => {}
            // A thinking block opens at the very start of a reply. A tag
            // anywhere later is the model writing about tags, not thinking.
            State::Idle => {
                self.tail.push_str(piece);
                let lead = self.tail.trim_start();
                if let Some(pair) = TAG_PAIRS.iter().find(|pair| lead.starts_with(pair.start)) {
                    self.enter_counting(pair);
                } else if !lead.is_empty()
                    && !TAG_PAIRS.iter().any(|pair| pair.start.starts_with(lead))
                {
                    self.state = State::Done;
                    self.tail.clear();
                }
            }
            State::Counting => {
                self.tail.push_str(piece);
                let end_tag = self.active_end_tag;
                if end_tag.is_some_and(|end| self.tail.contains(end)) {
                    self.state = State::Done;
                    self.active_end_tag = None;
                    self.tail.clear();
                } else {
                    truncate_tail(&mut self.tail);
                    self.remaining = self.remaining.saturating_sub(1);
                }
            }
        }
    }

    /// Whether the generation loop should force the thinking block closed
    /// before sampling another token. True at most until `mark_forced` is
    /// called once.
    pub(crate) fn should_force(&self) -> bool {
        matches!(self.state, State::Counting) && self.remaining == 0
    }

    /// The text to force into the model's output: the budget message
    /// followed by the end tag for whichever thinking convention is active.
    /// `None` when there's nothing to force (budget disabled, or not
    /// currently inside a thinking block).
    pub(crate) fn forced_text(&self) -> Option<String> {
        let end_tag = self.active_end_tag?;
        Some(format!("{FORCED_THINKING_MESSAGE}{end_tag}"))
    }

    /// Marks the forced close as done. The tracker never forces again.
    pub(crate) fn mark_forced(&mut self) {
        self.state = State::Done;
        self.active_end_tag = None;
        self.tail.clear();
    }
}

fn truncate_tail(tail: &mut String) {
    if tail.len() <= TAIL_WINDOW {
        return;
    }
    let mut cut = tail.len() - TAIL_WINDOW;
    while !tail.is_char_boundary(cut) {
        cut += 1;
    }
    tail.drain(..cut);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_budget_never_forces() {
        let mut tracker = ThinkingBudgetTracker::new(None, "<think>\n");
        assert!(!tracker.should_force());
        tracker.observe("anything");
        assert!(!tracker.should_force());
        assert_eq!(tracker.forced_text(), None);
    }

    #[test]
    fn thinking_off_generation_prompt_never_counts() {
        // enable_thinking=false means the chat template doesn't open a
        // reasoning block, so the generation prompt has no start tag.
        let mut tracker = ThinkingBudgetTracker::new(Some(8), "<|im_start|>assistant\n");
        for _ in 0..20 {
            tracker.observe("word ");
        }
        assert!(!tracker.should_force());
    }

    #[test]
    fn prompt_that_opens_thinking_starts_counting_immediately() {
        let tracker = ThinkingBudgetTracker::new(Some(5), "<|im_start|>assistant\n<think>\n");
        assert!(!tracker.should_force());
        assert_eq!(
            tracker.forced_text().unwrap(),
            format!("{FORCED_THINKING_MESSAGE}</think>")
        );
    }

    #[test]
    fn start_tag_at_the_start_of_output_begins_counting() {
        let mut tracker = ThinkingBudgetTracker::new(Some(2), "<|im_start|>assistant\n");
        tracker.observe("\n");
        assert!(!tracker.should_force());
        tracker.observe("<think>");
        assert!(!tracker.should_force());
        tracker.observe("one");
        assert!(!tracker.should_force());
        tracker.observe("two");
        assert!(tracker.should_force());
    }

    #[test]
    fn a_tag_written_inside_an_answer_never_counts() {
        let mut tracker = ThinkingBudgetTracker::new(Some(2), "<|im_start|>assistant\n");
        tracker.observe("HTML-like reasoning tags look like ");
        tracker.observe("<think>");
        for _ in 0..20 {
            tracker.observe("word ");
        }
        assert!(!tracker.should_force());
    }

    #[test]
    fn a_tag_after_a_partial_tag_prefix_that_turns_into_text_never_counts() {
        let mut tracker = ThinkingBudgetTracker::new(Some(2), "");
        tracker.observe("<");
        tracker.observe("b>bold</b> and <think>");
        for _ in 0..20 {
            tracker.observe("word ");
        }
        assert!(!tracker.should_force());
    }

    #[test]
    fn natural_close_never_forces() {
        let mut tracker = ThinkingBudgetTracker::new(Some(100), "<think>\n");
        tracker.observe("brief reasoning");
        tracker.observe("</think>");
        assert!(!tracker.should_force());
        for _ in 0..200 {
            tracker.observe("more text that would have forced otherwise");
        }
        assert!(!tracker.should_force());
    }

    #[test]
    fn reaching_the_budget_forces_exactly_once_then_passes_through() {
        let mut tracker = ThinkingBudgetTracker::new(Some(2), "<think>\n");
        tracker.observe("one");
        assert!(!tracker.should_force());
        tracker.observe("two");
        assert!(tracker.should_force());

        tracker.mark_forced();
        assert!(!tracker.should_force());
        assert_eq!(tracker.forced_text(), None);

        // Passthrough forever after, even if more reasoning-shaped text shows up.
        tracker.observe("<think>again</think>");
        assert!(!tracker.should_force());
    }

    #[test]
    fn budget_zero_forces_immediately() {
        let tracker = ThinkingBudgetTracker::new(Some(0), "<think>\n");
        assert!(tracker.should_force());
    }

    #[test]
    fn budget_zero_forces_immediately_when_start_tag_seen_in_output() {
        let mut tracker = ThinkingBudgetTracker::new(Some(0), "<|im_start|>assistant\n");
        assert!(!tracker.should_force());
        tracker.observe("<think>");
        assert!(tracker.should_force());
    }

    #[test]
    fn a_tag_split_across_tokens_is_still_found() {
        let mut tracker = ThinkingBudgetTracker::new(Some(100), "<|im_start|>assistant\n");
        for piece in ["<thi", "nk", ">"] {
            tracker.observe(piece);
        }
        assert!(!tracker.should_force());

        // Exhaust the budget, then check the end tag is still found split
        // across pieces.
        let mut tracker = ThinkingBudgetTracker::new(Some(1), "<think>\n");
        tracker.observe("x");
        assert!(tracker.should_force());
        tracker.mark_forced();
        assert!(!tracker.should_force());

        let mut tracker = ThinkingBudgetTracker::new(Some(100), "<think>\n");
        tracker.observe("reasoning ");
        for piece in ["</thi", "nk", ">"] {
            tracker.observe(piece);
        }
        assert!(!tracker.should_force());
        // Confirm it really did close: more text no longer counts down.
        for _ in 0..200 {
            tracker.observe("not thinking anymore");
        }
        assert!(!tracker.should_force());
    }

    #[test]
    fn gemma_4_channel_tags_are_recognized() {
        let tracker = ThinkingBudgetTracker::new(Some(3), "<|channel>thought");
        assert!(!tracker.should_force());
        assert_eq!(
            tracker.forced_text().unwrap(),
            format!("{FORCED_THINKING_MESSAGE}<channel|>")
        );

        let mut tracker = ThinkingBudgetTracker::new(Some(50), "");
        tracker.observe("<|channel>thought");
        assert!(!tracker.should_force());
        tracker.observe("reasoning ");
        tracker.observe("<channel|>");
        assert!(!tracker.should_force());
        for _ in 0..200 {
            tracker.observe("more");
        }
        assert!(!tracker.should_force());
    }

    #[test]
    fn mistral_think_tags_are_recognized() {
        let tracker = ThinkingBudgetTracker::new(Some(3), "[THINK]");
        assert!(!tracker.should_force());
        assert_eq!(
            tracker.forced_text().unwrap(),
            format!("{FORCED_THINKING_MESSAGE}[/THINK]")
        );
    }

    #[test]
    fn forced_text_combines_message_and_end_tag() {
        let tracker = ThinkingBudgetTracker::new(Some(0), "<think>\n");
        assert_eq!(
            tracker.forced_text(),
            Some(format!("{FORCED_THINKING_MESSAGE}</think>"))
        );
    }

    #[test]
    fn long_thinking_run_does_not_grow_the_tail_unboundedly() {
        let mut tracker = ThinkingBudgetTracker::new(Some(100_000), "<think>\n");
        for _ in 0..10_000 {
            tracker.observe("word ");
        }
        assert!(tracker.tail.len() <= TAIL_WINDOW + "word ".len());
    }
}
