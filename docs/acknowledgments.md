# Acknowledgments

OpenInterviewer grows from real fieldwork, working forks, and feedback from people running qualitative studies. Thank you for sharing what works, where participants or researchers get stuck, and how you adapt the tool in practice.

Workflow designs, prototypes, and research observations credited below were reimplemented against OpenInterviewer's storage, consent, and design-system contracts. Reused or co-authored code carries commit references and `Co-authored-by` trailers as described in [credit and provenance in CONTRIBUTING.md](../.github/CONTRIBUTING.md#credit-and-provenance). For version-by-version changes, see the [release notes](releases/).

## Interviewing, languages, and speech

Field sessions, fork prototypes, and workshop notes shaped how participants converse with the interviewer:

- aspect-led interview guides and follow-up salience rules that prioritize study-relevant tension over surface details — Yinghua Zhang ([@8888oukaouka-spec](https://github.com/8888oukaouka-spec)) and Karl Xiong ([v6.4.0](releases/v6.4.0.md))
- shared-network admission for 100 to 150+ simultaneous workshop participants behind one room or corporate Wi-Fi address — Yinghua Zhang and Karl Xiong ([v6.4.0](releases/v6.4.0.md))
- multilingual interviews across 6 languages, with consent bound to the language the participant read — Yinghua Zhang ([openinterviewerver02](https://github.com/8888oukaouka-spec/openinterviewerver02) commits [`44fed5c`](https://github.com/8888oukaouka-spec/openinterviewerver02/commit/44fed5c3cbf51df34c951641ca47774d4322afc5) and [`3e5f1f5`](https://github.com/8888oukaouka-spec/openinterviewerver02/commit/3e5f1f5a09a6fee6fc9d46a606561fb2eda2f604); [v5.1.0](releases/v5.1.0.md))
- participant voice input across installation, provider, browser, and local on-device speech recognition, plus spoken interviewer questions — Yinghua Zhang and Karl Xiong (commits [`3e3e999`](https://github.com/8888oukaouka-spec/openinterviewerver02/commit/3e3e9994c52c08894cc2ef4326dd8ccf1618c1e0) and [`9e3de91`](https://github.com/8888oukaouka-spec/openinterviewerver02/commit/9e3de918104c4b6d13c7563e6fd9105b88e7d124); [v5.1.0](releases/v5.1.0.md), [v5.4.0](releases/v5.4.0.md), [v6.6.0](releases/v6.6.0.md))

## Prototype and artifact testing

User-testing workflows that pair interactive prototypes with adaptive follow-up questions informed:

- sandboxed single-file HTML prototypes and external `https:` stimuli alongside the interview sheet — Yinghua Zhang and Karl Xiong ([v6.4.0](releases/v6.4.0.md))
- opt-in HTML interaction milestones and privacy-redacted prototype pointing snapshots for single-turn visual context — Yinghua Zhang and Karl Xiong ([v6.6.0](releases/v6.6.0.md))

## Field transcripts and cross-study analysis

Combining human-conducted interviews with online studies and revisiting data across iterations shaped:

- multi-format human and field transcript imports with recording offsets and browser-local audio playback — Yinghua Zhang and Karl Xiong ([v6.4.0](releases/v6.4.0.md), [v6.5.0](releases/v6.5.0.md))
- cross-version and grouped comparisons across study versions, origins, and participant links — Yinghua Zhang and Karl Xiong (commit [`8f3fe57`](https://github.com/8888oukaouka-spec/openinterviewerver02/commit/8f3fe5752ac42934c7d078f548114f9a01c3985d); [v5.0.0](releases/v5.0.0.md), [v6.5.0](releases/v6.5.0.md))
- conversational whole-transcript questions (`Ask`) grounded in exact source manifests and located quotes — Yinghua Zhang ([v5.0.0](releases/v5.0.0.md), [v6.5.0](releases/v6.5.0.md))

## Projects, study lifecycle, and open exports

Day-to-day multi-study organization and portable records in [openinterviewerver02](https://github.com/8888oukaouka-spec/openinterviewerver02) shaped:

- collapsible project grouping and per-project actions that never alter study versions or participant links — Yinghua Zhang (commits [`dd553c3`](https://github.com/8888oukaouka-spec/openinterviewerver02/commit/dd553c344a98c8642a5e04b6e22434e6227455a4), [`7ed1eee`](https://github.com/8888oukaouka-spec/openinterviewerver02/commit/7ed1eee16a515daf2a26f9c1053dc70486ed3399), and [`561f7fd`](https://github.com/8888oukaouka-spec/openinterviewerver02/commit/561f7fd5d4f25044cafc7b1dd3a3e389f682de3e); [v5.3.0](releases/v5.3.0.md))
- confirmed study deletion with cleanup of live research records — Yinghua Zhang (commit [`b42f8db`](https://github.com/8888oukaouka-spec/openinterviewerver02/commit/b42f8dbc17e7121535cf1215cf41d36e876568ba); [v5.0.0](releases/v5.0.0.md))
- single-file `Markdown` transcript exports recording what each participant was told about the interviewer and AI services — Yinghua Zhang (commit [`2ce177b`](https://github.com/8888oukaouka-spec/openinterviewerver02/commit/2ce177bb88b0af878b8d6345455d9712caec923f); [v5.1.0](releases/v5.1.0.md))
