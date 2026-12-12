# Rosetta Stonks

RosettaStonks is a browser extension for Rosetta Stone Foundations. It shows activity time and supports explicit time top-ups, paced exercise completion, and manual activity validation. **Foundations only.**

<div align="right">
  <details>
    <summary>🌐 Language</summary>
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

> RosettaStonks, and your rosetta stone goes stonks.

## Contents

- [Install](#install)
  - [Chrome-based browsers](#chrome-based-browsers)
  - [Firefox](#firefox)
- [Use RosettaStonks](#use-rosettastonks)
  - [View activity time](#view-activity-time)
  - [Prepare a time top-up](#prepare-a-time-top-up)
  - [Pace activity completion and use the queue](#pace-activity-completion-and-use-the-queue)
  - [Validate an activity](#validate-an-activity)
- [Timing and records](#timing-and-records)
  - [Activity time and server records](#activity-time-and-server-records)
  - [How top-up time is saved](#how-top-up-time-is-saved)
  - [Auto-completion timing and limits](#auto-completion-timing-and-limits)
  - [Tracking diagnostics and exports](#tracking-diagnostics-and-exports)
- [Development](#development)
  - [Build](#build)
  - [Advanced installation builds](#advanced-installation-builds)
- [Help](#help)

## Install

### Chrome-based browsers

1. Download the [latest Chrome release](https://github.com/m1dugh/RosettaStonks/releases/latest/download/rosettastonks-chrome.tar.gz).
2. Extract it into a folder:

   ```bash
   mkdir -p ~/rosettastonks
   tar -xzf /path/to/rosettastonks-chrome.tar.gz -C ~/rosettastonks
   ```

3. In Chrome or another Chromium-based browser, open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select the extracted folder containing `manifest.json`.

See the [Chrome installation guide](INSTALL_GUI.md) for screenshots.

### Firefox

1. Use Firefox **140.0 or newer**.
2. Download the [signed latest Firefox release](https://github.com/m1dugh/RosettaStonks/releases/latest/download/rosettastonks.xpi).
3. Open `about:addons`, open the gear menu, choose **Install Add-on From File**, and select the downloaded XPI. This signed release installs persistently.

## Use RosettaStonks

The extension supports two mutually exclusive activity modes: **time top-up** and **auto-completion**. Enabling one disables the other and clears old preparations. **A toggle alone never prepares or starts an activity.**

### View activity time

Open a Rosetta Stone Foundations curriculum page and click **Refresh** in the popup. Each activity card shows its suggested duration, editable target, server-recorded cumulative time, and remaining time to the target.

### Prepare a time top-up

1. Enable the top-up setting.
2. Set the activity's cumulative **Target minutes** and select the intended activity.
3. Click **Prepare activity**.

After preparation succeeds, RosettaStonks opens the activity with that card's native **Start** button. Preparation does not answer questions or advance the lesson. If it fails, the activity stays closed and the popup shows the error. If the Rosetta page hook is missing or stale, reload the extension, refresh the Rosetta page, and prepare again.

Top-up preparation re-reads the activity's exact server record. If there is no record yet, the first native save establishes a readable baseline; no time is credited before that save. See [How top-up time is saved](#how-top-up-time-is-saved) for the save and retry behavior.

### Pace activity completion and use the queue

Enable **auto-completion**, set an activity card's cumulative **Target minutes**, and click **Prepare activity** to start that activity. It continues existing progress rather than restarting it. Auto-completion chooses **Continue without voice functions** if microphone access is blocked and waits for startup loading to finish. It does not grant microphone access or dismiss unrelated dialogs. No separate duration or Start button is needed.

To run multiple activities, use **Add to queue** on activities across lessons and units. The queue runs them in click order; selections remain when you return to those lessons. The queue lists each activity and lesson, with **Remove** and **Clear queue** controls. **Start queue** opens the first queued activity from any Foundations curriculum page or from an activity page that is not running. Preparing an individual activity runs it first, followed by the remaining queued activities. When an activity completes, the next queued activity opens automatically. Only activities you explicitly queued are started automatically.

An activity whose target is already reached can still be queued: it finishes after its server total is checked, then advances. An unmet target is reported as a failure and stops the queue. **Stop** also stops the queue; neither Stop nor failure starts another activity. See [Auto-completion timing and limits](#auto-completion-timing-and-limits) for timing, interruptions, and other limits.

### Validate an activity

Complete the activity's exercises on Rosetta Stone, then click **Validate current activity**. Validation runs in the background, so you can close and reopen the popup to check whether it is running, saved, or failed.

Validation finishes pending timing, saves only changed question scores with one-second spacing, then verifies both questions and matching activity completion without adding time. The bound activity or its curriculum page reloads only after successful read-back. Navigating to a different activity stops validation. Manual validation and top-up preparation are unavailable during an auto-completion run.

## Timing and records

### Activity time and server records

Activity cards read cumulative time from Rosetta Stone's tracking API. Records are matched by canonical course, unit, content lesson, activity type, and occurrence; duplicate titles are not used as identifiers. The suggested estimate can still appear after Rosetta hides it when progress starts. A target is cumulative, not extra time: for example, a 30-minute target with 8 minutes recorded needs 22 more minutes. Each target uses that activity's own estimate, not an average across the lesson.

The course, unit, and shown-lesson counters cap each matching stored row at its recommended duration when known; an unknown recommendation leaves that row uncapped. This is display-only: it does not change the card's raw recorded time or Rosetta's saved activity time.

**No recorded time** means the server returned no matching record. **Unavailable** means the value could not be read reliably. In top-up mode, a missing row is not a verified zero: a native save must establish a readable baseline before artificial credit is considered. In auto-completion mode, a missing row counts as zero, but the tracking response must still be readable and the activity identity exact.

### How top-up time is saved

A top-up uses fresh server totals and preserves the page's legitimate score, completion fields, and real native elapsed time. It distributes the remaining target amount on the first positively timed native save in each distinct exercise group, weighted by that group's question count. Moving through exercises still counts if Rosetta leaves answer counters at zero. Zero-time initialization and repeated saves in the same group receive no second artificial share.

Each modified delta is limited to **eight minutes**, with a conservative cap of **32 minutes per preparation**. There is no bulk front-loading or extra artificial POST. A failed or uncertain write is not immediately retried; a later exercise re-reads the total and reallocates only the uncredited remainder, avoiding duplicate credit if an earlier response failed after committing. Malformed or uncorrelated saves receive no artificial credit, though a later exercise can recheck the total.

If the activity ends early or its last save fails, the target may remain unmet; there is no forced final catch-up. Preparing again is an explicit new request with a fresh baseline, so it does not add the target again once reached. Normal learning time continues to be recorded even when the target is exceeded.

### Auto-completion timing and limits

Auto-completion requires an exact activity identity and a readable tracking response. At startup it re-reads the server total: a 30-minute target with 8 minutes recorded needs about 22 minutes of real waiting. A reached target starts no timed work. Preparations expire after **15 minutes** if not started.

Remaining time is weighted by question count across the current and remaining exercise groups. Voice (speech) exercises are validated without waiting; their time is allocated to the other exercises. After each native save, RosettaStonks reads back completion and elapsed time from the server and recalculates the next wait from the remaining gap. The activity stops when its target is reached and does not force an extra catch-up save.

An activity can keep running in an unfocused or minimized Rosetta window with the popup closed. While running or saving, the extension suppresses Rosetta's visibility pause and protects the tab from automatic discarding. These protections are released on Pause, Stop, completion, failure, or navigation, without focusing the window.

Browser timer throttling may delay saves; only real native elapsed time is used. Keep the browser open and the computer awake: a forcibly frozen tab or browser/OS suspension can still interrupt execution. Reloading or navigating away stops a run without automatic resumption. Native time and heartbeats are not rewritten. Catalyst credit is not guaranteed.

### Tracking diagnostics and exports

In **Tracking diagnostics → Persisted activity time**, click **Refresh** to read verification results for the active tab. Each result shows the requested time and saved increase for that exact activity, plus any changes to other activity totals:

- **verified** requires an exact match and unchanged totals for other activities;
- **mismatch** reports a discrepancy;
- missing or unreadable totals are **unavailable**, not proof of success;
- failed writes are **failed**. Verification never retries a write.

Verification results are session-only and limited to the latest **50**. Concurrent learning in another tab can affect the comparison.

The session-only request/diagnostics log retains at most the latest **200** entries, so early writes can be evicted even after clearing the log immediately before a lesson. Manual estimates are also session-only. **Clear log** removes diagnostics data only; it does not delete server activity time or separate timing checks.

JSON exports use schema version **2**. They include the bounded request window, canonical scope and tab provenance (including extension validation requests with tab ID -1), a possible-truncation flag, fresh timing checks from the active Rosetta tab, and the active tab's last validation status and failure reason. CSV exports contain requests only. Timing checks include the matched native step ID and native elapsed delta, so a verified timing write is distinct from validated exercise completion.

The recorded activity total is not proof of actual study time or Catalyst credit. The Catalyst launchpad's global total is a separate reporting surface; changing an activity record does not guarantee that total updates.

Keep time top-ups disabled unless you are authorized to modify the account's learning records.

## Development

### Build

Use Deno 2.x and GNU Make. The Firefox XPI target also requires `zip`; run `nix develop` to enter the project's flake-provided development shell.

Build any of the four bundles directly with its Deno task:

```bash
deno task build:frontend
deno task build:worker
deno task build:path-score-hook
deno task build:automation-background
```

These create `dist/frontend.esm.js`, `dist/worker.esm.js`, `dist/path_score_hook.js`, and `dist/automation_background.js`, respectively. To assemble the extension packages, run:

```bash
make chrome
make mozilla
```

`make chrome` builds an unpacked Chrome extension in the repository root. `make mozilla` creates `rosettastonks.xpi`.

### Advanced installation builds

<details>
  <summary>Local and Nix builds, including unsigned Firefox add-ons</summary>

For an unpacked Chrome extension from the Nix flake:

```bash
nix build --out-link /tmp/rosettastonks github:m1dugh/RosettaStonks#chrome
```

Select `/tmp/rosettastonks` in the browser.

A locally built or Nix-packaged Firefox XPI is unsigned and must be loaded temporarily. Build it with `make mozilla`, or with the Nix flake:

```bash
nix build --out-link /tmp/rosettastonks.xpi github:m1dugh/RosettaStonks#mozilla
```

Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select `rosettastonks.xpi` (or `/tmp/rosettastonks.xpi` for the Nix build). Temporary add-ons are removed when Firefox closes.

</details>

## Help

For installation screenshots, see the [Chrome installation guide](INSTALL_GUI.md). To report a problem or request help, [open a GitHub issue](https://github.com/m1dugh/RosettaStonks/issues/new/choose).
