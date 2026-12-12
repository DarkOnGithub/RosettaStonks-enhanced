
<div align="right">
  <details>
    <summary >🌐 Language</summary>
    <div>
      <div align="center">
        <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=en">English</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=zh-CN">简体中文</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=zh-TW">繁體中文</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=ja">日本語</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=ko">한국어</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=hi">हिन्दी</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=th">ไทย</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=fr">Français</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=de">Deutsch</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=es">Español</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=it">Italiano</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=ru">Русский</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=pt">Português</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=nl">Nederlands</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=pl">Polski</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=ar">العربية</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=fa">فارسی</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=tr">Türkçe</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=vi">Tiếng Việt</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=id">Bahasa Indonesia</a>
        | <a href="https://openaitx.github.io/view.html?user=m1dugh&project=RosettaStonks&lang=as">অসমীয়া</a>
      </div>
    </div>
  </details>
</div>

# Rosetta Stonks

- [Introduction](#introduction)
- [Install](#install)
  - [Chrome-based browsers](#chrome-based-browsers)
  - [Firefox](#firefox-based-browsers)
- [How to use](#how-to-use)
  - [Activity targets](#activity-targets)
  - [Paced activity automation](#paced-activity-automation)
  - [Validating an activity](#validating-an-activity)
- [Tracking diagnostics](#tracking-diagnostics-and-curriculum-timing)
- [Development](#development)
  - [Prerequisites](#prerequisites)
  - [Build](#build)
- [Help](#help)

## Introduction

RosettaStonks is a browser extension for viewing activity time, preparing
explicit time top-ups, validating activities, and pacing exercise completion in
Rosetta Stone Foundations.

> RosettaStonks, and your rosetta stone goes stonks.

## Install

### Chrome-based browsers

Download the [latest Chrome release](https://github.com/m1dugh/RosettaStonks/releases/latest/download/rosettastonks-chrome.tar.gz), then extract it into a folder:

```bash
mkdir -p ~/rosettastonks
tar -xzf /path/to/rosettastonks-chrome.tar.gz -C ~/rosettastonks
```

In Chrome or another Chromium-based browser, open `chrome://extensions`, enable
**Developer mode**, choose **Load unpacked**, and select the extracted folder
(the one containing `manifest.json`). For a Nix flake installation, build the
same unpacked extension with:

```bash
nix build --out-link /tmp/rosettastonks github:m1dugh/RosettaStonks#chrome
```

Select `/tmp/rosettastonks` in the browser. The [Chrome installation guide](INSTALL_GUI.md)
also has screenshots.

### Firefox-based browsers

Firefox **140.0 or newer** is required. The signed [latest Firefox release](https://github.com/m1dugh/RosettaStonks/releases/latest/download/rosettastonks.xpi)
can be installed persistently: open `about:addons`, open the gear menu, choose
**Install Add-on From File**, and select the downloaded XPI.

A locally built or Nix-packaged XPI is unsigned and must be loaded temporarily.
Build one with `make mozilla`, or use the Nix flake:

```bash
nix build --out-link /tmp/rosettastonks.xpi github:m1dugh/RosettaStonks#mozilla
```

Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**,
and select `rosettastonks.xpi` (for the Nix build, `/tmp/rosettastonks.xpi`).
Temporary add-ons are removed when Firefox closes.

## How to use

### Activity targets

The popup supports **Foundations only**. Open its curriculum page and click
**Refresh**. Each activity separates its suggested duration, editable target,
server-recorded cumulative time, and remaining time to distribute.

The target is cumulative, not extra time: a 30-minute target with 8 minutes
already recorded needs 22 more minutes. An activity already above its target
needs no artificial addition. Targets use that activity's own estimate, not an
average across the lesson.

Timing changes are opt-in. Enabling the top-up toggle only enables the
preference; it does not prepare an activity. Select the intended activity and
click **Prepare activity**. After preparation succeeds, the extension clicks that
card's native Start button to open it. If preparation fails, the activity stays
closed and the popup shows the error. If the selected activity has no recorded
server row yet, its first native save
establishes the readable baseline in the same pass; no time is pretended or
credited before that save. If the Rosetta page hook is missing or stale, reload
the extension, refresh the Rosetta page, and prepare again.
The extension re-reads its exact server record before deciding whether any addition is needed. Top-up preparation does not answer questions or advance the lesson automatically.

### Paced activity automation

Enable **auto-completion** beside the top-up setting, set an activity card's
cumulative **Target minutes**, and click **Prepare activity**. The matching
activity opens automatically through its native Start button, continuing existing
progress rather than restarting. Auto-completion chooses **Continue without voice
functions** when microphone access is blocked, waits for startup loading to finish,
then begins. It never grants microphone access or dismisses unrelated dialogs.
No separate duration or Start button is needed.
Enabling either mode disables the other and clears old preparations. A toggle
alone never starts an activity.

Auto-completion needs an exact activity identity and a readable tracking response.
At startup it re-reads the server total: a 30-minute target with 8 minutes already
recorded needs about 22 minutes of real waiting. A missing server row counts as zero,
so the first native save creates it. A reached target starts no timed work.
Preparations expire after 15 minutes if not started.

In auto-completion mode, use **Add to queue** on available activities across
lessons and units; selections run in click order and remain selected when you
return to those lessons. The queue lists each activity and its lesson, with
**Remove** controls and a **Clear queue** action. **Start queue** opens the
first activity directly from any Rosetta Foundations curriculum page or from
an activity page that is not running. Preparing an individual activity runs it
first, followed by the remaining queued activities. When an activity completes,
the next queued activity opens automatically. Each activity continues existing
progress rather than restarting it. Only activities you explicitly queued are
started automatically.
Remaining time is weighted by question count across the current and remaining
exercise groups. Voice (speech) exercises are validated without waiting; their time goes to the other exercises.
After each native save, completion and elapsed time are read
back from the server and the next wait is recalculated from the remaining gap.
The current activity stops when its target is reached; it never forces an extra
catch-up save. An unmet target is reported as a failure and stops the queue.
Using **Stop** also stops the queue, and neither Stop nor failure starts another
activity. An activity whose target is already reached can still be queued: it
finishes after its server total is checked and then advances to the next item.

The activity can keep running in an unfocused or minimized Rosetta window, with
the popup closed. While running or saving, the extension suppresses Rosetta's
visibility pause and protects that tab from automatic discarding. These
protections are released on Pause, Stop, completion, failure, or navigation,
without focusing the window.
Browser timer throttling may delay saves; only real native elapsed time is used.
The browser must stay open and the computer awake; a forcibly frozen tab or
browser/OS suspension can still interrupt execution.
Reloading or navigating away stops the run without automatic resumption. Manual validation and top-up
preparation are unavailable during a run. Native time and heartbeats are not
rewritten. Catalyst credit is not guaranteed.

Use automation only when authorized to complete the selected activity and
modify its learning records.

### Validating an activity

Go through the activity's exercises on Rosetta Stone, then use **Validate current
activity**. Once accepted, validation runs in the background; the popup can be
closed and reopened to see its running, saved, or failed status. Validation
finishes pending timing, saves only changed question scores with one-second
spacing, and verifies both questions and matching activity completion without
adding time. The bound activity or its curriculum page reloads only after
successful read-back. Navigating to a different activity stops the job.

## Tracking diagnostics and curriculum timing

The activity cards display cumulative time from Rosetta Stone's tracking API,
matched by the activity's canonical course, unit, content lesson, type, and
occurrence. Duplicate activity titles are not used as identifiers. The course,
unit, and shown-lesson counters cap each matching stored row at its recommended
duration when known; an unknown recommendation leaves that row uncapped. This is
display-only: the card's raw recorded time and Rosetta's saved activity time are
unchanged. The suggested estimate can still be shown when Rosetta hides it after
progress starts.

**No recorded time** means the server returned no matching record;
**Unavailable** means the value could not be read reliably. A missing record is
not treated as a verified zero for top-up: a normal Rosetta save must establish a
readable baseline before artificial credit is considered. Auto-completion instead
counts a missing record as zero.

Prepared top-ups use fresh server totals and preserve the page's legitimate
score, completion fields, and real native elapsed time. The remaining amount is
distributed on the first positively timed native save in each distinct exercise
group, weighted by that group's question count. Moving through exercises still
counts when Rosetta leaves the answer counters at zero. Zero-time initialization
and repeated saves in the same group receive no second artificial share. Each
modified delta is limited to eight minutes; there is no bulk front-loading or
extra artificial POST. A failed or
uncertain write is not immediately retried; a later exercise uses a fresh total
to reallocate only the uncredited remainder, avoiding double credit when an
earlier response failed after commit. The conservative per-preparation cap is
32 minutes.
An unreadable baseline or malformed or uncorrelated save receives no artificial
credit; a later exercise can recheck the total. If the activity ends early or its
last save fails, the target may remain unmet. There is no forced final catch-up.

Repeated preparation is an explicit new request. Its fresh baseline prevents
adding the target again once it has already been reached. Normal learning time
continues to be recorded even when the target is exceeded.

The recorded activity total is **not proof of actual study time or Catalyst
credit**. The Catalyst launchpad's global total is a separate reporting surface;
the extension does not claim that it has updated merely because an activity
record changed.

In **Tracking diagnostics → Persisted activity time**, click **Refresh** to read
the verification results for the active tab. Each result shows the requested time
and the saved increase for that exact activity, plus any changes to other activity
totals. **verified** requires an exact match and unchanged totals for the other
activities; **mismatch** reports a discrepancy. Missing or unreadable totals are
**unavailable**, not proof of success. Failed writes are **failed**. Verification
never retries a write. Results are session-only and limited to the latest 50.
Concurrent learning in another tab can affect the comparison.

The request log retains only the latest 200 entries, so early writes can be
evicted even after clearing immediately before a lesson. JSON exports use schema
version 2: they include the bounded request window, canonical scope and tab
provenance (including extension validation requests with tab ID -1), a
possible-truncation flag, and fresh timing checks from the active
Rosetta tab. CSV exports contain requests only. Clearing the request log does
not delete server activity time or the separate timing checks.
JSON also includes the active tab's last validation status and failure reason.
Timing checks include the matched native step ID and native elapsed delta, so a
verified timing write is not confused with validated exercise completion.

This changes timing data stored by Rosetta Stone. Keep the option disabled
unless you are authorized to modify the account's learning records. Manual
estimates and request logs are session-only. The diagnostics log keeps at most
200 records; use **Clear log** to remove only diagnostics data.

## Development

### Prerequisites

Use Deno 2.x and GNU Make. The Firefox XPI target also requires `zip`; run
`nix develop` to enter the project's flake-provided development shell.

### Build

Build any of the four bundles directly with its Deno task:

```bash
deno task build:frontend
deno task build:worker
deno task build:path-score-hook
deno task build:automation-background
```

These create `dist/frontend.esm.js`, `dist/worker.esm.js`,
`dist/path_score_hook.js`, and `dist/automation_background.js`, respectively.
To assemble the extension packages instead, run:

```bash
make chrome
make mozilla
```

`make chrome` builds an unpacked Chrome extension in the repository root;
`make mozilla` creates `rosettastonks.xpi`.

## Help

For installation screenshots, see the [Chrome installation guide](INSTALL_GUI.md).
To report a problem or request help, [open a GitHub issue](https://github.com/m1dugh/RosettaStonks/issues/new/choose).
