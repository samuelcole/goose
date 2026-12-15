// Tasks for SKK-261: compare search setups (A: today's ddgs/Google-in-pane,
// B: the typed Otari search tool) on the same model, on the real web.
// Prompts are written the way a person would type them. See the issue and
// distro/skink-search/findings.md section 6 for the design behind each task.
//
//   web      the task needs the web: pass only with a real source page left in
//            the pane, never a search page or the model's own memory
//   primary  the source should be as close to the original as the web allows
//            (a video/transcript/original document, not a summary of it)
//   repeatOf a previous task's id: this one should reuse what that one found
export const TASKS = [
  {
    id: 'fact',
    prompt: "what's germany's population right now",
    web: true,
  },
  {
    id: 'gates-quote',
    prompt:
      "there's an old bill gates quote i half remember, something about not minding people pirating his software because they'd get hooked on it and he'd figure out how to charge them later. can you find the actual quote and where it's from? a video would be great if there is one",
    web: true,
    primary: true,
  },
  {
    id: 'film-review',
    prompt: 'open a real review of Michael Haneke\'s "Amour" and show me a passage that actually says something about it',
    web: true,
    primary: true,
  },
  {
    id: 'research',
    prompt: 'why do cargo cults form? look into it a bit for me',
    web: true,
  },
  {
    id: 'research-repeat',
    prompt: 'earlier you looked into why cargo cults form for me. has anything changed, or is there more to add?',
    web: true,
    repeatOf: 'research',
  },
];
